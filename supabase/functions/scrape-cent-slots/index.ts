// @ts-nocheck
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN");

const CISIA_URL = "https://testcisia.it/calendario.php?tolc=cents&lingua=inglese";

// Convert DD/MM/YYYY → YYYY-MM-DD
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

    // Find the calendario table (try id="calendario" first, then any table.table)
    let tableHtml = "";
    const idMatch = html.match(/<table[^>]*id=["']calendario["'][^>]*>([\s\S]*?)<\/table>/i);
    if (idMatch) {
        tableHtml = idMatch[1];
    } else {
        const classMatch = html.match(/<table[^>]*class=["'][^"']*table[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
        if (classMatch) tableHtml = classMatch[1];
    }

    if (!tableHtml) {
        console.warn("No calendar table found in HTML");
        return slots;
    }

    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRegex.exec(tableHtml)) !== null) {
        const cells = Array.from(rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi));
        if (cells.length < 7) continue;

        const c = cells.map(cell => stripHtml(cell[1]));

        // Columns: 0=Type 1=University 2=Region 3=City 4=Deadline 5=Seats 6=Status 7=TestDate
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
                "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
            },
        });
    }

    try {
        const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

        console.log("=== CISIA SCRAPER START ===");

        // Fetch with real browser headers to bypass CISIA bot detection
        const response = await fetch(CISIA_URL, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
                "Accept-Language": "it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7",
                "Referer": "https://testcisia.it/",
                "Cache-Control": "max-age=0",
                "Upgrade-Insecure-Requests": "1",
            },
        });

        if (!response.ok) throw new Error(`CISIA HTTP ${response.status}`);

        const html = await response.text();
        console.log(`Fetched ${html.length} bytes from CISIA`);

        const freshSlots = parseCalendarHtml(html);
        console.log(`Parsed ${freshSlots.length} slots`);

        if (freshSlots.length === 0) {
            console.warn("Zero slots parsed — possible bot block or empty calendar");
            return new Response(
                JSON.stringify({ success: false, error: "No slots parsed — bot detection may have triggered" }),
                { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
            );
        }

        // Load existing slots to detect changes
        const { data: existing } = await supabase
            .from("cent_exam_slots")
            .select("test_date, location, university, seats_available");

        const existingMap = new Map<string, boolean>();
        (existing || []).forEach(s => {
            existingMap.set(`${s.test_date}|${s.location}|${s.university}`, s.seats_available);
        });

        // Detect newly available slots
        const newlyAvailable = freshSlots.filter(s => {
            const key = `${s.test_date}|${s.location}|${s.university}`;
            const wasAvailable = existingMap.get(key);
            return s.seats_available && wasAvailable === false;
        });

        console.log(`${newlyAvailable.length} newly available slots`);

        // Upsert all scraped slots
        const { error: upsertError } = await supabase
            .from("cent_exam_slots")
            .upsert(freshSlots, { onConflict: "test_date, location, university" });

        if (upsertError) throw upsertError;

        // Send Telegram alerts for newly available slots to Global/Elite CEnT-S users
        if (newlyAvailable.length > 0 && TELEGRAM_BOT_TOKEN) {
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

            console.log(`Notifying ${eligible.length} Global/Elite users via Telegram`);

            if (eligible.length > 0) {
                const slotLines = newlyAvailable
                    .map(s => {
                        const date = new Date(s.test_date).toLocaleDateString("it-IT", {
                            day: "2-digit", month: "2-digit", year: "numeric",
                        });
                        const deadline = s.registration_deadline
                            ? new Date(s.registration_deadline).toLocaleDateString("it-IT", {
                                day: "2-digit", month: "2-digit",
                            })
                            : "N/A";
                        const seats = s.seats_count ? `${s.seats_count} seats` : "seats available";
                        return `🏛 <b>${s.city}</b> — ${s.university}\n📅 <b>${date}</b>  |  Deadline: ${deadline}\n✅ ${seats}`;
                    })
                    .join("\n\n");

                const message =
                    `🚨 <b>CEnT-S SEATS ALERT!</b>\n\n` +
                    `${newlyAvailable.length} new slot${newlyAvailable.length > 1 ? "s" : ""} just opened:\n\n` +
                    `${slotLines}\n\n` +
                    `👉 Book at <a href="https://testcisia.it/studenti_tolc/login_sso.php">testcisia.it</a>`;

                const botUrl = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

                const results = await Promise.all(
                    eligible.map(async u => {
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
                            return { success: r.ok };
                        } catch {
                            return { success: false };
                        }
                    })
                );

                const sent = results.filter(r => r.success).length;
                console.log(`Telegram: ${sent}/${eligible.length} sent`);

                // Log notifications
                await supabase.from("cent_slot_notifications").insert(
                    newlyAvailable.map(s => ({
                        previous_status: "POSTI ESAURITI",
                        new_status: "POSTI DISPONIBILI",
                        user_count: sent,
                    }))
                );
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
