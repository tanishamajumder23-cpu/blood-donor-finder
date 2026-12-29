// Sends phone alerts. Matching donors get one when blood is requested,
// and the family gets one when a donor accepts.
import webpush from "npm:web-push@3.6.7";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const SITE = "https://tanishamajumder23-cpu.github.io/blood-donor-finder/";
const GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const GIVERS: Record<string, string[]> = {
  "O-": ["O-"], "O+": ["O+", "O-"], "A-": ["A-", "O-"], "A+": ["A+", "A-", "O+", "O-"],
  "B-": ["B-", "O-"], "B+": ["B+", "B-", "O+", "O-"], "AB-": ["AB-", "A-", "B-", "O-"], "AB+": GROUPS,
};
const PUSH_HOSTS = /^(fcm\.googleapis\.com|web\.push\.apple\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)$/;
const UUID = /^[0-9a-f-]{36}$/i;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Talk to the database
async function rest(path: string, method = "GET", body?: unknown, prefer = "return=representation") {
  const r = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: prefer },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`database ${r.status}: ${text}`);
  return text ? JSON.parse(text) : [];
}

// The signing keys are made once, on first use, and stay in the private table
async function keys() {
  let [k] = await rest("bd_push_config?id=eq.1");
  if (!k) {
    const v = webpush.generateVAPIDKeys();
    await rest("bd_push_config", "POST", { id: 1, public_key: v.publicKey, private_key: v.privateKey },
      "resolution=ignore-duplicates,return=minimal");
    [k] = await rest("bd_push_config?id=eq.1");
  }
  return k;
}

// Returns true only the first time, so nobody is alerted twice
async function firstTime(request_id: string, kind: string) {
  const rows = await rest("bd_push_log", "POST", { request_id, kind },
    "resolution=ignore-duplicates,return=representation");
  return rows.length > 0;
}

// deno-lint-ignore no-explicit-any
async function sendAll(subs: any[], message: unknown) {
  const k = await keys();
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      const d = webpush.generateRequestDetails(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(message),
        { vapidDetails: { subject: SITE, publicKey: k.public_key, privateKey: k.private_key }, TTL: 3600, urgency: "high" },
      );
      const headers = { ...d.headers } as Record<string, string>;
      delete headers["Content-Length"];
      const r = await fetch(d.endpoint, { method: "POST", headers, body: d.body as BodyInit });
      if (r.ok) sent++;
      else console.error("push", r.status, await r.text());
      if (r.status === 404 || r.status === 410) {
        await rest(`bd_push?endpoint=eq.${encodeURIComponent(s.endpoint)}`, "DELETE", undefined, "return=minimal");
      }
    } catch (e) { console.error("push failed", String(e)); }
  }));
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const b = await req.json();

    if (b.action === "key") return reply({ key: (await keys()).public_key });

    if (b.action === "subscribe") {
      const s = b.sub;
      const host = URL.canParse(s?.endpoint) ? new URL(s.endpoint) : null;
      if (!host || host.protocol !== "https:" || !PUSH_HOSTS.test(host.hostname) || !s.keys?.p256dh || !s.keys?.auth)
        return reply({ error: "bad subscription" }, 400);
      const row: Record<string, string> = { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth };
      if (GROUPS.includes(b.group)) row.blood_group = b.group;
      if (/^[6-9]\d{9}$/.test(b.phone ?? "")) row.donor_phone = b.phone;
      if (UUID.test(b.request_id ?? "")) row.request_id = b.request_id;
      await rest("bd_push?on_conflict=endpoint", "POST", row, "resolution=merge-duplicates,return=minimal");
      return reply({ ok: true });
    }

    if (b.action === "unsubscribe") {
      await rest(`bd_push?endpoint=eq.${encodeURIComponent(String(b.endpoint))}`, "DELETE", undefined, "return=minimal");
      return reply({ ok: true });
    }

    if ((b.action === "requested" || b.action === "accepted") && UUID.test(b.id ?? "")) {
      const [r] = await rest(`bd_requests?id=eq.${b.id}`);
      if (!r) return reply({ error: "no such request" }, 404);
      if (b.action === "requested") {
        const fresh = Date.now() - Date.parse(r.created_at) < 15 * 60 * 1000;
        if (r.status !== "open" || !fresh || !(await firstTime(r.id, "requested"))) return reply({ sent: 0 });
        const groups = GIVERS[r.blood_group].map((g) => `"${g}"`).join(",");
        const all = await rest(`bd_push?blood_group=in.(${encodeURIComponent(groups)})`);
        // donors who gave blood recently are still in the 90 / 120 day gap, so they are not alerted
        const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
        const resting = new Set((await rest(`bd_donors?next_date=gt.${today}&select=phone`)).map((d: { phone: string }) => d.phone));
        // deno-lint-ignore no-explicit-any
        const subs = all.filter((s: any) => s.endpoint !== b.skip && !resting.has(s.donor_phone));
        const sent = await sendAll(subs, {
          title: `${r.blood_group} blood needed`, body: `At ${r.hospital}. Tap to help.`, tag: r.id, go: "give",
        });
        return reply({ sent });
      }
      if (r.status !== "accepted" || !(await firstTime(r.id, "accepted"))) return reply({ sent: 0 });
      const subs = await rest(`bd_push?request_id=eq.${r.id}`);
      const sent = await sendAll(subs, {
        title: "Donor found!", body: `${r.accepted_name} will give ${r.blood_group} blood. Tap to call.`, tag: r.id, go: "wait",
      });
      return reply({ sent });
    }
    return reply({ error: "unknown action" }, 400);
  } catch (e) {
    console.error(String(e));
    return reply({ error: "server error" }, 500);
  }
});
