// @ts-nocheck
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Valid italostudy-app subscription plan IDs.
// ONLY these are allowed to update profiles.selected_plan.
// Anything else (e.g. 'STORE_ORDER') is treated as a store transaction.
const VALID_PLAN_IDS = ['explorer', 'pro', 'elite', 'global'];

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const supabaseServiceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRole);

        // ─── Auth ─────────────────────────────────────────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) {
            return new Response(JSON.stringify({ error: 'Missing Authorization header' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(
            authHeader.replace('Bearer ', '')
        );

        if (authError || !user) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Parse body ───────────────────────────────────────────────────────────
        const body = await req.json();
        const { transaction_id, payment_id, dodo_status } = body;

        console.log('verify-dodo-payment called:', { transaction_id, payment_id, dodo_status });

        if (!transaction_id) {
            return new Response(JSON.stringify({ error: 'transaction_id is required' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Load transaction ─────────────────────────────────────────────────────
        const { data: txn, error: txnErr } = await supabaseAdmin
            .from('transactions')
            .select('*')
            .eq('id', transaction_id)
            .single();

        if (txnErr || !txn) {
            console.error('Transaction not found:', transaction_id, txnErr?.message);
            return new Response(JSON.stringify({ error: 'Order not found. Please contact support.' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        if (txn.user_id !== user.id) {
            console.error('Unauthorized verify-dodo-payment attempt by user:', user.id, 'owner:', txn.user_id);
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── STRICT SEPARATION ────────────────────────────────────────────────────
        // Determine transaction type FIRST based on plan_id.
        // italostudy-store purchases use plan_id = 'STORE_ORDER' (or any non-subscription value).
        // italostudy-app subscriptions use plan_id in VALID_PLAN_IDS.
        // These two paths are COMPLETELY separate — store never touches profiles,
        // subscriptions never touch store_orders.
        const isStoreTransaction = !VALID_PLAN_IDS.includes(txn.plan_id);
        const storeOrderId = txn.metadata?.store_order_id || txn.metadata?.storeOrderId || null;

        console.log(`Type: ${isStoreTransaction ? 'STORE' : 'SUBSCRIPTION'} | plan_id: ${txn.plan_id} | storeOrderId: ${storeOrderId}`);

        // ─── Already completed ────────────────────────────────────────────────────
        if (txn.status === 'completed') {
            console.log('Transaction already completed:', transaction_id);
            if (isStoreTransaction && storeOrderId) {
                await supabaseAdmin.rpc('complete_store_order', {
                    p_store_order_id: storeOrderId,
                    p_payment_intent_id: txn.provider_transaction_id || payment_id || transaction_id,
                    p_gateway: 'dodo',
                });
            }
            return new Response(JSON.stringify({
                success: true,
                already_completed: true,
                type: isStoreTransaction ? 'store_order' : 'subscription'
            }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Dodo says failed/cancelled ───────────────────────────────────────────
        if (dodo_status && dodo_status !== 'succeeded' && dodo_status !== 'pending') {
            console.log('Dodo reported non-success status:', dodo_status);
            await supabaseAdmin
                .from('transactions')
                .update({ status: 'failed', metadata: { ...txn.metadata, dodo_status } })
                .eq('id', transaction_id);
            return new Response(JSON.stringify({ success: false, status: dodo_status }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Get Dodo API key ─────────────────────────────────────────────────────
        let apiKey = Deno.env.get('DODO_API_KEY');
        const environment = Deno.env.get('DODO_ENVIRONMENT') || 'test_mode';

        if (!apiKey) {
            const { data: cfg } = await supabaseAdmin
                .from('system_settings').select('value').eq('key', 'payment_gateways').single();
            apiKey = cfg?.value?.dodo?.api_key;
        }

        if (!apiKey) {
            console.error('DODO_API_KEY not configured');
            return new Response(JSON.stringify({ error: 'Payment configuration missing. Contact support.' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const isLive = environment === 'live_mode' || environment === 'production' || environment === 'live';
        const apiBase = isLive ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';

        // ─── Verify payment with Dodo API (NEVER trust client dodo_status alone) ───
        let verifiedSuccess = false;
        let pendingGateway = false;
        let dodoPaymentData: any = null;
        let resolvedPaymentId: string | null = payment_id || txn.metadata?.dodo_payment_id || null;

        const dodoSessionId = txn.metadata?.dodo_session_id || null;
        const subId = txn.metadata?.dodo_subscription_id || (txn.provider_transaction_id && !String(txn.provider_transaction_id).startsWith('cks_') && !String(txn.provider_transaction_id).startsWith('pay_') ? txn.provider_transaction_id : null);

        if (resolvedPaymentId) {
            console.log('Verifying payment with Dodo API (payment_id):', resolvedPaymentId);
            try {
                const dodoRes = await fetch(`${apiBase}/payments/${resolvedPaymentId}`, {
                    headers: { 'Authorization': `Bearer ${apiKey}` }
                });
                if (dodoRes.ok) {
                    dodoPaymentData = await dodoRes.json();
                    const st = String(dodoPaymentData?.status || '').toLowerCase();
                    if (st === 'succeeded' || st === 'paid' || st === 'active') {
                        verifiedSuccess = true;
                    } else if (st === 'processing' || st === 'pending' || st === 'requires_customer_action' || st === '') {
                        pendingGateway = true;
                    }
                } else {
                    console.warn('Dodo payment lookup failed, status:', dodoRes.status);
                    if (dodoRes.status >= 500 || dodoRes.status === 429) pendingGateway = true;
                }
            } catch (fetchErr: any) {
                console.error('Dodo API fetch error:', fetchErr.message);
                pendingGateway = true;
            }
        }

        // If no payment_id yet (e.g. inline/redirect checkout session), query /checkouts/{session_id}
        if (!verifiedSuccess && dodoSessionId) {
            console.log('Verifying checkout session with Dodo API (session_id):', dodoSessionId);
            try {
                const sessRes = await fetch(`${apiBase}/checkouts/${dodoSessionId}`, {
                    headers: { 'Authorization': `Bearer ${apiKey}` }
                });
                if (sessRes.ok) {
                    const sessData = await sessRes.json();
                    const payStatus = String(sessData?.payment_status || sessData?.status || '').toLowerCase();
                    if (sessData?.payment_id) {
                        resolvedPaymentId = sessData.payment_id;
                        // Fetch full payment record for amount/metadata validation
                        const payRes = await fetch(`${apiBase}/payments/${resolvedPaymentId}`, {
                            headers: { 'Authorization': `Bearer ${apiKey}` }
                        });
                        if (payRes.ok) {
                            dodoPaymentData = await payRes.json();
                            const pst = String(dodoPaymentData?.status || '').toLowerCase();
                            verifiedSuccess = pst === 'succeeded' || pst === 'paid' || pst === 'active';
                        } else if (payStatus === 'succeeded' || payStatus === 'paid') {
                            verifiedSuccess = true;
                        }
                    } else if (payStatus === 'succeeded' || payStatus === 'paid') {
                        verifiedSuccess = true;
                    } else if (!payStatus || payStatus === 'processing' || payStatus === 'pending' || payStatus === 'open') {
                        pendingGateway = true;
                    }
                } else if (sessRes.status >= 500 || sessRes.status === 429) {
                    pendingGateway = true;
                }
            } catch (fetchErr: any) {
                console.error('Dodo checkout session fetch error:', fetchErr.message);
                pendingGateway = true;
            }
        }

        if (!verifiedSuccess && !isStoreTransaction && subId) {
            console.log('Verifying subscription with Dodo API (subscription_id):', subId);
            try {
                const dodoRes = await fetch(`${apiBase}/subscriptions/${subId}`, {
                    headers: { 'Authorization': `Bearer ${apiKey}` }
                });
                if (dodoRes.ok) {
                    dodoPaymentData = await dodoRes.json();
                    const st = String(dodoPaymentData?.status || '').toLowerCase();
                    if (st === 'active' || st === 'succeeded' || st === 'paid') {
                        verifiedSuccess = true;
                    } else if (st === 'pending' || st === 'on_hold') {
                        pendingGateway = true;
                    }
                } else if (dodoRes.status >= 500 || dodoRes.status === 429) {
                    pendingGateway = true;
                }
            } catch (fetchErr: any) {
                console.error('Dodo API fetch error:', fetchErr.message);
                pendingGateway = true;
            }
        }

        // Cross-check payment metadata & amount for store orders to prevent replay or amount mismatch
        if (verifiedSuccess && dodoPaymentData) {
            const metaTxnId = dodoPaymentData?.metadata?.transaction_id;
            const metaOrderId = dodoPaymentData?.metadata?.store_order_id;
            if (metaTxnId && metaTxnId !== transaction_id) {
                console.error('Payment replay blocked: Dodo payment metadata.transaction_id mismatch', metaTxnId, transaction_id);
                verifiedSuccess = false;
            }
            if (isStoreTransaction && storeOrderId && metaOrderId && metaOrderId !== storeOrderId) {
                console.error('Payment replay blocked: Dodo payment metadata.store_order_id mismatch', metaOrderId, storeOrderId);
                verifiedSuccess = false;
            }
        }

        if (verifiedSuccess && isStoreTransaction && storeOrderId) {
            const { data: storeOrder } = await supabaseAdmin
                .from('store_orders')
                .select('id, user_id, total_amount')
                .eq('id', storeOrderId)
                .maybeSingle();

            if (!storeOrder || storeOrder.user_id !== user.id) {
                verifiedSuccess = false;
            } else if (dodoPaymentData && typeof dodoPaymentData.total_amount === 'number' && String(dodoPaymentData.currency || '').toUpperCase() === 'EUR') {
                const expectedCents = Math.round(Number(storeOrder.total_amount) * 100);
                if (dodoPaymentData.total_amount < expectedCents - 5) {
                    console.error('Dodo amount mismatch:', dodoPaymentData.total_amount, '< expected', expectedCents);
                    verifiedSuccess = false;
                }
            }
        }

        if (!verifiedSuccess) {
            if (pendingGateway) {
                return new Response(JSON.stringify({
                    success: false,
                    pending: true,
                    message: 'Payment confirmation is still in progress with Dodo. Please wait a moment and retry.',
                }), {
                    status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
                });
            }
            console.log('Payment not verified as successful');
            await supabaseAdmin
                .from('transactions')
                .update({ status: 'failed', metadata: { ...txn.metadata, verification_failed: true } })
                .eq('id', transaction_id);
            return new Response(JSON.stringify({ success: false, message: 'Payment could not be verified with Dodo.' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Mark transaction completed ───────────────────────────────────────────
        console.log('Marking transaction completed:', transaction_id);
        const finalRef = resolvedPaymentId || dodoPaymentData?.id || dodoSessionId || transaction_id;

        if (finalRef && finalRef !== transaction_id) {
            const { data: replayTxn } = await supabaseAdmin
                .from('transactions')
                .select('id')
                .eq('provider_transaction_id', finalRef)
                .eq('status', 'completed')
                .neq('id', transaction_id)
                .limit(1)
                .maybeSingle();
            if (replayTxn?.id) {
                console.error('Dodo payment replay blocked on transaction:', finalRef, 'claimed by', replayTxn.id);
                return new Response(JSON.stringify({ success: false, message: 'This payment reference has already been used.' }), {
                    status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
                });
            }
        }
        const { error: updateErr } = await supabaseAdmin
            .from('transactions')
            .update({
                status: 'completed',
                provider_transaction_id: finalRef,
                metadata: {
                    ...txn.metadata,
                    dodo_status: dodoPaymentData?.status || dodo_status || 'succeeded',
                    payment_id: resolvedPaymentId,
                    dodo_payment_id: resolvedPaymentId,
                    verified_at: new Date().toISOString(),
                }
            })
            .eq('id', transaction_id);

        if (updateErr) {
            console.error('Failed to update transaction:', updateErr.message);
            return new Response(JSON.stringify({ error: 'Failed to record payment. Contact support.' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ═════════════════════════════════════════════════════════════════════════
        // STORE TRANSACTION PATH
        // Updates store_orders atomically via complete_store_order RPC.
        // ═════════════════════════════════════════════════════════════════════════
        if (isStoreTransaction) {
            if (storeOrderId) {
                const { data: completeRes, error: completeErr } = await supabaseAdmin.rpc('complete_store_order', {
                    p_store_order_id: storeOrderId,
                    p_payment_intent_id: finalRef,
                    p_gateway: 'dodo',
                });

                if (completeErr || completeRes?.error) {
                    console.error('complete_store_order failed:', completeErr?.message || completeRes?.error);
                    await supabaseAdmin
                        .from('store_orders')
                        .update({ status: 'paid', payment_intent_id: finalRef, payment_gateway: 'dodo' })
                        .eq('id', storeOrderId)
                        .eq('status', 'pending');
                } else {
                    console.log('✅ Store order fulfilled atomically:', storeOrderId);
                }
            } else {
                console.error('⚠️ Store transaction has no storeOrderId in metadata!');
            }

            // HARD STOP — never falls through to profile update
            return new Response(JSON.stringify({ success: true, type: 'store_order', store_order_id: storeOrderId }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ═════════════════════════════════════════════════════════════════════════
        // SUBSCRIPTION TRANSACTION PATH
        // Updates profiles only. store_orders is NEVER touched.
        // Only reachable when plan_id is in VALID_PLAN_IDS.
        // ═════════════════════════════════════════════════════════════════════════
        const planId = txn.plan_id;

        let tier = 'pro';
        if (planId === 'global' || planId === 'elite') tier = 'global';
        else if (planId === 'explorer') tier = 'initiate';

        // Read duration from columns first, fallback to metadata
        const durationValue = parseInt(txn.duration_value ?? txn.metadata?.duration_value ?? '1', 10) || 1;
        const durationUnit = txn.duration_unit ?? txn.metadata?.duration_unit ?? 'months';

        // Check if user has existing active subscription — extend from that
        const { data: existingProfile } = await supabaseAdmin
            .from('profiles')
            .select('subscription_expiry_date')
            .eq('id', txn.user_id)
            .single();

        let expiryDate = new Date();
        const oldExpiry = existingProfile?.subscription_expiry_date ? new Date(existingProfile.subscription_expiry_date) : null;
        if (oldExpiry && oldExpiry > new Date()) {
            expiryDate = oldExpiry;
        }

        if (durationUnit === 'years') expiryDate.setFullYear(expiryDate.getFullYear() + durationValue);
        else if (durationUnit === 'days') expiryDate.setDate(expiryDate.getDate() + durationValue);
        else expiryDate.setMonth(expiryDate.getMonth() + durationValue);

        // Resolve the actual Dodo subscription ID for cancellation support
        const dodoSubscriptionId = dodoPaymentData?.subscription_id || dodoPaymentData?.metadata?.subscription_id || payment_id || transaction_id;

        const { error: profileErr } = await supabaseAdmin
            .from('profiles')
            .update({
                selected_plan: planId,
                subscription_tier: tier,
                subscription_expiry_date: expiryDate.toISOString(),
                payment_provider: 'dodo',
                provider_subscription_id: dodoSubscriptionId,
                updated_at: new Date().toISOString(),
            })
            .eq('id', txn.user_id);

        if (profileErr) {
            console.error('Profile update failed:', profileErr.message);
        }

        console.log(`✅ Subscription verified: user=${txn.user_id} plan=${planId} tier=${tier} expires=${expiryDate.toISOString()}`);

        return new Response(JSON.stringify({ success: true, type: 'subscription' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

    } catch (err: any) {
        console.error('verify-dodo-payment unhandled error:', err.message);
        return new Response(JSON.stringify({ error: err.message || 'Unexpected error' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});
