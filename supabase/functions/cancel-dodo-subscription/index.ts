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
        console.log("=== CANCEL DODO SUBSCRIPTION START ===");

        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const supabaseServiceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRole);

        // ─── Auth ───────────────────────────────────────────────────────────────
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) {
            return new Response(JSON.stringify({ error: 'Missing Authorization header' }), {
                status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(
            authHeader.replace('Bearer ', '')
        );

        if (authError || !user) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        console.log("Authenticated user:", user.email);

        // ─── Fetch user profile to get provider_subscription_id ────────────────
        const { data: profile, error: profileFetchErr } = await supabaseAdmin
            .from('profiles')
            .select('selected_plan, subscription_tier, provider_subscription_id, payment_provider, subscription_expiry_date')
            .eq('id', user.id)
            .single();

        if (profileFetchErr || !profile) {
            return new Response(JSON.stringify({ error: 'Profile not found' }), {
                status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // Guard: if already explorer, nothing to cancel
        if (profile.selected_plan === 'explorer' || profile.subscription_tier === 'initiate') {
            return new Response(JSON.stringify({
                success: true,
                message: 'Already on Explorer plan — no active subscription to cancel.'
            }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        const subscriptionId = profile.provider_subscription_id;
        console.log("Provider subscription ID:", subscriptionId);
        console.log("Payment provider:", profile.payment_provider);

        // ─── Call Dodo Cancellation API ─────────────────────────────────────────
        let dodoCancelled = false;
        let dodoError = null;

        if (subscriptionId && profile.payment_provider === 'dodo') {
            let apiKey = Deno.env.get('DODO_API_KEY');
            if (!apiKey) {
                const { data: cfg } = await supabaseAdmin
                    .from('system_settings').select('value').eq('key', 'payment_gateways').single();
                apiKey = cfg?.value?.dodo?.api_key;
            }

            const environment = Deno.env.get('DODO_ENVIRONMENT') || 'test_mode';
            const isLive = environment === 'live_mode' || environment === 'live' || environment === 'production';
            const apiBase = isLive ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';

            if (apiKey) {
                console.log(`Calling Dodo cancel: ${apiBase}/subscriptions/${subscriptionId}`);

                // Dodo cancellation: PATCH /subscriptions/{id} with status = 'cancelled'
                // OR DELETE /subscriptions/{id} — try both approaches
                const cancelResponse = await fetch(`${apiBase}/subscriptions/${subscriptionId}`, {
                    method: 'PATCH',
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ status: 'cancelled' }),
                });

                const cancelData = await cancelResponse.json().catch(() => ({}));
                console.log(`Dodo cancel status: ${cancelResponse.status}`, JSON.stringify(cancelData));

                if (cancelResponse.ok) {
                    dodoCancelled = true;
                    console.log("✅ Dodo subscription cancelled successfully");
                } else {
                    dodoError = cancelData?.message || cancelData?.detail || `HTTP ${cancelResponse.status}`;
                    console.warn("⚠️ Dodo API cancel failed:", dodoError);

                    // Try DELETE method as fallback (some versions use this)
                    const deleteResponse = await fetch(`${apiBase}/subscriptions/${subscriptionId}`, {
                        method: 'DELETE',
                        headers: { 'Authorization': `Bearer ${apiKey}` },
                    });

                    if (deleteResponse.ok || deleteResponse.status === 204) {
                        dodoCancelled = true;
                        dodoError = null;
                        console.log("✅ Dodo subscription deleted successfully (DELETE method)");
                    } else {
                        const deleteData = await deleteResponse.json().catch(() => ({}));
                        dodoError = deleteData?.message || `PATCH ${cancelResponse.status}, DELETE ${deleteResponse.status}`;
                        console.error("❌ Both PATCH and DELETE failed:", dodoError);
                    }
                }
            } else {
                console.warn("No DODO_API_KEY — skipping Dodo cancellation");
            }
        } else {
            console.log("No provider_subscription_id or non-Dodo provider — skipping Dodo API call");
            // Still allow local downgrade if there's no Dodo subscription on record
            // (e.g. manually upgraded users)
            dodoCancelled = true;
        }

        if (!dodoCancelled) {
            // Dodo API failed — do NOT downgrade locally; tell the user to contact support
            console.error("Dodo cancellation failed, aborting DB update to avoid inconsistency");
            return new Response(JSON.stringify({
                error: 'Could not cancel subscription at payment provider.',
                detail: dodoError,
                support: 'Please email support@italostudy.com or contact us on WhatsApp to cancel manually.',
            }), {
                status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // ─── Downgrade profile locally ──────────────────────────────────────────
        const { error: profileError } = await supabaseAdmin
            .from('profiles')
            .update({
                selected_plan: 'explorer',
                subscription_tier: 'initiate',
                subscription_expiry_date: null,
                provider_subscription_id: null, // clear so webhook won't re-activate
                updated_at: new Date().toISOString(),
            })
            .eq('id', user.id);

        if (profileError) {
            console.error("DB update failed:", profileError.message);
            return new Response(JSON.stringify({
                error: 'Subscription cancelled at Dodo but failed to update your profile. Please contact support.',
                detail: profileError.message
            }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        // ─── Send notification ──────────────────────────────────────────────────
        try {
            await supabaseAdmin.functions.invoke('send-push', {
                body: {
                    title: "Subscription Cancelled 😢",
                    body: "Your subscription has been successfully cancelled. No future charges will be made. You're now on the Explorer plan — you can re-subscribe anytime!",
                    data: { target_user_id: user.id }
                }
            });
        } catch (notifErr) {
            console.warn("Notification failed (non-fatal):", notifErr);
        }

        console.log(`✅ User ${user.id} subscription cancelled. Plan → explorer.`);

        return new Response(JSON.stringify({
            success: true,
            message: 'Subscription cancelled successfully. No future charges will be made. You have been moved to the Explorer plan.',
        }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    } catch (err: any) {
        console.error("UNHANDLED ERROR:", err.message);
        return new Response(JSON.stringify({
            error: err.message || 'Unexpected server error',
        }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
});
