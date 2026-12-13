// @ts-nocheck
// ============================================================================
// finalize-store-order — Cryptographically & API-verified store fulfillment
// NEVER marks an order 'paid' without proving payment at Razorpay or Dodo.
// ============================================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
    return Array.from(new Uint8Array(sigBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

function timingSafeEqualHex(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const supabaseServiceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRole);

        // ─── Auth — verify caller ────────────────────────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) return jsonRes({ error: 'Missing Authorization' });

        const [
            { data: { user }, error: authErr },
            body,
            { data: gwCfgRow },
        ] = await Promise.all([
            supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', '')),
            req.json(),
            supabaseAdmin.from('system_settings').select('value').eq('key', 'payment_gateways').maybeSingle(),
        ]);

        if (authErr || !user) return jsonRes({ error: 'Unauthorized' });

        const {
            store_order_id,
            payment_id,
            razorpay_payment_id,
            razorpay_order_id,
            razorpay_signature,
            gateway,
        } = body || {};

        if (!store_order_id) {
            return jsonRes({ error: 'store_order_id is required' });
        }

        // ─── Verify order exists & belongs to caller ─────────────────────────────
        const { data: order, error: orderErr } = await supabaseAdmin
            .from('store_orders')
            .select('id, user_id, status, total_amount, regional_amount, regional_currency, razorpay_order_id, dodo_session_id')
            .eq('id', store_order_id)
            .single();

        if (orderErr || !order) {
            return jsonRes({ error: 'Order not found' });
        }
        if (order.user_id !== user.id) {
            return jsonRes({ error: 'Forbidden' });
        }

        // Already paid — idempotently ensure stock/coupon finalized via RPC
        if (['paid', 'shipped', 'delivered'].includes(order.status)) {
            await supabaseAdmin.rpc('complete_store_order', {
                p_store_order_id: store_order_id,
                p_payment_intent_id: razorpay_payment_id || payment_id || null,
                p_gateway: gateway || null,
            });
            return jsonRes({ success: true, already_paid: true });
        }

        if (order.status !== 'pending') {
            return jsonRes({ error: `Order cannot be finalized from status: ${order.status}` });
        }

        const gwCfg = (gwCfgRow?.value as any) || {};
        const normalizedGateway = String(gateway || '').toLowerCase();
        let verifiedIntentId: string | null = null;

        // ─── Gateway-specific cryptographic & API verification ───────────────────
        if (normalizedGateway === 'razorpay') {
            const rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID') || gwCfg?.razorpay?.key_id;
            const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET') || gwCfg?.razorpay?.key_secret;
            if (!rzpKeyId || !rzpKeySecret) {
                return jsonRes({ error: 'Razorpay verification keys not configured.' });
            }

            const payId = razorpay_payment_id || payment_id;
            const rzpOrderId = razorpay_order_id || order.razorpay_order_id;
            if (!order.razorpay_order_id) {
                return jsonRes({ error: 'Order does not have a valid server-created Razorpay order ID.' });
            }
            if (!payId || !rzpOrderId || !razorpay_signature) {
                return jsonRes({ error: 'Missing Razorpay payment signature or order reference.' });
            }

            if (order.razorpay_order_id !== rzpOrderId) {
                return jsonRes({ error: 'Razorpay order ID mismatch.' });
            }

            const expectedSig = await computeHmacSha256Hex(rzpKeySecret, `${order.razorpay_order_id}|${payId}`);
            if (!timingSafeEqualHex(expectedSig, String(razorpay_signature).toLowerCase())) {
                console.error('Razorpay HMAC verification failed for order:', store_order_id);
                return jsonRes({ error: 'Invalid Razorpay payment signature.' });
            }

            // Double-check live status, currency & captured amount from Razorpay API
            const auth = btoa(`${rzpKeyId}:${rzpKeySecret}`);
            const rzpRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
                headers: { 'Authorization': `Basic ${auth}` },
            });
            if (!rzpRes.ok) {
                return jsonRes({ error: 'Could not confirm payment with Razorpay API.' });
            }
            let rzpPayment = await rzpRes.json();

            if (rzpPayment.order_id !== order.razorpay_order_id) {
                return jsonRes({ error: 'Razorpay payment order binding mismatch.' });
            }
            if (String(rzpPayment?.currency || '').toUpperCase() !== 'INR') {
                return jsonRes({ error: 'Razorpay payment currency mismatch.' });
            }

            const expectedPaise = Math.round(Number(order.regional_amount || 0) * 100);
            if (expectedPaise <= 0 || Number(rzpPayment.amount || 0) < expectedPaise) {
                console.error('Razorpay amount mismatch:', rzpPayment.amount, '< expected', expectedPaise);
                return jsonRes({ error: 'Razorpay paid amount does not match order total.' });
            }

            let rzpStatus = String(rzpPayment?.status || '').toLowerCase();
            if (rzpStatus === 'authorized') {
                // Capture authorized payment strictly before marking order paid
                const capRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}/capture`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Basic ${auth}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        amount: Number(rzpPayment.amount),
                        currency: 'INR',
                    }),
                });
                if (capRes.ok) {
                    rzpPayment = await capRes.json();
                    rzpStatus = String(rzpPayment?.status || '').toLowerCase();
                } else {
                    const errTxt = await capRes.text();
                    console.error('Razorpay capture failed:', errTxt);
                    return jsonRes({ error: 'Razorpay payment was authorized but capture failed.' });
                }
            }

            if (rzpStatus !== 'captured') {
                return jsonRes({ error: `Razorpay payment is not captured (status: ${rzpPayment?.status}).` });
            }

            verifiedIntentId = payId;
        } else if (normalizedGateway === 'dodo') {
            const apiKey = Deno.env.get('DODO_API_KEY') || gwCfg?.dodo?.api_key;
            const environment = Deno.env.get('DODO_ENVIRONMENT') || gwCfg?.dodo?.environment || 'test_mode';
            if (!apiKey) {
                return jsonRes({ error: 'Dodo API key not configured.' });
            }

            const isLive = ['live_mode', 'live', 'production'].includes(environment);
            const apiBase = isLive ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';

            let verifiedDodo = false;
            let resolvedPayId: string | null = payment_id && String(payment_id).startsWith('pay_') ? payment_id : null;
            let dodoData: any = null;

            // Check direct payment ID first, else checkout session stored on order
            if (resolvedPayId) {
                const res = await fetch(`${apiBase}/payments/${resolvedPayId}`, {
                    headers: { 'Authorization': `Bearer ${apiKey}` },
                });
                if (res.ok) {
                    dodoData = await res.json();
                    const st = String(dodoData?.status || '').toLowerCase();
                    verifiedDodo = ['succeeded', 'paid', 'active'].includes(st);
                }
            }

            if (!verifiedDodo && order.dodo_session_id) {
                const sessRes = await fetch(`${apiBase}/checkouts/${order.dodo_session_id}`, {
                    headers: { 'Authorization': `Bearer ${apiKey}` },
                });
                if (sessRes.ok) {
                    const sessData = await sessRes.json();
                    if (sessData?.payment_id) {
                        resolvedPayId = sessData.payment_id;
                        const payRes = await fetch(`${apiBase}/payments/${resolvedPayId}`, {
                            headers: { 'Authorization': `Bearer ${apiKey}` },
                        });
                        if (payRes.ok) {
                            dodoData = await payRes.json();
                            const st = String(dodoData?.status || '').toLowerCase();
                            verifiedDodo = ['succeeded', 'paid', 'active'].includes(st);
                        }
                    } else if (['succeeded', 'paid'].includes(String(sessData?.payment_status || '').toLowerCase())) {
                        verifiedDodo = true;
                    }
                }
            }

            // Fallback: check if a verified completed transaction already recorded this store_order_id
            if (!verifiedDodo) {
                const { data: completedTxn } = await supabaseAdmin
                    .from('transactions')
                    .select('id, amount, currency, provider_transaction_id, metadata')
                    .eq('user_id', user.id)
                    .eq('status', 'completed')
                    .eq('plan_id', 'STORE_ORDER')
                    .contains('metadata', { store_order_id })
                    .maybeSingle();

                if (completedTxn && Number(completedTxn.amount || 0) + 0.05 >= Number(order.total_amount || 0)) {
                    verifiedDodo = true;
                    resolvedPayId = completedTxn.provider_transaction_id || resolvedPayId || completedTxn.id;
                }
            }

            if (!verifiedDodo) {
                return jsonRes({ error: 'Dodo payment has not been verified yet.' });
            }

            if (dodoData?.metadata?.store_order_id && dodoData.metadata.store_order_id !== store_order_id) {
                return jsonRes({ error: 'Dodo payment order mismatch.' });
            }
            if (dodoData && typeof dodoData.total_amount === 'number' && String(dodoData.currency || '').toUpperCase() === 'EUR') {
                const expectedCents = Math.round(Number(order.total_amount || 0) * 100);
                if (dodoData.total_amount < expectedCents - 5) {
                    return jsonRes({ error: 'Dodo paid amount mismatch.' });
                }
            }

            verifiedIntentId = resolvedPayId || order.dodo_session_id || 'dodo-verified';
        } else {
            return jsonRes({ error: 'Unsupported or unverified payment gateway.' });
        }

        // ─── Prevent payment ID replay across distinct orders ─────────────────────
        if (verifiedIntentId && !['dodo-verified', 'beta', 'coupon'].includes(verifiedIntentId)) {
            const { data: existingClaim } = await supabaseAdmin
                .from('store_orders')
                .select('id')
                .eq('payment_intent_id', verifiedIntentId)
                .neq('id', store_order_id)
                .limit(1)
                .maybeSingle();
            if (existingClaim?.id) {
                console.error(`Payment replay blocked: ${verifiedIntentId} already used by order ${existingClaim.id}`);
                return jsonRes({ error: 'This payment reference has already been used for another order.' });
            }
        }

        // ─── Atomically finalize order, decrement stock, increment coupon ─────────
        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('complete_store_order', {
            p_store_order_id: store_order_id,
            p_payment_intent_id: verifiedIntentId,
            p_gateway: normalizedGateway,
        });

        if (rpcErr || rpcRes?.error) {
            console.error('complete_store_order RPC error:', rpcErr?.message || rpcRes?.error);
            return jsonRes({ error: rpcErr?.message || rpcRes?.error || 'Failed to finalize order.' });
        }

        console.log(`✅ store_order ${store_order_id} verified & fulfilled via ${normalizedGateway} (${verifiedIntentId})`);
        return jsonRes({ success: true, already_paid: Boolean(rpcRes?.already_paid) });
    } catch (err: any) {
        console.error('finalize-store-order error:', err?.message || err);
        return jsonRes({ error: err?.message || 'Unexpected error' });
    }
});

function jsonRes(body: object) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
