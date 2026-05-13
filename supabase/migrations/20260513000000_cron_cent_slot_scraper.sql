-- Migration: Setup pg_cron to auto-run the CISIA slot scraper every 1 MINUTE
-- Date: 2026-05-13
-- Requires: pg_cron and pg_net extensions (enable in Supabase Dashboard > Database > Extensions)

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Remove old jobs if they exist (cleanup)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'scrape-cent-slots-2h') THEN
        PERFORM cron.unschedule('scrape-cent-slots-2h');
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'scrape-cent-slots-1m') THEN
        PERFORM cron.unschedule('scrape-cent-slots-1m');
    END IF;
END $$;

-- Schedule scraper every 1 MINUTE for near-instant slot detection
-- Note: The edge function has an internal 45s lock so concurrent runs are skipped safely
SELECT cron.schedule(
    'scrape-cent-slots-1m',
    '* * * * *',
    $$
    SELECT net.http_post(
        url     := 'https://jyjhpqtqbwtxxgijxetq.supabase.co/functions/v1/scrape-cent-slots',
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body    := '{}'::jsonb
    ) AS request_id;
    $$
);

-- Ensure seats_count and last_checked_at columns exist
ALTER TABLE public.cent_exam_slots
ADD COLUMN IF NOT EXISTS seats_count TEXT,
ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ DEFAULT NOW();
