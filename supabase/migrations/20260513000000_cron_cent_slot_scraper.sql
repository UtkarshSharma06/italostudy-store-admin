-- Migration: Setup pg_cron to auto-run the CISIA slot scraper every 2 hours
-- Date: 2026-05-13
-- Requires: pg_cron and pg_net extensions (enable in Supabase Dashboard > Database > Extensions)

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Remove old job if it exists
SELECT cron.unschedule('scrape-cent-slots-2h')
WHERE EXISTS (
    SELECT 1 FROM cron.job WHERE jobname = 'scrape-cent-slots-2h'
);

-- Schedule scraper to run every 2 hours
SELECT cron.schedule(
    'scrape-cent-slots-2h',
    '0 */2 * * *',
    $$
    SELECT net.http_post(
        url    := 'https://jyjhpqtqbwtxxgijxetq.supabase.co/functions/v1/scrape-cent-slots',
        headers := jsonb_build_object(
            'Content-Type',  'application/json',
            'Authorization', 'Bearer ' || current_setting('app.supabase_anon_key', true)
        ),
        body   := '{}'::jsonb
    ) AS request_id;
    $$
);

-- Also add seats_count column if it doesn't already exist (idempotent)
ALTER TABLE public.cent_exam_slots
ADD COLUMN IF NOT EXISTS seats_count TEXT,
ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ DEFAULT NOW();
