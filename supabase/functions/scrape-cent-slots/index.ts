// @ts-nocheck
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN");

const CISIA_URL = "https://testcisia.it/calendario.php?tolc=cents&lingua=inglese";

// Rotate user agents to reduce CISIA bot detection & IP ban risk
const USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 13_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Safari/605.1.15",
];
const randomUA = () => USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

// LOCK: skip if another invocation ran within the last 45 seconds
// This prevents pile-up when cron fires every minute
const LOCK_WINDOW_MS = 45_000;

// Dedup: don't re-notify the same slot within 4 hours
const NOTIFY_COOLDOWN_HOURS = 4;

function parseItalianDate(s: string): string | null {
    const m = s?.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return null;
    return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

function stripHtml(html: string): string {
    return html
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
}

function parseCalendarHtml(html: string): any[] {
    const slots: any[] = [];

    let tableHtml = "";
    const idMatch = html.match(/<table[^>]*id=["']calendario["'][^>]*>([\s\S]*?)<\/table>/i);
    if (idMatch) {
        tableHtml = idMatch[1];
    } else {
        const classMatch = html.match(/<table[^>]*class=["'][^"']*table[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
        if (classMatch) tableHtml = classMatch[1];
    }

    if (!tableHtml) {
        console.warn("No calendar table found — possible bot block");
        return slots;
    }

    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRegex.exec(tableHtml)) !== null) {
        const cells = Array.from(rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi));
        if (cells.length < 7) continue;

        const c = cells.map(cell => stripHtml(cell[1]));

        // Columns: Type | University | Region | City | Deadline | Seats | Status | TestDate
        const location   = c[0]?.includes("CASA") ? "CENT@CASA" : "CENT@UNI";
        const university = c[1] || "";
        const region     = c[2] || "";
        const city       = c[3] || "";
        const deadline   = parseItalianDate(c[4]);
        const seatsCount = c[5]?.replace(/\D/g, "") || null;
        const statusText = c[6] || "";
        const testDate   = c.length >= 8 ? parseItalianDate(c[7]) : parseItalianDate(c[4]);

        if (!university || !testDate) continue;

        const isAvailable = statusText.toLowerCase().includes("disponibil");

        slots.push({
            location,
            university,
            region,
            city,
            registration_deadline: deadline,
            seats_count: seatsCount,
            seats_available: isAvailable,
            seats_status: isAvailable ? "POSTI DISPONIBILI" : "POSTI ESAURITI",
            test_date: testDate,
            last_checked_at: new Date().toISOString(),
        });
    }

    return slots;
}

serve(async (req: Request) => {
    if (req.method === "OPTIONS") {
        return new Response("ok", {
            headers: {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
            },
        });
    }

    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

    try {
        // ─── CONCURRENT RUN GUARD ────────────────────────────────────────────────
        // Check the most recent last_checked_at in the DB.
        // If it's within LOCK_WINDOW_MS, another invocation just ran — skip.
        const { data: lockCheck } = await supabase
            .from("cent_exam_slots")
            .select("last_checked_at")
            .order("last_checked_at", { ascending: false })
            .limit(1)
            .maybeSingle();

        if (lockCheck?.last_checked_at) {
            const lastRun = new Date(lockCheck.last_checked_at).getTime();
            const elapsed = Date.now() - lastRun;
            if (elapsed < LOCK_WINDOW_MS) {
                console.log(`Lock: last scrape was ${Math.round(elapsed / 1000)}s ago — skipping`);
                return new Response(
                    JSON.stringify({ success: true, skipped: true, reason: "rate_limited", elapsed_ms: elapsed }),
                    { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
                );
            }
        }

        console.log("=== CISIA SCRAPER START ===");

        // ─── FETCH CISIA WITH BROWSER HEADERS ───────────────────────────────────
        const response = await fetch(CISIA_URL, {
            headers: {
                "User-Agent": randomUA(),
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
                "Accept-Language": "it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7",
                "Referer": "https://testcisia.it/",
                "Cache-Control": "max-age=0",
                "Upgrade-Insecure-Requests": "1",
            },
        });

        if (!response.ok) {
            console.error(`CISIA HTTP ${response.status}`);
            // On 429/503 (rate limited by CISIA), back off gracefully
            if (response.status === 429 || response.status === 503) {
                return new Response(
                    JSON.stringify({ success: false, error: `CISIA rate limited us: HTTP ${response.status}` }),
                    { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
                );
            }
            throw new Error(`CISIA HTTP ${response.status}`);
        }

        const html = await response.text();
        console.log(`Fetched ${html.length} bytes`);

        const freshSlots = parseCalendarHtml(html);
        console.log(`Parsed ${freshSlots.length} slots`);

        if (freshSlots.length === 0) {
            return new Response(
                JSON.stringify({ success: false, error: "No slots parsed — possible bot block" }),
                { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
            );
        }

        // ─── LOAD EXISTING DB STATE ──────────────────────────────────────────────
        const { data: existing } = await supabase
            .from("cent_exam_slots")
            .select("test_date, location, university, seats_available, id");

        const existingMap = new Map<string, { available: boolean; id: string }>();
        (existing || []).forEach(s => {
            existingMap.set(`${s.test_date}|${s.location}|${s.university}`, {
                available: s.seats_available,
                id: s.id,
            });
        });

        // ─── DETECT NEWLY AVAILABLE SLOTS ───────────────────────────────────────
        // A slot is "new" if:
        //   1. It was previously in DB with seats_available=false (sold out → available), OR
        //   2. It's brand new AND seats are available (first time we see it open)
        const newlyAvailable = freshSlots.filter(s => {
            const key = `${s.test_date}|${s.location}|${s.university}`;
            const prev = existingMap.get(key);
            if (!s.seats_available) return false;
            // New slot we've never seen before, or was previously sold out
            return !prev || prev.available === false;
        });

        console.log(`${newlyAvailable.length} newly available slots`);

        // ─── UPSERT ALL SLOTS ────────────────────────────────────────────────────
        const { error: upsertError } = await supabase
            .from("cent_exam_slots")
            .upsert(freshSlots, { onConflict: "test_date, location, university" });

        if (upsertError) throw upsertError;

        // ─── TELEGRAM NOTIFICATIONS (with dedup cooldown) ───────────────────────
        if (newlyAvailable.length > 0 && TELEGRAM_BOT_TOKEN) {
            // Check which of these slots we already notified recently (cooldown)
            const cooldownCutoff = new Date(Date.now() - NOTIFY_COOLDOWN_HOURS * 3600_000).toISOString();

            // Get recently notified slot IDs so we don't double-alert
            const { data: recentNotifs } = await supabase
                .from("cent_slot_notifications")
                .select("slot_id")
                .gte("notified_at", cooldownCutoff);

            const recentlyNotifiedIds = new Set((recentNotifs || []).map(n => n.slot_id));

            // Re-fetch the slot IDs we just upserted to match against recentlyNotified
            const { data: freshSlotRows } = await supabase
                .from("cent_exam_slots")
                .select("id, test_date, location, university")
                .eq("seats_available", true);

            const slotIdMap = new Map<string, string>();
            (freshSlotRows || []).forEach(s => {
                slotIdMap.set(`${s.test_date}|${s.location}|${s.university}`, s.id);
            });

            // Filter out slots we already notified recently
            const slotsToNotify = newlyAvailable.filter(s => {
                const id = slotIdMap.get(`${s.test_date}|${s.location}|${s.university}`);
                return id && !recentlyNotifiedIds.has(id);
            });

            console.log(`${slotsToNotify.length} slots to notify (after dedup)`);

            if (slotsToNotify.length > 0) {
                // Get Global/Elite CEnT-S users with Telegram linked
                const { data: users } = await supabase
                    .from("profiles")
                    .select("telegram_chat_id, subscription_expiry_date, selected_plan, subscription_tier")
                    .eq("selected_exam", "cent-s-prep")
                    .not("telegram_chat_id", "is", null);

                const eligible = (users || []).filter(u => {
                    const isGlobalOrElite =
                        u.selected_plan?.toLowerCase() === "global" ||
                        u.selected_plan?.toLowerCase() === "elite" ||
                        u.subscription_tier?.toLowerCase() === "global" ||
                        u.subscription_tier?.toLowerCase() === "elite";
                    const isExpired = u.subscription_expiry_date
                        ? new Date(u.subscription_expiry_date) < new Date()
                        : false;
                    return isGlobalOrElite && !isExpired;
                });

                console.log(`Sending Telegram alerts to ${eligible.length} Global/Elite users`);

                if (eligible.length > 0) {
                    // Build a punchy, urgent alert message
                    const slotLines = slotsToNotify.map(s => {
                        const testDate = new Date(s.test_date).toLocaleDateString("it-IT", {
                            day: "2-digit", month: "2-digit", year: "numeric",
                        });
                        const deadline = s.registration_deadline
                            ? new Date(s.registration_deadline).toLocaleDateString("it-IT", {
                                day: "2-digit", month: "2-digit",
                            })
                            : "N/A";
                        const seats = s.seats_count ? `${s.seats_count} seats` : "seats open";
                        const isCasa = s.location === "CENT@CASA";
                        const typeEmoji = isCasa ? "🏠" : "🏛";
                        const typeLabel = isCasa ? "CENT@CASA — Home" : "CENT@UNI — University";
                        return `${typeEmoji} <b>${typeLabel}</b>\n📍 <b>${s.city}</b> — ${s.university}\n📅 <b>${testDate}</b>  ⏰ Deadline: ${deadline}\n✅ <b>${seats} available — BOOK NOW!</b>`;
                    }).join("\n\n");

                    const message =
                        `⚡️ <b>URGENT — CEnT-S SLOTS OPEN!</b>\n\n` +
                        `${slotsToNotify.length} slot${slotsToNotify.length > 1 ? "s" : ""} just dropped:\n\n` +
                        `${slotLines}\n\n` +
                        `👉 <a href="https://testcisia.it/studenti_tolc/login_sso.php">testcisia.it — Book Now</a>\n` +
                        `<i>⚠️ These fill up in minutes!</i>`;

                    // Send to all eligible users in parallel
                    // Telegram limit: 30 msg/sec. For large groups, chunk them.
                    const CHUNK_SIZE = 25;
                    const botUrl = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
                    let sent = 0;

                    for (let i = 0; i < eligible.length; i += CHUNK_SIZE) {
                        const chunk = eligible.slice(i, i + CHUNK_SIZE);
                        const results = await Promise.all(
                            chunk.map(async u => {
                                try {
                                    const r = await fetch(botUrl, {
                                        method: "POST",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({
                                            chat_id: u.telegram_chat_id,
                                            text: message,
                                            parse_mode: "HTML",
                                            disable_web_page_preview: true,
                                        }),
                                    });
                                    const result = await r.json();
                                    if (!r.ok) console.error(`Telegram error for ${u.telegram_chat_id}:`, result.description);
                                    return r.ok;
                                } catch (e) {
                                    console.error(`Telegram send failed:`, e);
                                    return false;
                                }
                            })
                        );
                        sent += results.filter(Boolean).length;

                        // 1 second gap between chunks to respect Telegram rate limits
                        if (i + CHUNK_SIZE < eligible.length) {
                            await new Promise(r => setTimeout(r, 1000));
                        }
                    }

                    console.log(`Telegram: ${sent}/${eligible.length} delivered`);

                    // Log notification records for dedup on next runs
                    const notifRows = slotsToNotify.flatMap(s => {
                        const slotId = slotIdMap.get(`${s.test_date}|${s.location}|${s.university}`);
                        if (!slotId) return [];
                        return [{
                            slot_id: slotId,
                            previous_status: "POSTI ESAURITI",
                            new_status: "POSTI DISPONIBILI",
                            user_count: sent,
                        }];
                    });

                    if (notifRows.length > 0) {
                        await supabase.from("cent_slot_notifications").insert(notifRows);
                    }
                }
            }
        }

        return new Response(
            JSON.stringify({
                success: true,
                scraped: freshSlots.length,
                newlyAvailable: newlyAvailable.length,
            }),
            { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
        );

    } catch (err: any) {
        console.error("Scraper error:", err);
        return new Response(
            JSON.stringify({ success: false, error: err.message }),
            { status: 500, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
        );
    }
});
