// @ts-nocheck
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, dodo-signature, webhook-signature, webhook-id, webhook-timestamp',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function decodeWebhookSecret(secret: string): Uint8Array {
    if (secret.startsWith('whsec_')) {
        const b64 = secret.slice(6);
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    }
    return new TextEncoder().encode(secret);
}

// ── Webhook Signature verification (Standard Webhooks + raw hex HMAC) ───────
async function verifyDodoSignature(req: Request, rawBody: string, secret: string): Promise<boolean> {
    try {
        const webhookId = req.headers.get('webhook-id') || '';
        const webhookTs = req.headers.get('webhook-timestamp') || '';
        const stdSig = req.headers.get('webhook-signature') || '';
        const dodoSig = req.headers.get('dodo-signature') || '';

        if (webhookId && webhookTs && stdSig) {
            const secretBytes = decodeWebhookSecret(secret);
            const key = await crypto.subtle.importKey(
                'raw',
                secretBytes,
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign']
            );
            const signedPayload = new TextEncoder().encode(`${webhookId}.${webhookTs}.${rawBody}`);
            const sigBuf = await crypto.subtle.sign('HMAC', key, signedPayload);
            const bytes = new Uint8Array(sigBuf);
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            const expectedB64 = btoa(bin);

            const candidates = stdSig.split(/\s+/).map((part) => {
                const idx = part.indexOf(',');
                return idx >= 0 ? part.slice(idx + 1) : part;
            });
            if (candidates.some((cand) => cand === expectedB64)) return true;
        }

        const rawSigHeader = dodoSig || stdSig;
        if (rawSigHeader) {
            const encoder = new TextEncoder();
            const key = await crypto.subtle.importKey(
                'raw',
                encoder.encode(secret),
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign']
            );
            const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
            const expectedHex = Array.from(new Uint8Array(sigBuffer))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('');
            return expectedHex === rawSigHeader;
        }

        return false;
    } catch {
        return false;
    }
}

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

    const rawBody = await req.text();
    const supabaseAdmin = createClient(
        Deno.env.get('SUPABASE_URL') || '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    );

    let webhookSecret = Deno.env.get('DODO_WEBHOOK_SECRET');
    if (!webhookSecret) {
        const { data: cfg } = await supabaseAdmin
            .from('system_settings')
            .select('value')
            .eq('key', 'payment_gateways')
            .maybeSingle();
        webhookSecret = cfg?.value?.dodo?.webhook_secret || '';
    }

    if (!webhookSecret) {
        console.error('❌ DODO_WEBHOOK_SECRET not configured — rejecting webhook');
        return new Response(JSON.stringify({ error: 'Webhook verification secret not configured' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
    }

    const valid = await verifyDodoSignature(req, rawBody, webhookSecret);
    if (!valid) {
        console.error('❌ Dodo webhook signature invalid or missing');
        return new Response(JSON.stringify({ error: 'Invalid signature' }), {
            status: 401,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
    }

    let event: any;
    try {
        event = JSON.parse(rawBody);
    } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
    }

    console.log(`📨 Dodo webhook received: ${event.type || event.event}`);

    const eventType = event.type || event.event;
    
    if (eventType !== 'payment.succeeded' && eventType !== 'subscription.renewed') {
        return jsonRes({ received: true, action: 'ignored', reason: 'unhandled_event' });
    }

    try {
        const paymentData = event.data || event.payload || event;
        const paymentId = paymentData.payment_id || paymentData.id;
        const subscriptionId = paymentData.subscription_id;
        const checkoutSessionId = paymentData.checkout_session_id || paymentData.session_id || null;
        
        const amount = (paymentData.total_amount || paymentData.amount || 0) / 100;
        const currency = paymentData.currency || 'EUR';

        console.log(`Payment info: payment=${paymentId}, sub=${subscriptionId}, session=${checkoutSessionId}, amount=${amount}`);

        if (!subscriptionId) {
            // 1. Check if this is an italostudy-store one-time order payment
            const metaTxnId = paymentData?.metadata?.transaction_id || null;
            let resolvedStoreOrderId = paymentData?.metadata?.store_order_id || null;
            let matchedStoreTxn: any = null;

            if (metaTxnId) {
                const { data: t } = await supabaseAdmin
                    .from('transactions')
                    .select('*')
                    .eq('id', metaTxnId)
                    .maybeSingle();
                if (t) matchedStoreTxn = t;
            }
            if (!matchedStoreTxn && checkoutSessionId) {
                const { data: t } = await supabaseAdmin
                    .from('transactions')
                    .select('*')
                    .or(`provider_transaction_id.eq.${checkoutSessionId},metadata->>dodo_session_id.eq.${checkoutSessionId}`)
                    .maybeSingle();
                if (t) matchedStoreTxn = t;
            }
            if (!matchedStoreTxn && paymentId) {
                const { data: t } = await supabaseAdmin
                    .from('transactions')
                    .select('*')
                    .or(`provider_transaction_id.eq.${paymentId},metadata->>dodo_payment_id.eq.${paymentId}`)
                    .maybeSingle();
                if (t) matchedStoreTxn = t;
            }

            if (matchedStoreTxn && matchedStoreTxn.plan_id === 'STORE_ORDER') {
                resolvedStoreOrderId = resolvedStoreOrderId
                    || matchedStoreTxn.metadata?.store_order_id
                    || matchedStoreTxn.metadata?.storeOrderId
                    || null;
            }

            if (!resolvedStoreOrderId && checkoutSessionId) {
                const { data: sOrder } = await supabaseAdmin
                    .from('store_orders')
                    .select('id')
                    .eq('dodo_session_id', checkoutSessionId)
                    .maybeSingle();
                if (sOrder?.id) resolvedStoreOrderId = sOrder.id;
            }

            if (resolvedStoreOrderId) {
                const { data: storeOrder } = await supabaseAdmin
                    .from('store_orders')
                    .select('id, total_amount, status')
                    .eq('id', resolvedStoreOrderId)
                    .maybeSingle();

                if (storeOrder) {
                    const paidCents = Number(paymentData.total_amount ?? paymentData.amount ?? 0);
                    const expectedCents = Math.round(Number(storeOrder.total_amount || 0) * 100);
                    if (
                        String(currency || '').toUpperCase() === 'EUR' &&
                        paidCents > 0 &&
                        expectedCents > 0 &&
                        paidCents < expectedCents - 5
                    ) {
                        console.error(`❌ Dodo webhook amount mismatch for store_order=${resolvedStoreOrderId}: paid=${paidCents} expected=${expectedCents}`);
                        return jsonRes({ received: true, action: 'rejected', reason: 'amount_mismatch' });
                    }

                    if (matchedStoreTxn && matchedStoreTxn.status !== 'completed') {
                        await supabaseAdmin
                            .from('transactions')
                            .update({
                                status: 'completed',
                                provider_transaction_id: paymentId || checkoutSessionId || matchedStoreTxn.id,
                                metadata: {
                                    ...(matchedStoreTxn.metadata || {}),
                                    payment_id: paymentId,
                                    dodo_payment_id: paymentId,
                                    dodo_session_id: checkoutSessionId || matchedStoreTxn.metadata?.dodo_session_id || null,
                                    webhook_event: eventType,
                                    verified_at: new Date().toISOString(),
                                },
                            })
                            .eq('id', matchedStoreTxn.id);
                    }

                    await supabaseAdmin.rpc('complete_store_order', {
                        p_store_order_id: resolvedStoreOrderId,
                        p_payment_intent_id: paymentId || checkoutSessionId || 'dodo-webhook',
                        p_gateway: 'dodo',
                    });

                    console.log(`✅ Store order fulfilled via dodo-webhook: order=${resolvedStoreOrderId} payment=${paymentId}`);
                    return jsonRes({ received: true, action: 'store_order_fulfilled', store_order_id: resolvedStoreOrderId });
                }
            }

            // 1b. Check if this is a one-time plan transaction (e.g. Global Plus or custom Admin plan)
            if (matchedStoreTxn && matchedStoreTxn.plan_id && !['STORE_ORDER', 'COURSE'].includes(matchedStoreTxn.plan_id)) {
                if (matchedStoreTxn.status !== 'completed') {
                    await supabaseAdmin
                        .from('transactions')
                        .update({
                            status: 'completed',
                            provider_transaction_id: paymentId || checkoutSessionId || matchedStoreTxn.id,
                            metadata: {
                                ...(matchedStoreTxn.metadata || {}),
                                payment_id: paymentId,
                                dodo_payment_id: paymentId,
                                dodo_session_id: checkoutSessionId || matchedStoreTxn.metadata?.dodo_session_id || null,
                                webhook_event: eventType,
                                verified_at: new Date().toISOString(),
                            },
                        })
                        .eq('id', matchedStoreTxn.id);
                }

                const durVal = matchedStoreTxn.duration_value || matchedStoreTxn.metadata?.duration_value || 1;
                const durUnit = matchedStoreTxn.duration_unit || matchedStoreTxn.metadata?.duration_unit || 'months';
                const { data: prof } = await supabaseAdmin
                    .from('profiles')
                    .select('subscription_expiry_date')
                    .eq('id', matchedStoreTxn.user_id)
                    .single();
                let newExpiry = prof?.subscription_expiry_date && new Date(prof.subscription_expiry_date) > new Date()
                    ? new Date(prof.subscription_expiry_date)
                    : new Date();
                if (durUnit === 'years') newExpiry.setFullYear(newExpiry.getFullYear() + durVal);
                else if (durUnit === 'days') newExpiry.setDate(newExpiry.getDate() + durVal);
                else newExpiry.setMonth(newExpiry.getMonth() + durVal);

                const oneTimeTier = matchedStoreTxn.plan_id === 'pro' ? 'pro' : ['explorer', 'free'].includes(matchedStoreTxn.plan_id) ? 'initiate' : 'global';
                await supabaseAdmin
                    .from('profiles')
                    .update({
                        selected_plan: matchedStoreTxn.plan_id,
                        subscription_tier: oneTimeTier,
                        subscription_expiry_date: newExpiry.toISOString(),
                        payment_provider: 'dodo',
                        provider_subscription_id: paymentId || checkoutSessionId || matchedStoreTxn.id,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', matchedStoreTxn.user_id);

                return jsonRes({ received: true, action: 'one_time_plan_fulfilled', plan_id: matchedStoreTxn.plan_id });
            }

            // 2. Otherwise it could be a course payment.
            const { data: courseTxns, error: cTxnErr } = await supabaseAdmin
                .from('course_transactions')
                .select('*')
                .eq('provider_payment_id', paymentId)
                .limit(1);

            if (!cTxnErr && courseTxns && courseTxns.length > 0) {
                const cTxn = courseTxns[0];
                console.log(`Processing one-time Dodo payment for course_txn=${cTxn.id}`);
                
                // We can just invoke verify-course-payment to handle fulfillment safely
                // Pass auth header as service role key to bypass RLS in the edge function if necessary
                const { error: invokeErr } = await supabaseAdmin.functions.invoke('verify-course-payment', {
                    body: {
                        transaction_id: cTxn.id,
                        payment_id: paymentId,
                        dodo_status: 'succeeded',
                        gateway: 'dodo'
                    },
                    headers: {
                        // verify-course-payment requires an auth token. We can't forge a user token easily,
                        // so we'll update the course_transaction directly here to ensure it goes through
                        // or we could skip invoke and just fulfill here. 
                        // Actually, verify-course-payment checks `user.id` against `txn.user_id`. So it won't work with service_role.
                    }
                });
                
                // Since verify-course-payment requires user authentication, we will manually fulfill it here.
                if (cTxn.status === 'pending') {
                    // Update transaction
                    await supabaseAdmin.from('course_transactions')
                        .update({ status: 'completed' })
                        .eq('id', cTxn.id);
                        
                    // Get course expiry
                    const { data: course } = await supabaseAdmin.from('courses').select('expiry_days').eq('id', cTxn.course_id).single();
                    const expiryDays = course?.expiry_days || 365;
                    const expiresAt = new Date();
                    expiresAt.setDate(expiresAt.getDate() + expiryDays);

                    // Enroll user
                    await supabaseAdmin.from('course_enrollments')
                        .upsert([{
                            user_id: cTxn.user_id,
                            course_id: cTxn.course_id,
                            amount_paid_eur: cTxn.amount_eur,
                            expires_at: expiresAt.toISOString(),
                            status: 'active',
                        }], { onConflict: 'user_id,course_id' });
                        
                    console.log(`✅ Course enrollment created via webhook for user=${cTxn.user_id} course=${cTxn.course_id}`);
                }
                return jsonRes({ received: true, action: 'course_payment_processed' });
            }

            return jsonRes({ received: true, action: 'ignored', reason: 'no_subscription_id_and_not_course' });
        }

        const { data: originalTxns, error: txnErr } = await supabaseAdmin
            .from('transactions')
            .select('*')
            .eq('payment_method', 'dodo')
            .or(`provider_transaction_id.eq.${subscriptionId},metadata->>dodo_subscription_id.eq.${subscriptionId},metadata->>subscription_id.eq.${subscriptionId}`)
            .order('created_at', { ascending: true })
            .limit(1);

        if (txnErr || !originalTxns || originalTxns.length === 0) {
            console.warn(`No original transaction found for Dodo subscription: ${subscriptionId}`);
            return jsonRes({ received: true, action: 'skipped', reason: 'transaction_not_found' });
        }

        const originalTxn = originalTxns[0];

        let targetTransactionId = originalTxn.id;
        const isStoreTransaction = !['global', 'global_plus', 'elite', 'pro', 'explorer'].includes(originalTxn.plan_id || '');

        if (originalTxn.status === 'pending') {
            console.log(`Processing initial Dodo payment for txn=${originalTxn.id}`);
            const { error: updErr } = await supabaseAdmin
                .from('transactions')
                .update({
                    status: 'completed',
                    provider_transaction_id: paymentId,
                    metadata: {
                        ...(originalTxn.metadata || {}),
                        payment_id: paymentId,
                        subscription_id: subscriptionId,
                        webhook_event: eventType
                    }
                })
                .eq('id', originalTxn.id);

            if (updErr) {
                console.error('❌ Failed to update initial Dodo transaction:', updErr.message);
                throw updErr;
            }
        } else {
            if (originalTxn.provider_transaction_id === paymentId || originalTxn.metadata?.payment_id === paymentId) {
                console.log(`Payment ${paymentId} is the initial payment. Already processed.`);
                return jsonRes({ received: true, action: 'skipped', reason: 'initial_payment' });
            }

            const { data: existingRenewal } = await supabaseAdmin
                .from('transactions')
                .select('id')
                .eq('provider_transaction_id', paymentId)
                .maybeSingle();

            if (existingRenewal) {
                console.log(`ℹ️ Renewal transaction already exists for payment ${paymentId}`);
                return jsonRes({ received: true, action: 'skipped', reason: 'already_exists' });
            }

            console.log(`Processing Dodo renewal transaction for subscription=${subscriptionId}`);
            
            const { data: insertedRenewal, error: insertErr } = await supabaseAdmin
                .from('transactions')
                .insert({
                    user_id: originalTxn.user_id,
                    plan_id: originalTxn.plan_id,
                    amount: amount,
                    currency: currency,
                    status: 'completed',
                    payment_method: 'dodo_autopay',
                    provider_transaction_id: paymentId,
                    metadata: {
                        subscription_id: subscriptionId,
                        is_renewal: true,
                        original_transaction_id: originalTxn.id,
                        webhook_event: eventType
                    }
                })
                .select('id')
                .single();

            if (insertErr || !insertedRenewal) {
                console.error('❌ Failed to insert Dodo renewal transaction:', insertErr?.message);
                throw insertErr;
            }
            targetTransactionId = insertedRenewal.id;
            console.log(`✅ Dodo renewal transaction inserted for payment ${paymentId}`);
        }

        // Grant store order fulfillment OR plan/subscription extensions
        if (isStoreTransaction) {
            const subStoreOrderId = originalTxn.metadata?.store_order_id || originalTxn.metadata?.storeOrderId;
            if (subStoreOrderId) {
                await supabaseAdmin.rpc('complete_store_order', {
                    p_store_order_id: subStoreOrderId,
                    p_payment_intent_id: paymentId || subscriptionId,
                    p_gateway: 'dodo',
                });
            }
        } else if (originalTxn.user_id) {
            let targetTier = 'pro';
            switch (originalTxn.plan_id) {
                case 'global':
                case 'global_plus':
                case 'elite': targetTier = 'global'; break;
                case 'pro': targetTier = 'pro'; break;
                case 'explorer': targetTier = 'initiate'; break;
            }

            const durVal = originalTxn.duration_value || originalTxn.metadata?.duration_value || 1;
            const durUnit = originalTxn.duration_unit || originalTxn.metadata?.duration_unit || 'months';

            const { data: profile } = await supabaseAdmin
                .from('profiles')
                .select('subscription_expiry_date')
                .eq('id', originalTxn.user_id)
                .single();
            
            let oldExpiry = profile?.subscription_expiry_date ? new Date(profile.subscription_expiry_date) : null;
            let newExpiry = new Date();
            
            if (oldExpiry && oldExpiry > new Date()) {
                newExpiry = oldExpiry;
            }
            
            if (durUnit === 'months') {
                newExpiry.setMonth(newExpiry.getMonth() + durVal);
            } else if (durUnit === 'years') {
                newExpiry.setFullYear(newExpiry.getFullYear() + durVal);
            } else if (durUnit === 'days') {
                newExpiry.setDate(newExpiry.getDate() + durVal);
            }

            await supabaseAdmin
                .from('profiles')
                .update({
                    selected_plan: originalTxn.plan_id,
                    subscription_tier: targetTier,
                    subscription_expiry_date: newExpiry.toISOString(),
                    payment_provider: 'dodo',
                    provider_subscription_id: subscriptionId,
                    updated_at: new Date().toISOString()
                })
                .eq('id', originalTxn.user_id);

            console.log(`✅ Profile updated: tier=${targetTier}, expiry=${newExpiry.toISOString()}`);
        }

        return jsonRes({ received: true, action: 'processed', subscription_id: subscriptionId, payment_id: paymentId, transaction_id: targetTransactionId });

    } catch (err: any) {
        console.error('dodo-webhook error:', err.message);
        return jsonRes({ received: true, error: err.message });
    }
});

function jsonRes(body: object) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
