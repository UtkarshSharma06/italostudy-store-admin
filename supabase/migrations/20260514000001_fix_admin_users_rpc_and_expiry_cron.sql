-- Migration: Fix get_admin_users to include subscription fields + setup check-expiry cron
-- Date: 2026-05-14

-- ─── 1. Update get_admin_users to include subscription_expiry_date & selected_plan ───
CREATE OR REPLACE FUNCTION public.get_admin_users()
RETURNS TABLE (
    id UUID,
    email TEXT,
    display_name TEXT,
    username TEXT,
    avatar_url TEXT,
    role TEXT,
    subscription_tier TEXT,
    selected_plan TEXT,
    subscription_expiry_date TIMESTAMPTZ,
    community_enabled BOOLEAN,
    is_banned BOOLEAN,
    last_ip TEXT,
    country TEXT,
    created_at TIMESTAMP WITH TIME ZONE,
    email_verified BOOLEAN,
    auth_providers TEXT[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE public.profiles.id = auth.uid()
        AND public.profiles.role = 'admin'
    ) THEN
        RAISE EXCEPTION 'Access denied. Administrator privileges required.';
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        p.email,
        p.display_name,
        p.username,
        p.avatar_url,
        p.role,
        p.subscription_tier,
        p.selected_plan,
        p.subscription_expiry_date,
        p.community_enabled,
        p.is_banned,
        p.last_ip,
        p.country,
        p.created_at,
        u.email_confirmed_at IS NOT NULL as email_verified,
        ARRAY(
            SELECT DISTINCT i.provider::text
            FROM auth.identities i
            WHERE i.user_id = u.id
        ) as auth_providers
    FROM
        public.profiles p
    JOIN
        auth.users u ON p.id = u.id
    ORDER BY
        p.created_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_admin_users() TO authenticated;

-- ─── 2. Setup pg_cron for auto-downgrade (runs every day at midnight) ──────────
-- Remove old job if it exists
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'check-expiry-daily') THEN
        PERFORM cron.unschedule('check-expiry-daily');
    END IF;
END $$;

SELECT cron.schedule(
    'check-expiry-daily',
    '0 0 * * *',
    $$
    SELECT net.http_post(
        url     := 'https://jyjhpqtqbwtxxgijxetq.supabase.co/functions/v1/check-expiry',
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body    := '{}'::jsonb
    ) AS request_id;
    $$
);
