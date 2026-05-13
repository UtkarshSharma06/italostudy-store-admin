import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import Razorpay from "npm:razorpay@2.9.2"

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders })
    }

    try {
        const key_id = Deno.env.get('RAZORPAY_KEY_ID')
        const key_secret = Deno.env.get('RAZORPAY_KEY_SECRET')

        if (!key_id || !key_secret) {
            console.error("Razorpay secrets missing:", { key_id: !!key_id, key_secret: !!key_secret });
            return new Response(JSON.stringify({
                error: 'Razorpay is not configured yet. Please set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Supabase Edge Function Secrets, then redeploy this function.'
            }), {
                status: 503,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            })
        }

        const { transactionId, gatewayPlanId } = await req.json()

        if (!gatewayPlanId) {
            return new Response(JSON.stringify({
                error: 'Razorpay Plan ID is not configured for this billing cycle. Please add a razorpayId to your plan cycles in the Admin pricing config.'
            }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            })
        }

        const instance = new Razorpay({ key_id, key_secret })

        const options = {
            plan_id: gatewayPlanId,
            customer_notify: 1,
            total_count: 120,
            notes: { transaction_id: transactionId }
        };

        console.log("Creating Razorpay Subscription for Plan:", gatewayPlanId);
        const subscription = await instance.subscriptions.create(options);

        return new Response(JSON.stringify({
            subscription_id: subscription.id,
            short_url: subscription.short_url,
        }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 200,
        })
    } catch (error: any) {
        console.error("Razorpay subscription error:", error?.description || error?.message || error);
        return new Response(JSON.stringify({
            error: error?.description || error?.message || 'Failed to create Razorpay subscription'
        }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
    }
})

