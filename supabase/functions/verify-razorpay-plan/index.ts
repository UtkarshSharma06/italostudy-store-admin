// @ts-nocheck
// ============================================================================
// verify-razorpay-plan — Cryptographic & Razorpay API verification for
// one-time plan passes (e.g. Global Plus) & Razorpay subscription upgrades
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
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

    try {
        const supabaseAdmin = createClient(
            Deno.env.get('SUPABASE_URL') || '',
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
        );

        const authHeader = req.headers.get('Authorization');
        if (!authHeader) return jsonRes({ success: false, error: 'Unauthorized' });

        const { data: { user }, error: authErr } = await supabaseAdmin.auth.getUser(
            authHeader.replace('Bearer ', '')
        );
        if (authErr || !user) return jsonRes({ success: false, error: 'Unauthorized' });

        const body = await req.json();
        const {
            transaction_id,
            razorpay_payment_id,
            razorpay_order_id,
            razorpay_subscription_id,
            razorpay_signature,
        } = body || {};

        if (!transaction_id || !razorpay_payment_id) {
            return jsonRes({ success: false, error: 'transaction_id and razorpay_payment_id are required.' });
        }

        const { data: txn, error: txnErr } = await supabaseAdmin
            .from('transactions')
            .select('*')
            .eq('id', transaction_id)
            .eq('user_id', user.id)
            .single();

        if (txnErr || !txn) {
            return jsonRes({ success: false, error: 'Transaction not found.' });
        }

        const planId = txn.plan_id;
        const tier = planId === 'explorer' || planId === 'free'
            ? 'initiate'
            : planId === 'pro'
                ? 'pro'
                : 'global';

        if (txn.status === 'completed') {
            return jsonRes({ success: true, plan: planId, tier, already_completed: true });
        }

        // Prevent replay across transactions
        const { data: claimed } = await supabaseAdmin
            .from('transactions')
            .select('id')
            .eq('provider_transaction_id', razorpay_payment_id)
            .eq('status', 'completed')
            .neq('id', transaction_id)
            .limit(1)
            .maybeSingle();
        if (claimed?.id) {
            return jsonRes({ success: false, error: 'This payment reference has already been claimed.' });
        }

        const { data: cfg } = await supabaseAdmin
            .from('system_settings')
            .select('value')
            .eq('key', 'payment_gateways')
            .maybeSingle();

        const rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID') || cfg?.value?.razorpay?.key_id;
        const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET') || cfg?.value?.razorpay?.key_secret;
        if (!rzpKeyId || !rzpKeySecret) {
            return jsonRes({ success: false, error: 'Razorpay is not configured on the server.' });
        }

        const isOneTime = Boolean(txn.metadata?.is_one_time || txn.metadata?.razorpay_order_id);
        const expectedOrderId = txn.metadata?.razorpay_order_id || null;
        const expectedSubId = txn.metadata?.razorpay_subscription_id || razorpay_subscription_id || null;

        if (!razorpay_signature) {
            return jsonRes({ success: false, error: 'Missing Razorpay signature.' });
        }

        if (isOneTime) {
            if (!expectedOrderId || (razorpay_order_id && razorpay_order_id !== expectedOrderId)) {
                return jsonRes({ success: false, error: 'Razorpay order ID mismatch.' });
            }
            const expectedSig = await computeHmacSha256Hex(rzpKeySecret, `${expectedOrderId}|${razorpay_payment_id}`);
            if (!timingSafeEqualHex(expectedSig, String(razorpay_signature).toLowerCase())) {
                return jsonRes({ success: false, error: 'Invalid Razorpay payment signature.' });
            }
        } else {
            if (!expectedSubId) {
                return jsonRes({ success: false, error: 'Missing Razorpay subscription ID.' });
            }
            const expectedSig = await computeHmacSha256Hex(rzpKeySecret, `${razorpay_payment_id}|${expectedSubId}`);
            if (!timingSafeEqualHex(expectedSig, String(razorpay_signature).toLowerCase())) {
                return jsonRes({ success: false, error: 'Invalid Razorpay subscription signature.' });
            }
        }

        const auth = btoa(`${rzpKeyId}:${rzpKeySecret}`);
        const payRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpay_payment_id)}`, {
            headers: { 'Authorization': `Basic ${auth}` },
        });
        if (!payRes.ok) {
            return jsonRes({ success: false, retry: true, error: 'Could not confirm payment with Razorpay API.' });
        }
        let rzpPay = await payRes.json();

        if (isOneTime && rzpPay.order_id !== expectedOrderId) {
            return jsonRes({ success: false, error: 'Razorpay payment order binding mismatch.' });
        }
        if (String(rzpPay?.currency || '').toUpperCase() !== 'INR') {
            return jsonRes({ success: false, error: 'Razorpay currency mismatch.' });
        }

        const expectedPaise = Number(txn.metadata?.razorpay_amount_paise || Math.round(Number(txn.amount || 0) * 100));
        if (expectedPaise > 0 && Number(rzpPay.amount || 0) < expectedPaise) {
            return jsonRes({ success: false, error: 'Razorpay paid amount does not match plan total.' });
        }

        let st = String(rzpPay?.status || '').toLowerCase();
        if (st === 'authorized') {
            const capRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpay_payment_id)}/capture`, {
                method: 'POST',
                headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ amount: Number(rzpPay.amount), currency: 'INR' }),
            });
            if (capRes.ok) {
                rzpPay = await capRes.json();
                st = String(rzpPay?.status || '').toLowerCase();
            } else {
                return jsonRes({ success: false, error: 'Payment was authorized but capture failed.' });
            }
        }

        if (st !== 'captured') {
            return jsonRes({ success: false, error: `Razorpay payment not captured (status: ${rzpPay?.status}).` });
        }

        const durVal = Number(txn.duration_value ?? txn.metadata?.duration_value ?? 1) || 1;
        const durUnit = String(txn.duration_unit ?? txn.metadata?.duration_unit ?? 'months');

        const { data: prof } = await supabaseAdmin
            .from('profiles')
            .select('subscription_expiry_date')
            .eq('id', user.id)
            .single();

        let expiryDate = prof?.subscription_expiry_date && new Date(prof.subscription_expiry_date) > new Date()
            ? new Date(prof.subscription_expiry_date)
            : new Date();

        if (durUnit === 'years') expiryDate.setFullYear(expiryDate.getFullYear() + durVal);
        else if (durUnit === 'days') expiryDate.setDate(expiryDate.getDate() + durVal);
        else expiryDate.setMonth(expiryDate.getMonth() + durVal);

        await supabaseAdmin
            .from('transactions')
            .update({
                status: 'completed',
                provider_transaction_id: razorpay_payment_id,
                metadata: {
                    ...txn.metadata,
                    razorpay_payment_id,
                    verified_at: new Date().toISOString(),
                },
            })
            .eq('id', transaction_id);

        await supabaseAdmin
            .from('profiles')
            .update({
                selected_plan: planId,
                subscription_tier: tier,
                subscription_expiry_date: expiryDate.toISOString(),
                payment_provider: 'razorpay',
                provider_subscription_id: isOneTime ? razorpay_payment_id : expectedSubId,
                updated_at: new Date().toISOString(),
            })
            .eq('id', user.id);

        return jsonRes({
            success: true,
            plan: planId,
            tier,
            expiry_date: expiryDate.toISOString(),
        });
    } catch (err: any) {
        console.error('verify-razorpay-plan error:', err?.message || err);
        return jsonRes({ success: false, error: err?.message || 'Unexpected verification error' });
    }
});

function jsonRes(body: object) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
