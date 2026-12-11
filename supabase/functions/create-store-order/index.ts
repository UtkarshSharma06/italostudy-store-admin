// @ts-nocheck
// ============================================================================
// create-store-order — Authoritative Server-Side Store Checkout Initialization
// - Calculates prices, GST, discounts, stock & currency totals strictly from DB
// - Prevents price tampering, negative totals, expired/exhausted coupons &
//   self-marked paid orders
// - Creates server-side Razorpay Order (/v1/orders) or Dodo pending txn
// ============================================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function fetchEurToInrRate(): Promise<number> {
    const endpoints = [
        { url: 'https://api.exchangerate-api.com/v4/latest/EUR', getRate: (d: any) => Number(d?.rates?.INR) },
        { url: 'https://api.frankfurter.app/latest?base=EUR&symbols=INR', getRate: (d: any) => Number(d?.rates?.INR) },
    ];
    for (const ep of endpoints) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
            const res = await fetch(ep.url, { signal: controller.signal });
            if (!res.ok) continue;
            const data = await res.json();
            const rate = ep.getRate(data);
            if (Number.isFinite(rate) && rate > 10 && rate < 500) {
                return rate;
            }
        } catch {
            // fallback to next source
        } finally {
            clearTimeout(timer);
        }
    }
    return 106.6;
}

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

    try {
        const supabaseAdmin = createClient(
            Deno.env.get('SUPABASE_URL') || '',
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
        );

        // ── 1. Authenticate caller ────────────────────────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) return jsonRes({ error: 'Unauthorized' });

        const [
            { data: { user }, error: authErr },
            body,
            { data: storeCfgRow },
            { data: gwCfgRow },
        ] = await Promise.all([
            supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', '')),
            req.json(),
            supabaseAdmin.from('system_settings').select('value').eq('key', 'store_config').maybeSingle(),
            supabaseAdmin.from('system_settings').select('value').eq('key', 'payment_gateways').maybeSingle(),
        ]);

        if (authErr || !user) return jsonRes({ error: 'Unauthorized' });

        // ── 2. Optional address update for an existing pending order ─────────────
        if (body?.action === 'update_address') {
            const { store_order_id, shipping_address } = body;
            if (!store_order_id || !shipping_address || typeof shipping_address !== 'object') {
                return jsonRes({ error: 'store_order_id and shipping_address are required' });
            }
            const { error: updErr } = await supabaseAdmin
                .from('store_orders')
                .update({
                    shipping_address,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', store_order_id)
                .eq('user_id', user.id)
                .eq('status', 'pending');

            if (updErr) return jsonRes({ error: updErr.message });
            return jsonRes({ success: true });
        }

        // ── 3. Validate cart payload (ONLY product_id + quantity accepted) ───────
        const rawItems = Array.isArray(body?.items) ? body.items : [];
        if (rawItems.length === 0) {
            return jsonRes({ error: 'Your cart is empty.' });
        }

        const qtyByProduct = new Map<string, number>();
        for (const entry of rawItems) {
            const pid = String(entry?.product_id || entry?.id || '').trim();
            const qty = Number(entry?.quantity);
            if (!pid || !Number.isInteger(qty) || qty < 1 || qty > 50) {
                return jsonRes({ error: 'Invalid cart item or quantity.' });
            }
            qtyByProduct.set(pid, Math.min(50, (qtyByProduct.get(pid) || 0) + qty));
        }

        const productIds = Array.from(qtyByProduct.keys());
        const couponCode = body?.coupon_code ? String(body.coupon_code).toUpperCase().trim() : null;
        const requestedGateway = String(body?.gateway || '').toLowerCase().trim();
        const shippingAddress = (body?.shipping_address && typeof body.shipping_address === 'object')
            ? body.shipping_address
            : {};

        // ── 4. Fetch authoritative products & coupon from DB ──────────────────────
        const [{ data: products, error: prodErr }, couponRes] = await Promise.all([
            supabaseAdmin
                .from('store_products')
                .select('id, title, price, gst_percentage, stock_quantity, type, is_active')
                .in('id', productIds)
                .eq('is_active', true),
            couponCode
                ? supabaseAdmin
                    .from('store_coupons')
                    .select('*')
                    .eq('code', couponCode)
                    .eq('is_active', true)
                    .maybeSingle()
                : Promise.resolve({ data: null, error: null }),
        ]);

        if (prodErr) throw prodErr;
        if (!products || products.length !== productIds.length) {
            return jsonRes({ error: 'One or more products in your cart are no longer available.' });
        }

        const productMap = new Map<string, any>();
        for (const p of products) productMap.set(p.id, p);

        // ── 5. Compute authoritative subtotal, GST, stock, & order items ──────────
        let subtotal = 0;
        let taxAmount = 0;
        let hasPhysical = false;
        const orderItemsPayload: any[] = [];

        for (const [pid, qty] of qtyByProduct.entries()) {
            const product = productMap.get(pid);
            const unitPrice = Number(product.price);
            if (!Number.isFinite(unitPrice) || unitPrice < 0) {
                return jsonRes({ error: `Invalid pricing configuration for ${product.title}.` });
            }

            if (product.stock_quantity !== null && Number(product.stock_quantity) >= 0) {
                if (Number(product.stock_quantity) < qty) {
                    return jsonRes({
                        error: Number(product.stock_quantity) === 0
                            ? `${product.title} is out of stock.`
                            : `Only ${product.stock_quantity} left in stock for ${product.title}.`,
                    });
                }
            }

            if (product.type === 'physical') {
                hasPhysical = true;
            }

            const gstPct = product.gst_percentage !== null && product.gst_percentage !== undefined
                ? Number(product.gst_percentage)
                : 18;
            const rate = Math.max(0, gstPct) / 100;
            const lineSubtotal = unitPrice * qty;
            const unitTax = unitPrice * rate;
            const lineTax = lineSubtotal * rate;

            subtotal += lineSubtotal;
            taxAmount += lineTax;

            orderItemsPayload.push({
                product_id: pid,
                quantity: qty,
                unit_price: round2(unitPrice),
                unit_tax_amount: round2(unitTax),
                total_tax_amount: round2(lineTax),
            });
        }

        subtotal = round2(subtotal);
        taxAmount = round2(taxAmount);

        if (hasPhysical) {
            const requiredFields = ['name', 'phone', 'country', 'address', 'city', 'pincode'];
            for (const f of requiredFields) {
                if (!String(shippingAddress?.[f] || '').trim()) {
                    return jsonRes({ error: 'Complete shipping address is required for physical items.' });
                }
            }
        }

        // ── 6. Validate coupon strictly on server ─────────────────────────────────
        let appliedCoupon: any = null;
        let discountAmount = 0;

        if (couponCode) {
            const coupon = couponRes?.data;
            if (!coupon) {
                return jsonRes({ error: 'Invalid or inactive coupon code.' });
            }
            if (coupon.valid_until && new Date(coupon.valid_until).getTime() <= Date.now()) {
                return jsonRes({ error: 'This coupon code has expired.' });
            }
            if (coupon.max_uses !== null && coupon.max_uses !== undefined && Number(coupon.used_count || 0) >= Number(coupon.max_uses)) {
                return jsonRes({ error: 'This coupon has reached its maximum usage limit.' });
            }
            if (coupon.min_order_amount && subtotal < Number(coupon.min_order_amount)) {
                return jsonRes({ error: `Minimum order of €${Number(coupon.min_order_amount).toFixed(2)} required for this coupon.` });
            }

            appliedCoupon = coupon;
            const rawVal = Math.max(0, Number(coupon.discount_value || 0));
            if (coupon.discount_type === 'percent') {
                discountAmount = round2(subtotal * (Math.min(100, rawVal) / 100));
            } else {
                discountAmount = round2(Math.min(subtotal, rawVal));
            }
        }

        const totalAmount = Math.max(0, round2(subtotal + taxAmount - discountAmount));

        // ── 7. Enforce store mode & gateway configuration ─────────────────────────
        const storeConfig = (storeCfgRow?.value as any) || {};
        const gwConfig = (gwCfgRow?.value as any) || {};
        const storeMode: 'beta' | 'live' = storeConfig?.mode === 'live' ? 'live' : 'beta';

        // Beta or zero-total order
        if (storeMode === 'beta' || totalAmount === 0) {
            const gatewayTag = storeMode === 'beta' ? 'beta' : 'coupon';
            const paymentMethodLabel = storeMode === 'beta' ? 'BETA' : 'FREE_COUPON';

            const { data: orderRow, error: orderErr } = await supabaseAdmin
                .from('store_orders')
                .insert({
                    user_id: user.id,
                    subtotal,
                    tax_amount: taxAmount,
                    discount_amount: discountAmount,
                    total_amount: totalAmount,
                    regional_amount: totalAmount,
                    regional_currency: 'EUR',
                    coupon_id: appliedCoupon?.id || null,
                    currency: 'EUR',
                    status: 'pending',
                    payment_method: paymentMethodLabel,
                    payment_gateway: gatewayTag,
                    shipping_address: shippingAddress,
                })
                .select('id')
                .single();

            if (orderErr || !orderRow) throw orderErr || new Error('Failed to create order.');

            const itemsToInsert = orderItemsPayload.map((it) => ({ ...it, order_id: orderRow.id }));
            const { error: itemsErr } = await supabaseAdmin.from('store_order_items').insert(itemsToInsert);
            if (itemsErr) throw itemsErr;

            const { data: completeRes, error: completeErr } = await supabaseAdmin.rpc('complete_store_order', {
                p_store_order_id: orderRow.id,
                p_payment_intent_id: gatewayTag,
                p_gateway: gatewayTag,
            });
            if (completeErr || completeRes?.error) {
                throw new Error(completeErr?.message || completeRes?.error || 'Order fulfillment failed.');
            }

            return jsonRes({
                success: true,
                store_order_id: orderRow.id,
                mode: storeMode,
                status: 'paid',
                gateway: gatewayTag,
                subtotal,
                tax_amount: taxAmount,
                discount_amount: discountAmount,
                total_amount: totalAmount,
                regional_amount: totalAmount,
                regional_currency: 'EUR',
            });
        }

        // Live payment mode — gateway must be razorpay or dodo AND enabled
        if (!['razorpay', 'dodo'].includes(requestedGateway)) {
            return jsonRes({ error: 'Unsupported payment gateway selected.' });
        }

        const storeGateways = storeConfig?.gateways || {};
        if (!gwConfig?.[requestedGateway]?.enabled || !storeGateways?.[requestedGateway]) {
            return jsonRes({ error: `${requestedGateway} is currently unavailable.` });
        }

        if (requestedGateway === 'razorpay') {
            const rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID') || gwConfig?.razorpay?.key_id;
            const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET') || gwConfig?.razorpay?.key_secret;
            if (!rzpKeyId || !rzpKeySecret) {
                return jsonRes({ error: 'Razorpay is not configured on the server.' });
            }

            const inrRate = await fetchEurToInrRate();
            const regionalAmount = Math.max(1, round2(totalAmount * inrRate));
            const amountPaise = Math.round(regionalAmount * 100);

            const { data: orderRow, error: orderErr } = await supabaseAdmin
                .from('store_orders')
                .insert({
                    user_id: user.id,
                    subtotal,
                    tax_amount: taxAmount,
                    discount_amount: discountAmount,
                    total_amount: totalAmount,
                    regional_amount: regionalAmount,
                    regional_currency: 'INR',
                    coupon_id: appliedCoupon?.id || null,
                    currency: 'EUR',
                    status: 'pending',
                    payment_method: 'RAZORPAY',
                    payment_gateway: 'razorpay',
                    shipping_address: shippingAddress,
                })
                .select('id')
                .single();

            if (orderErr || !orderRow) throw orderErr || new Error('Failed to create order.');

            const itemsToInsert = orderItemsPayload.map((it) => ({ ...it, order_id: orderRow.id }));
            const { error: itemsErr } = await supabaseAdmin.from('store_order_items').insert(itemsToInsert);
            if (itemsErr) throw itemsErr;

            // Create authoritative Razorpay Order server-side
            const auth = btoa(`${rzpKeyId}:${rzpKeySecret}`);
            const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
                method: 'POST',
                headers: {
                    'Authorization': `Basic ${auth}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    amount: amountPaise,
                    currency: 'INR',
                    receipt: `store_${orderRow.id.replace(/-/g, '').slice(0, 32)}`,
                    notes: {
                        store_order_id: orderRow.id,
                        user_id: user.id,
                        source: 'italostudy_store',
                        eur_total: totalAmount.toFixed(2),
                    },
                }),
            });

            const rzpOrder = await rzpRes.json();
            if (!rzpRes.ok || !rzpOrder?.id) {
                console.error('Razorpay /v1/orders failed:', JSON.stringify(rzpOrder));
                return jsonRes({ error: rzpOrder?.error?.description || 'Failed to create Razorpay order.' });
            }

            await supabaseAdmin
                .from('store_orders')
                .update({
                    razorpay_order_id: rzpOrder.id,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', orderRow.id);

            return jsonRes({
                success: true,
                store_order_id: orderRow.id,
                mode: 'live',
                status: 'pending',
                gateway: 'razorpay',
                key_id: rzpKeyId,
                razorpay_order_id: rzpOrder.id,
                amount_paise: amountPaise,
                regional_amount: regionalAmount,
                regional_currency: 'INR',
                subtotal,
                tax_amount: taxAmount,
                discount_amount: discountAmount,
                total_amount: totalAmount,
            });
        }

        // Gateway === 'dodo'
        const { data: orderRow, error: orderErr } = await supabaseAdmin
            .from('store_orders')
            .insert({
                user_id: user.id,
                subtotal,
                tax_amount: taxAmount,
                discount_amount: discountAmount,
                total_amount: totalAmount,
                regional_amount: totalAmount,
                regional_currency: 'EUR',
                coupon_id: appliedCoupon?.id || null,
                currency: 'EUR',
                status: 'pending',
                payment_method: 'DODO',
                payment_gateway: 'dodo',
                shipping_address: shippingAddress,
            })
            .select('id')
            .single();

        if (orderErr || !orderRow) throw orderErr || new Error('Failed to create order.');

        const itemsToInsert = orderItemsPayload.map((it) => ({ ...it, order_id: orderRow.id }));
        const { error: itemsErr } = await supabaseAdmin.from('store_order_items').insert(itemsToInsert);
        if (itemsErr) throw itemsErr;

        // Create matching pending transactions row with server-computed EUR total
        const { data: txnRow, error: txnErr } = await supabaseAdmin
            .from('transactions')
            .insert({
                user_id: user.id,
                amount: totalAmount,
                currency: 'EUR',
                status: 'pending',
                payment_method: 'dodo',
                plan_id: 'STORE_ORDER',
                duration_value: 1,
                duration_unit: 'months',
                metadata: {
                    store_order_id: orderRow.id,
                    storeOrderId: orderRow.id,
                    source: 'italostudy_store',
                },
            })
            .select('id')
            .single();

        if (txnErr || !txnRow) throw txnErr || new Error('Failed to create payment transaction.');

        return jsonRes({
            success: true,
            store_order_id: orderRow.id,
            transaction_id: txnRow.id,
            mode: 'live',
            status: 'pending',
            gateway: 'dodo',
            subtotal,
            tax_amount: taxAmount,
            discount_amount: discountAmount,
            total_amount: totalAmount,
            regional_amount: totalAmount,
            regional_currency: 'EUR',
        });
    } catch (err: any) {
        console.error('create-store-order error:', err?.message || err);
        return jsonRes({ error: err?.message || 'Unexpected checkout error.' });
    }
});

function jsonRes(body: object, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
