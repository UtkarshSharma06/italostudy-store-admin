// @ts-nocheck
// ============================================================
// create-dodo-order — SUBSCRIPTION PAYMENTS (Dodo)
// Called by CheckoutModal.handleDodoPayment()
// Input:  { transactionId, gatewayPlanId, amount, currency, couponCode? }
// Output: { checkout_url }
//
// Uses the transaction record already created by the RPC,
// calls the Dodo subscriptions API with discount_codes support,
// and returns a checkout URL.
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

        // ── Auth + Body + Gateway Config in parallel ──────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) return jsonRes({ error: 'Unauthorized' });

        const [
            { data: { user }, error: authErr },
            body,
            { data: cfg },
        ] = await Promise.all([
            supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', '')),
            req.json(),
            supabaseAdmin.from('system_settings').select('value').eq('key', 'payment_gateways').single(),
        ]);

        if (authErr || !user) return jsonRes({ error: 'Unauthorized' });

        const {
            transactionId,
            gatewayPlanId,
            amount,
            currency,
            couponCode,
            storeOrderId,
            billingCountry,
            originUrl,
            isOneTime,
        } = body;

        if (!transactionId) return jsonRes({ error: 'transactionId is required' });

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

        const isStoreOrder = Boolean(storeOrderId) || txn.plan_id === 'STORE_ORDER';
        if (!isStoreOrder && !gatewayPlanId) {
            return jsonRes({ error: 'gatewayPlanId (Dodo product/plan ID) is required' });
        }

        // ── Load Dodo API key & config ────────────────────────────────────────────
        let apiKey = Deno.env.get('DODO_API_KEY');
        let environment = Deno.env.get('DODO_ENVIRONMENT') || '';
        let configuredStoreProductId = Deno.env.get('DODO_STORE_PRODUCT_ID') || '';

        const dodoCfg = cfg?.value?.dodo;

        if (!apiKey) apiKey = dodoCfg?.api_key;
        if (!environment) environment = dodoCfg?.environment || 'test_mode';
        if (!configuredStoreProductId) {
            configuredStoreProductId = dodoCfg?.store_product_id || '';
        }

        const resolvedProductId = isStoreOrder
            ? (gatewayPlanId || configuredStoreProductId || 'pdt_0Nts4YSKSnHeFawTB2QfY')
            : gatewayPlanId;

        if (!apiKey) {
            console.error('DODO_API_KEY not configured');
            return jsonRes({ error: 'Payment gateway not configured. Please contact support.' });
        }

        const isLive = ['live_mode', 'live', 'production'].includes(environment);
        const apiBase = isLive ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';

        // ── Build return URL ──────────────────────────────────────────────────────
        const appUrl = Deno.env.get('APP_URL') || 'https://app.italostudy.com';
        const storeBaseUrl = originUrl && /^https?:\/\//i.test(String(originUrl))
            ? String(originUrl).replace(/\/$/, '')
            : 'https://store.italostudy.com';
        const returnUrl = isStoreOrder
            ? `${storeBaseUrl}/payment/callback?order_id=${transactionId}`
            : `${appUrl}/payment/callback?order_id=${transactionId}`;

        // ── Resolve coupon codes array (subscriptions only; store orders bake coupon into DB total_amount) ──
        const discountCodes: string[] = !isStoreOrder && couponCode ? [couponCode] : [];
        const hasDiscount = discountCodes.length > 0;
        if (hasDiscount) {
            console.log(`🎟️ Applying coupon to Dodo checkout: [${discountCodes.join(', ')}]`);
        }

        console.log(`Creating Dodo ${isStoreOrder ? 'store payment' : 'subscription'}: product=${resolvedProductId} user=${user.id} txn=${transactionId}`);

        let checkoutUrl: string | null = null;
        let err1 = '';
        let err2 = '';
        let err3 = '';

        let dodoCountry = 'IT';
        const txnCurrency = currency || txn?.currency || 'EUR';
        if (billingCountry && /^[A-Z]{2}$/i.test(String(billingCountry))) {
            dodoCountry = String(billingCountry).toUpperCase();
        } else {
            if (txnCurrency === 'PKR') dodoCountry = 'PK';
            if (txnCurrency === 'INR') dodoCountry = 'IN';
            if (txnCurrency === 'BDT') dodoCountry = 'BD';
        }

        let subData: any = {};
        let payData: any = {};
        const isOneTimePlan = Boolean(isOneTime) || txn.plan_id === 'global_plus';
        let dodoEndpointUsed = (isStoreOrder || isOneTimePlan) ? 'checkouts' : 'subscriptions';

        if (isStoreOrder) {
            // Dynamic one-time store cart checkout via variable-amount Dodo product
            // Security: NEVER trust client-supplied body.amount; always read authoritative total from store_orders.
            const resolvedStoreOrderId = storeOrderId || txn.metadata?.store_order_id || txn.metadata?.storeOrderId;
            if (!resolvedStoreOrderId) {
                return jsonRes({ error: 'storeOrderId is required for store checkout.' });
            }

            const { data: storeOrder, error: storeOrderErr } = await supabaseAdmin
                .from('store_orders')
                .select('id, user_id, total_amount, status')
                .eq('id', resolvedStoreOrderId)
                .eq('user_id', user.id)
                .single();

            if (storeOrderErr || !storeOrder) {
                return jsonRes({ error: 'Store order not found or unauthorized.' });
            }
            if (storeOrder.status !== 'pending') {
                return jsonRes({ error: 'This store order has already been processed.' });
            }

            const authoritativeAmount = Number(storeOrder.total_amount);
            const amountInCents = Math.round(authoritativeAmount * 100);
            if (!Number.isFinite(authoritativeAmount) || !amountInCents || amountInCents <= 0) {
                return jsonRes({ error: 'Invalid store order amount.' });
            }

            // Keep transactions row synchronized with authoritative store order total
            if (Number(txn.amount) !== authoritativeAmount || txn.currency !== 'EUR') {
                await supabaseAdmin
                    .from('transactions')
                    .update({ amount: authoritativeAmount, currency: 'EUR' })
                    .eq('id', transactionId);
            }

            const customerObj = {
                email: user.email || '',
                name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer',
            };
            const storeMetadata = {
                transaction_id: transactionId,
                store_order_id: resolvedStoreOrderId,
                user_id: user.id,
                source: 'italostudy_store',
            };

            const whitePalette = {
                bg_primary: '#ffffff',
                bg_secondary: '#f8fafc',
                text_primary: '#0f172a',
                text_secondary: '#64748b',
                text_placeholder: '#94a3b8',
                border_primary: '#e2e8f0',
                border_secondary: '#cbd5e1',
                input_focus_border: '#7c3aed',
                button_primary: '#6d28d9',
                button_primary_hover: '#5b21b6',
                button_text_primary: '#ffffff',
                button_secondary: '#ffffff',
                button_secondary_hover: '#f8fafc',
                button_text_secondary: '#0f172a',
            };

            // Attempt 1: Checkout Sessions API (/checkouts) with Stripe-clean light white theme
            try {
                const sessionPayload: Record<string, any> = {
                    billing_address: { country: dodoCountry },
                    minimal_address: true,
                    product_cart: [{
                        product_id: resolvedProductId,
                        quantity: 1,
                        amount: amountInCents,
                    }],
                    return_url: returnUrl,
                    customer: customerObj,
                    customization: {
                        theme: 'light',
                        payment_method_layout: 'tabs',
                        show_inline_discount_input: false,
                        theme_config: {
                            radius: '12px',
                            font_size: 'md',
                            font_primary_url: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap',
                            light: whitePalette,
                            dark: whitePalette,
                        },
                    },
                    feature_flags: {
                        single_page: true,
                        allow_discount_code: false,
                    },
                    metadata: storeMetadata,
                };
                if (hasDiscount) sessionPayload.discount_codes = discountCodes;

                const sessRes = await fetch(`${apiBase}/checkouts`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(sessionPayload),
                });
                const sessText = await sessRes.text();
                try { payData = JSON.parse(sessText); } catch {}
                checkoutUrl = payData?.checkout_url || payData?.payment_link || payData?.url || null;
                if (!checkoutUrl) {
                    err1 = `${sessRes.status}: ${sessText}`;
                    console.warn('Dodo /checkouts failed, retrying minimal /checkouts:', err1);
                }
            } catch (e: any) {
                err1 = e.message;
                console.warn('Dodo /checkouts exception:', err1);
            }

            // Attempt 1b: Minimal /checkouts with light theme + allowed methods
            if (!checkoutUrl) {
                try {
                    const minimalSessionPayload: Record<string, any> = {
                        billing_address: { country: dodoCountry },
                        minimal_address: true,
                        product_cart: [{
                            product_id: resolvedProductId,
                            quantity: 1,
                            amount: amountInCents,
                        }],
                        return_url: returnUrl,
                        customer: customerObj,
                        customization: {
                            theme: 'light',
                            theme_config: {
                                radius: '12px',
                                light: whitePalette,
                                dark: whitePalette,
                            },
                        },
                        metadata: storeMetadata,
                    };
                    if (hasDiscount) minimalSessionPayload.discount_codes = discountCodes;

                    const sess2Res = await fetch(`${apiBase}/checkouts`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(minimalSessionPayload),
                    });
                    const sess2Text = await sess2Res.text();
                    try { payData = JSON.parse(sess2Text); } catch {}
                    checkoutUrl = payData?.checkout_url || payData?.payment_link || payData?.url || null;
                    if (!checkoutUrl) {
                        err1 = `${err1} | min: ${sess2Res.status}: ${sess2Text}`;
                    }
                } catch (e: any) {
                    err1 = `${err1} | min: ${e.message}`;
                }
            }

            if (!checkoutUrl) dodoEndpointUsed = 'payments';

            const storePayload: Record<string, any> = {
                payment_link: true,
                billing: { country: dodoCountry },
                product_cart: [{
                    product_id: resolvedProductId,
                    quantity: 1,
                    amount: amountInCents,
                }],
                return_url: returnUrl,
                customer: customerObj,
                description: `ItaloStudy Store Order ${storeOrderId || transactionId}`,
                metadata: storeMetadata,
            };
            if (hasDiscount) storePayload.discount_codes = discountCodes;

            if (!checkoutUrl) {
                try {
                    const payRes = await fetch(`${apiBase}/payments`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(storePayload),
                    });
                    const payText = await payRes.text();
                    try { payData = JSON.parse(payText); } catch {}
                    checkoutUrl = payData?.payment_link || payData?.checkout_url || payData?.url || null;
                    if (!checkoutUrl) err2 = payText;
                } catch (e: any) {
                    err2 = e.message;
                }
            }

            if (!checkoutUrl) {
                try {
                    const linkRes = await fetch(`${apiBase}/payment-links`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(storePayload),
                    });
                    const linkText = await linkRes.text();
                    try { payData = JSON.parse(linkText); } catch {}
                    checkoutUrl = payData?.payment_link || payData?.checkout_url || payData?.url || null;
                    if (!checkoutUrl) err3 = linkText;
                } catch (e: any) {
                    err3 = e.message;
                }
            }
        } else if (isOneTimePlan) {
            // ── One-time Plan Pass (e.g. Global Plus): Checkout Session / Payment Link ─
            try {
                const oneTimeSessPayload: Record<string, any> = {
                    billing_address: { country: dodoCountry },
                    minimal_address: true,
                    product_cart: [{
                        product_id: resolvedProductId,
                        quantity: 1,
                    }],
                    return_url: returnUrl,
                    customer: {
                        email: user.email || '',
                        name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer',
                    },
                    metadata: {
                        transaction_id: transactionId,
                        user_id: user.id,
                        plan_id: txn.plan_id,
                        source: 'italostudy_one_time_plan',
                    },
                };
                if (hasDiscount) oneTimeSessPayload.discount_codes = discountCodes;

                const sessRes = await fetch(`${apiBase}/checkouts`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(oneTimeSessPayload),
                });
                const sessText = await sessRes.text();
                try { payData = JSON.parse(sessText); } catch {}
                checkoutUrl = payData?.checkout_url || payData?.payment_link || payData?.url || null;
                if (!checkoutUrl) err1 = sessText;
            } catch (e: any) {
                err1 = e.message;
            }

            if (!checkoutUrl) {
                dodoEndpointUsed = 'payment-links';
                try {
                    const linkPayload: Record<string, any> = {
                        payment_link: true,
                        billing: { country: dodoCountry },
                        product_cart: [{ product_id: resolvedProductId, quantity: 1 }],
                        return_url: returnUrl,
                        customer: { email: user.email || '', name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer' },
                        metadata: {
                            transaction_id: transactionId,
                            user_id: user.id,
                            plan_id: txn.plan_id,
                            source: 'italostudy_one_time_plan',
                        },
                    };
                    if (hasDiscount) linkPayload.discount_codes = discountCodes;
                    const linkRes = await fetch(`${apiBase}/payment-links`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(linkPayload),
                    });
                    const linkText = await linkRes.text();
                    try { payData = JSON.parse(linkText); } catch {}
                    checkoutUrl = payData?.payment_link || payData?.checkout_url || payData?.url || null;
                    if (!checkoutUrl) err2 = linkText;
                } catch (e: any) {
                    err2 = e.message;
                }
            }
        } else {
            // ── Attempt 1: Subscription checkout ─────────────────────────────────────
            try {
                const subBody: Record<string, any> = {
                    payment_link: true,
                    billing: {
                        country: dodoCountry
                    },
                    customer: {
                        email: user.email || '',
                        name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer',
                    },
                    product_id: resolvedProductId,
                    quantity: 1,
                    return_url: returnUrl,
                    metadata: {
                        transaction_id: transactionId,
                        user_id: user.id,
                        source: 'italostudy_subscription',
                    },
                };

                if (hasDiscount) {
                    subBody.discount_codes = discountCodes;
                }

                const subRes = await fetch(`${apiBase}/subscriptions`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(subBody),
                });

                const subDataText = await subRes.text();
                try { subData = JSON.parse(subDataText); } catch(e) {}
                
                checkoutUrl = subData?.payment_link || subData?.checkout_url || subData?.url || null;

                if (!checkoutUrl) {
                    err1 = subDataText;
                }
            } catch (e: any) {
                err1 = e.message;
            }

            // ── Attempt 2: One-time payment link via /payment-links ────────────────
            if (!checkoutUrl) {
                try {
                    const fallbackBody: Record<string, any> = {
                        payment_link: true,
                        billing: {
                            country: dodoCountry
                        },
                        product_cart: [{
                            product_id: resolvedProductId,
                            quantity: 1,
                        }],
                        return_url: returnUrl,
                        customer: { email: user.email || '', name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer' },
                        metadata: {
                            transaction_id: transactionId,
                            user_id: user.id,
                            source: 'italostudy_subscription_fallback',
                        },
                    };

                    if (hasDiscount) fallbackBody.discount_codes = discountCodes;

                    const payRes = await fetch(`${apiBase}/payment-links`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(fallbackBody),
                    });

                    const payDataText = await payRes.text();
                    try { payData = JSON.parse(payDataText); } catch(e) {}
                    checkoutUrl = payData?.payment_link || payData?.url || payData?.checkout_url || null;
                    
                    if (!checkoutUrl) {
                        err2 = payDataText;
                    }
                } catch (e: any) {
                    err2 = e.message;
                }
            }

            // ── Attempt 3: One-time payment via /payments ───────────────────────────
            if (!checkoutUrl) {
                try {
                    const fallbackBody: Record<string, any> = {
                        payment_link: true,
                        billing: {
                            country: dodoCountry
                        },
                        product_cart: [{
                            product_id: resolvedProductId,
                            quantity: 1,
                        }],
                        return_url: returnUrl,
                        customer: { email: user.email || '', name: user.user_metadata?.full_name || user.user_metadata?.name || 'Customer' },
                        description: `ItaloStudy ${txn.plan_id?.toUpperCase()} Subscription`,
                        metadata: {
                            transaction_id: transactionId,
                            user_id: user.id,
                            source: 'italostudy_subscription_fallback',
                        },
                    };

                    if (hasDiscount) fallbackBody.discount_codes = discountCodes;

                    const payRes = await fetch(`${apiBase}/payments`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(fallbackBody),
                    });

                    const payDataText = await payRes.text();
                    try { payData = JSON.parse(payDataText); } catch(e) {}
                    checkoutUrl = payData?.payment_link || payData?.url || payData?.checkout_url || null;
                    
                    if (!checkoutUrl) {
                        err3 = payDataText;
                    }
                } catch (e: any) {
                    err3 = e.message;
                }
            }
        }

        if (!checkoutUrl) {
            const errorDump = `Dodo API failed: ${err1 || ''} | ${err2 || ''} | ${err3 || ''}`;
            console.error(errorDump);
            await supabaseAdmin
                .from('transactions')
                .update({ status: 'failed', metadata: { ...txn.metadata, gateway_error: errorDump } })
                .eq('id', transactionId);
            return jsonRes({ error: errorDump });
        }

        // ── Save gateway reference ────────────────────────────────────────────────
        const dodoSubscriptionId = subData?.subscription_id || subData?.id || null;
        const dodoPaymentId = dodoEndpointUsed === 'payments' ? (payData?.payment_id || payData?.id || null) : (payData?.payment_id || null);
        const dodoSessionId = payData?.session_id || (dodoEndpointUsed === 'checkouts' ? payData?.id : null) || null;
        const finalProviderId = dodoSubscriptionId || dodoPaymentId || dodoSessionId;
        const linkedStoreOrderId = storeOrderId || txn.metadata?.store_order_id || txn.metadata?.storeOrderId || null;

        await supabaseAdmin
            .from('transactions')
            .update({
                provider_transaction_id: finalProviderId,
                metadata: {
                    ...txn.metadata,
                    ...(linkedStoreOrderId ? { store_order_id: linkedStoreOrderId, storeOrderId: linkedStoreOrderId } : {}),
                    dodo_product_id: resolvedProductId,
                    dodo_subscription_id: dodoSubscriptionId,
                    dodo_payment_id: dodoPaymentId,
                    dodo_session_id: dodoSessionId,
                    dodo_endpoint: dodoEndpointUsed,
                    coupon_code: couponCode || null,
                    discount_applied: hasDiscount,
                    checkout_initiated_at: new Date().toISOString(),
                },
            })
            .eq('id', transactionId);

        if (isStoreOrder && linkedStoreOrderId && dodoSessionId) {
            await supabaseAdmin
                .from('store_orders')
                .update({
                    dodo_session_id: dodoSessionId,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', linkedStoreOrderId)
                .eq('user_id', user.id);
        }

        console.log(`✅ Dodo checkout URL created: user=${user.id} txn=${transactionId} discount=${hasDiscount}`);

        return jsonRes({
            checkout_url: checkoutUrl,
            mode: environment,
            dodo_endpoint: isStoreOrder ? dodoEndpointUsed : 'subscriptions',
            ...(isStoreOrder && err1 ? { checkouts_err: err1 } : {}),
        });

    } catch (err: any) {
        console.error('create-dodo-order error:', err.message);
        return jsonRes({ error: err.message || 'Unexpected error. Please try again.' });
    }
});

function jsonRes(body: object) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
