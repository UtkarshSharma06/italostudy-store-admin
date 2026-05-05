// @ts-nocheck
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const supabaseServiceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRole);

        // ─── Auth — verify the caller is a real logged-in user ───────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) {
            return new Response(JSON.stringify({ error: 'Missing Authorization' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }
        const { data: { user }, error: authErr } = await supabaseAdmin.auth.getUser(
            authHeader.replace('Bearer ', '')
        );
        if (authErr || !user) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Parse body ───────────────────────────────────────────────────────────
        const body = await req.json();
        const { store_order_id, payment_id, gateway } = body;

        if (!store_order_id) {
            return new Response(JSON.stringify({ error: 'store_order_id is required' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        console.log(`finalize-store-order: user=${user.id} order=${store_order_id} gateway=${gateway} payment_id=${payment_id}`);

        // ─── Verify order belongs to this user ────────────────────────────────────
        const { data: order, error: orderErr } = await supabaseAdmin
            .from('store_orders')
            .select('id, user_id, status')
            .eq('id', store_order_id)
            .single();

        if (orderErr || !order) {
            console.error('Order not found:', store_order_id);
            return new Response(JSON.stringify({ error: 'Order not found' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        if (order.user_id !== user.id) {
            console.error(`User ${user.id} tried to finalize order owned by ${order.user_id}`);
            return new Response(JSON.stringify({ error: 'Forbidden' }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Already paid — idempotent ────────────────────────────────────────────
        if (order.status === 'paid') {
            console.log('Order already paid:', store_order_id);
            return new Response(JSON.stringify({ success: true, already_paid: true }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Update store_order to paid using service role (bypasses RLS) ─────────
        const { error: updateErr } = await supabaseAdmin
            .from('store_orders')
            .update({
                status: 'paid',
                payment_intent_id: payment_id || gateway || 'direct',
                updated_at: new Date().toISOString(),
            })
            .eq('id', store_order_id);

        if (updateErr) {
            console.error('Failed to update store_order:', updateErr.message);
            return new Response(JSON.stringify({ error: 'Failed to finalize order: ' + updateErr.message }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        console.log(`✅ store_order ${store_order_id} marked paid via ${gateway}`);

        // ─── Decrement Stock ──────────────────────────────────────────────────────
        // 1. Fetch order items
        const { data: items } = await supabaseAdmin
            .from('store_order_items')
            .select('product_id, quantity')
            .eq('order_id', store_order_id);

        if (items && items.length > 0) {
            for (const item of items) {
                const { data: product } = await supabaseAdmin
                    .from('store_products')
                    .select('stock_quantity')
                    .eq('id', item.product_id)
                    .single();
                
                if (product && product.stock_quantity !== null) {
                    const newStock = Math.max(0, product.stock_quantity - item.quantity);
                    await supabaseAdmin
                        .from('store_products')
                        .update({ stock_quantity: newStock })
                        .eq('id', item.product_id);
                }
            }
        }

        return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

    } catch (err: any) {
        console.error('finalize-store-order error:', err.message);
        return new Response(JSON.stringify({ error: err.message || 'Unexpected error' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});
