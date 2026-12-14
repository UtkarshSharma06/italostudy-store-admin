// @ts-nocheck
// ============================================================
// create-razorpay-order — SUBSCRIPTION PAYMENTS (Razorpay)
// Called by CheckoutModal.handleRazorpay()
// Input:  { transactionId, gatewayPlanId, discountedAmount?, currency? }
// Output: { subscription_id }
//
// When discountedAmount is provided (coupon applied), a temporary Razorpay
// plan is created at the discounted price so the user pays the correct amount.
// ============================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

    try {
        const supabaseAdmin = createClient(
            Deno.env.get('SUPABASE_URL') || '',
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
        );

        // ── Auth ──────────────────────────────────────────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) return jsonRes({ error: 'Unauthorized' });

        const { data: { user }, error: authErr } = await supabaseAdmin.auth.getUser(
            authHeader.replace('Bearer ', '')
        );
        if (authErr || !user) return jsonRes({ error: 'Unauthorized' });

        // ── Body ──────────────────────────────────────────────────────────────────
        const body = await req.json();
        const { transactionId, gatewayPlanId, discountedAmount, currency, couponCode, isOneTime } = body;

        if (!transactionId) return jsonRes({ error: 'transactionId is required' });
        if (!isOneTime && !gatewayPlanId) return jsonRes({ error: 'gatewayPlanId (Razorpay Plan ID) is required' });

        // ── Verify transaction belongs to this user ───────────────────────────────
        const { data: txn, error: txnErr } = await supabaseAdmin
            .from('transactions')
            .select('*')
            .eq('id', transactionId)
            .eq('user_id', user.id)
            .single();

        if (txnErr || !txn) {
            console.error('Transaction not found or not owned by user:', transactionId);
            return jsonRes({ error: 'Order not found. Please try again.' });
        }

        if (txn.status === 'completed') {
            return jsonRes({ error: 'This order has already been completed.' });
        }

        // ── Load Razorpay credentials ─────────────────────────────────────────────
        let rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID');
        let rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET');

        if (!rzpKeyId || !rzpKeySecret) {
            const { data: cfg } = await supabaseAdmin
                .from('system_settings').select('value').eq('key', 'payment_gateways').single();
            rzpKeyId = rzpKeyId || cfg?.value?.razorpay?.key_id;
            rzpKeySecret = rzpKeySecret || cfg?.value?.razorpay?.key_secret;
        }

        if (!rzpKeyId || !rzpKeySecret) {
            console.error('Razorpay credentials not configured');
            return jsonRes({ error: 'Razorpay not configured. Please contact support.' });
        }

        const auth = btoa(`${rzpKeyId}:${rzpKeySecret}`);

        // ── One-time Plan Order (e.g. Global Plus Season Pass) ───────────────────
        if (isOneTime || txn.plan_id === 'global_plus') {
            const { data: pricingRow } = await supabaseAdmin
                .from('system_settings')
                .select('value')
                .eq('key', 'pricing_plans')
                .maybeSingle();

            const plansArr = (pricingRow?.value as any)?.plans || [];
            const planObj = plansArr.find((p: any) => p.id === txn.plan_id);
            const durVal = Number(txn.duration_value || txn.metadata?.duration_value || 1);
            const durUnit = String(txn.duration_unit || txn.metadata?.duration_unit || 'years');
            const cycleObj = planObj?.cycles?.find(
                (c: any) => Number(c.durationValue) === durVal && String(c.durationUnit) === durUnit
            ) || planObj?.cycles?.[0];

            let authoritativeInr = Number(
                cycleObj?.regionalPrices?.INR ??
                planObj?.regionalPrices?.INR ??
                txn.amount
            );

            if (txn.coupon_id) {
                const { data: coupon } = await supabaseAdmin
                    .from('coupons')
                    .select('*')
                    .eq('id', txn.coupon_id)
                    .eq('is_active', true)
                    .maybeSingle();
                if (coupon) {
                    const discVal = Number(coupon.discount_value || 0);
                    if (coupon.discount_type === 'percent') {
                        authoritativeInr = Math.max(1, Math.round((authoritativeInr * (1 - Math.min(100, discVal) / 100)) * 100) / 100);
                    } else {
                        authoritativeInr = Math.max(1, Math.round((authoritativeInr - discVal) * 100) / 100);
                    }
                }
            }

            const amountPaise = Math.round(authoritativeInr * 100);
            if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
                return jsonRes({ error: 'Invalid INR amount configured for this plan.' });
            }

            const rzpOrderRes = await fetch('https://api.razorpay.com/v1/orders', {
                method: 'POST',
                headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    amount: amountPaise,
                    currency: 'INR',
                    receipt: `plan_${String(transactionId).replace(/-/g, '').slice(0, 32)}`,
                    notes: {
                        transaction_id: transactionId,
                        user_id: user.id,
                        plan_id: txn.plan_id,
                        source: 'italostudy_one_time_plan',
                    },
                }),
            });

            const rzpOrder = await rzpOrderRes.json();
            if (!rzpOrderRes.ok || !rzpOrder?.id) {
                console.error('Razorpay one-time order failed:', JSON.stringify(rzpOrder));
                return jsonRes({ error: rzpOrder?.error?.description || 'Failed to create Razorpay order.' });
            }

            await supabaseAdmin
                .from('transactions')
                .update({
                    amount: authoritativeInr,
                    currency: 'INR',
                    provider_transaction_id: rzpOrder.id,
                    metadata: {
                        ...txn.metadata,
                        is_one_time: true,
                        razorpay_order_id: rzpOrder.id,
                        razorpay_amount_paise: amountPaise,
                        coupon_code: couponCode || null,
                    },
                })
                .eq('id', transactionId);

            return jsonRes({
                is_one_time: true,
                order_id: rzpOrder.id,
                amount: amountPaise,
                currency: 'INR',
                key_id: rzpKeyId,
            });
        }

        // For Razorpay Subscriptions (UPI AutoPay/e-mandates), the mandate must be valid
        // well into the future, otherwise the bank rejects it with "incorrect end date".
        // We set the total cycles to equivalent of 10 years (RBI max limit for mandates).
        let totalCycles = 120; // Default 10 years for monthly
        if (txn.metadata?.duration_unit === 'years') totalCycles = 10;
        else if (txn.metadata?.duration_unit === 'days') totalCycles = 3650;
        else if (txn.metadata?.duration_unit === 'weeks') totalCycles = 520;

        // ── Determine which plan ID to use ────────────────────────────────────────
        // If a discountedAmount is provided, we create a temporary plan at that price.
        // This is how Razorpay subscriptions support coupon/discount codes — the
        // plan itself must carry the discounted price since subscriptions bind to a plan.
        let activePlanId = gatewayPlanId;
        let tempPlanCreated = false;

        const txnAmountPaise = Math.round((txn.amount || 0) * 100);
        const discountedAmountPaise = discountedAmount ? Math.round(discountedAmount * 100) : null;
        const hasDiscount = discountedAmountPaise !== null; // The checkout modal only passes discountedAmount if a discount is applied

        if (hasDiscount && discountedAmountPaise > 0) {
            // Fetch the original plan details to copy its period/interval
            console.log(`🎟️ Coupon detected (${couponCode}). Creating temp Razorpay plan at discounted price: ${discountedAmountPaise} paise (${currency || txn.currency})`);

            const planRes = await fetch(`https://api.razorpay.com/v1/plans/${gatewayPlanId}`, {
                headers: { 'Authorization': `Basic ${auth}` },
            });
            const planData = await planRes.json();

            if (!planData.id) {
                console.error('Could not fetch original Razorpay plan:', JSON.stringify(planData));
                // Fall back to original plan — at least the subscription goes through
                console.warn('Falling back to original plan (discount will not reflect in Razorpay checkout)');
            } else {
                // Create a temporary plan at the discounted price
                const tempPlanRes = await fetch('https://api.razorpay.com/v1/plans', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Basic ${auth}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        period: planData.period,       // monthly / yearly / daily / weekly
                        interval: planData.interval,   // 1 / 3 / etc.
                        item: {
                            name: `${planData.item?.name || 'Subscription'} (Discounted)`,
                            amount: discountedAmountPaise,
                            unit_amount: discountedAmountPaise,
                            currency: currency || txn.currency || planData.item?.currency || 'INR',
                            description: couponCode ? `Coupon: ${couponCode}` : 'Discounted subscription',
                        },
                        notes: {
                            original_plan_id: gatewayPlanId,
                            coupon_code: couponCode || '',
                            transaction_id: transactionId,
                            temp_plan: 'true',
                        },
                    }),
                });

                const tempPlanData = await tempPlanRes.json();
                console.log('Temp plan response:', JSON.stringify(tempPlanData));

                if (tempPlanData.id) {
                    activePlanId = tempPlanData.id;
                    tempPlanCreated = true;
                    console.log(`✅ Temp discounted plan created: ${activePlanId}`);
                } else {
                    const errMsg = tempPlanData.error?.description || 'Could not create discounted plan';
                    console.error('Temp plan creation failed:', errMsg);
                    // Fall back to original plan
                    console.warn('Falling back to original plan price');
                }
            }
        }

        // ── Create Razorpay Subscription ──────────────────────────────────────────
        console.log(`Creating Razorpay subscription: plan=${activePlanId} user=${user.id} txn=${transactionId} cycles=${totalCycles} discounted=${tempPlanCreated}`);

        const rzpRes = await fetch('https://api.razorpay.com/v1/subscriptions', {
            method: 'POST',
            headers: {
                'Authorization': `Basic ${auth}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                plan_id: activePlanId,
                total_count: totalCycles,
                quantity: 1,
                customer_notify: 1,
                notes: {
                    transaction_id: transactionId,
                    user_id: user.id,
                    plan_id: txn.plan_id,
                    original_plan_id: gatewayPlanId,
                    coupon_code: couponCode || '',
                    source: 'italostudy_subscription',
                },
                notify_info: {
                    notify_email: user.email || '',
                },
            }),
        });

        const rzpData = await rzpRes.json();
        console.log('Razorpay subscription response:', JSON.stringify(rzpData));

        if (!rzpData.id) {
            const errMsg = rzpData.error?.description || rzpData.description || 'Razorpay subscription creation failed';
            console.error('Razorpay subscription failed:', errMsg, '| Full:', JSON.stringify(rzpData));
            return jsonRes({ error: errMsg });
        }

        // ── Save Razorpay subscription ID to transaction ───────────────────────────
        await supabaseAdmin
            .from('transactions')
            .update({
                provider_transaction_id: rzpData.id,
                metadata: {
                    ...txn.metadata,
                    razorpay_subscription_id: rzpData.id,
                    razorpay_plan_id: gatewayPlanId,          // original plan
                    razorpay_active_plan_id: activePlanId,    // may be temp plan
                    discount_applied: tempPlanCreated,
                    coupon_code: couponCode || null,
                    subscription_initiated_at: new Date().toISOString(),
                },
            })
            .eq('id', transactionId);

        console.log(`✅ Razorpay subscription created: ${rzpData.id} for txn ${transactionId} (discounted=${tempPlanCreated})`);

        return jsonRes({
            subscription_id: rzpData.id,
            key_id: rzpKeyId,
        });

    } catch (err: any) {
        console.error('create-razorpay-order error:', err.message);
        return jsonRes({ error: err.message || 'Unexpected error. Please try again.' });
    }
});

function jsonRes(body: object) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
