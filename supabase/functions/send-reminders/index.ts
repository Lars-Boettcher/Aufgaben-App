// Aufgaben-App: verschickt fällige Erinnerungen als Push-Nachricht und E-Mail.
// Aufruf 1: jede Minute vom Zeitplaner (Header x-cron-secret).
// Aufruf 2: aus der App mit Login-Token und {"test": true} -> sofortige Test-Erinnerung.
// Bereitstellen mit verify_jwt = false; die Prüfung passiert hier im Code.
import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import { buildPushHTTPRequest } from "npm:@pushforge/builder@2.0.5";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

type Task = { id: string; user_id: string; title: string; notes: string; due_at: string | null };
type Secrets = Record<string, string>;

async function loadSecrets(): Promise<Secrets> {
  const { data, error } = await db.from("app_secrets").select("key,value");
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

function fmt(iso: string | null, tz: string) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("de-DE", {
    timeZone: tz, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso)) + " Uhr";
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function sendPush(userId: string, payload: Record<string, unknown>, s: Secrets) {
  if (!s.vapid_private_jwk) return { sent: 0, note: "kein VAPID-Schlüssel" };
  const { data: subs } = await db.from("push_subscriptions").select("*").eq("user_id", userId);
  let sent = 0;
  for (const sub of subs ?? []) {
    try {
      const { endpoint, headers, body } = await buildPushHTTPRequest({
        privateJWK: s.vapid_private_jwk,
        subscription: { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        message: {
          payload,
          adminContact: s.vapid_contact || "mailto:aufgaben-app@example.invalid",
          options: { ttl: 3600, urgency: "high" },
        },
      });
      const res = await fetch(endpoint, { method: "POST", headers, body });
      if (res.status === 404 || res.status === 410) {
        await db.from("push_subscriptions").delete().eq("endpoint", sub.endpoint); // Gerät abgemeldet
      } else if (res.ok) sent++;
      else console.error("push", res.status, await res.text());
    } catch (e) {
      console.error("push error", e);
    }
  }
  return { sent };
}

async function sendMail(to: string, subject: string, html: string, s: Secrets) {
  if (!s.resend_api_key) return { sent: false, note: "kein Resend-Schlüssel" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${s.resend_api_key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: s.mail_from || "Aufgaben-App <onboarding@resend.dev>", to: [to], subject, html }),
  });
  if (!res.ok) console.error("mail", res.status, await res.text());
  return { sent: res.ok };
}

async function remind(task: Task, s: Secrets, test = false) {
  const { data: set } = await db.from("user_settings").select("*").eq("user_id", task.user_id).maybeSingle();
  const tz = set?.timezone || "Europe/Berlin";
  const when = fmt(task.due_at, tz);
  const out: Record<string, unknown> = {};
  if (set?.push_enabled !== false) {
    out.push = await sendPush(task.user_id, {
      title: test ? "Test: Erinnerung klappt" : `⏰ ${task.title}`,
      body: test ? "So sehen deine Erinnerungen aus." : (when ? `Termin: ${when}` : "Erinnerung"),
      tag: task.id,
      url: s.app_url || "/",
    }, s);
  }
  if (set?.email_enabled !== false) {
    const { data: u } = await db.auth.admin.getUserById(task.user_id);
    const email = u?.user?.email;
    if (email) {
      const link = s.app_url ? `<p><a href="${esc(s.app_url)}" style="color:#0b0b0c">App öffnen</a></p>` : "";
      out.mail = await sendMail(email,
        test ? "Test: Erinnerung klappt" : `Erinnerung: ${task.title}${when ? " – " + when : ""}`,
        `<div style="font-family:system-ui,sans-serif;font-size:16px;color:#0b0b0c">
          <p style="font-size:20px;font-weight:700;margin:0 0 8px">${esc(task.title)}</p>
          ${when ? `<p style="margin:0 0 8px">Termin: <b>${esc(when)}</b></p>` : ""}
          ${task.notes ? `<p style="white-space:pre-wrap;color:#444">${esc(task.notes)}</p>` : ""}
          ${link}</div>`, s);
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const s = await loadSecrets();
    const body = await req.json().catch(() => ({}));

    // Test aus der App
    if (body?.test) {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data, error } = await db.auth.getUser(token);
      if (error || !data.user) return json({ error: "nicht angemeldet" }, 401);
      const result = await remind({
        id: "test", user_id: data.user.id, title: "Test-Erinnerung", notes: "", due_at: new Date().toISOString(),
      }, s, true);
      return json({ ok: true, result });
    }

    // Zeitplaner
    if (!s.cron_secret || req.headers.get("x-cron-secret") !== s.cron_secret) return json({ error: "verboten" }, 403);
    const { data: due, error } = await db.rpc("claim_due_reminders");
    if (error) throw error;
    const results = [];
    for (const t of (due ?? []) as Task[]) results.push({ id: t.id, ...(await remind(t, s)) });
    return json({ ok: true, count: results.length, results });
  } catch (e) {
    console.error(e);
    return json({ error: String(e) }, 500);
  }
});
