// Worldly notifications.
//  - Called every 15 minutes by the database scheduler (header x-cron-secret): sends each person's
//    daily summary at the time they picked, in their own time zone, once per day.
//  - Called by a signed-in user with {mode: "test"}: sends a test notification to their devices.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS"};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), {status, headers: {...cors, "Content-Type": "application/json"}});
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth: {persistSession: false}});
webpush.setVapidDetails("https://jonahlozevski.github.io/worldly/", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);

type Sub = {user_id: string; endpoint: string; sub: any; tz: string};
const DEFAULTS = {digest: true, time: "09:00", checkins: true, weekly: true};
const CAT_NAMES: Record<string, string> = {money: "finances", car: "car tasks", family: "family tasks", home: "home tasks", shopping: "shopping", package: "packages and returns", message: "messages and replies", computer: "computer tasks", gaming: "gaming", gym: "workouts", project: "projects", art: "art"};

async function sendTo(subs: Sub[], payload: Record<string, unknown>) {
  let ok = 0;
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload), {TTL: 6 * 3600}); ok++; }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await db.from("push_subs").delete().eq("endpoint", s.endpoint); } // device turned them off
  }
  return ok;
}
function localNow(tz: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"})
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return {date, minutes: +parts.hour * 60 + +parts.minute, weekday: new Date(date + "T12:00:00Z").getUTCDay()};
}
async function once(user: string, kind: string, key: string) { // true the first time only
  const {error} = await db.from("notify_log").insert({user_id: user, kind, key});
  return !error;
}

async function digest(user: string, subs: Sub[], prefs: typeof DEFAULTS) {
  const tz = subs[0].tz || "UTC", now = localNow(tz);
  const [h, m] = prefs.time.split(":").map(Number), at = h * 60 + m;
  if (now.minutes < at || now.minutes >= at + 15) return;
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const open = (rows || []).map(r => r.data).filter((t: any) => t.status === "open");
  const late = open.filter((t: any) => t.due && t.due !== "asap" && t.due < now.date);
  const today = open.filter((t: any) => t.due === "asap" || t.due === now.date);
  if (!late.length && !today.length) return;
  if (!(await once(user, "digest", now.date))) return;
  const names = [...late, ...today].slice(0, 3).map((t: any) => t.title).join(", ");
  const bits = [today.length && `${today.length} for today`, late.length && `${late.length} overdue`].filter(Boolean).join(", ");
  await sendTo(subs, {title: `Today: ${bits}`, body: names, url: "./"});
}

// put a message from the assistant into the person's chat (it syncs to their devices)
async function chatSay(user: string, text: string, options: string[], extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID(), at = Date.now();
  await db.from("chat_messages").insert({user_id: user, id, at, data: {id, role: "ai", text, options, at, ...extra}});
}

// Which kinds of task keep finishing late (due in the last 60 days). Saved to the profile so the
// assistant takes more care with them, and used for check-ins.
async function struggles(user: string, tz: string) {
  const now = localNow(tz), since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const late: Record<string, string[]> = {};
  (rows || []).map(r => r.data).forEach((t: any) => {
    if (!t.cat || !t.due || t.due === "asap" || t.due < since) return;
    const doneDay = t.doneAt ? new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date(t.doneAt)) : null;
    const isLate = t.status === "open" ? t.due < now.date : !!doneDay && doneDay > t.due;
    if (isLate) (late[t.cat] = late[t.cat] || []).push(t.title);
  });
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", user).maybeSingle();
  const profile = prof?.data || {};
  const counts = Object.fromEntries(Object.entries(late).map(([c, l]) => [c, l.length]));
  await db.from("profiles").upsert({user_id: user, data: {...profile, struggles: counts}});
  return {late, profile};
}

async function checkins(user: string, subs: Sub[]) {
  const tz = subs[0].tz || "UTC", now = localNow(tz);
  if (now.minutes < 10 * 60 || now.minutes >= 20 * 60) return; // daytime only
  const {late, profile} = await struggles(user, tz);
  const week = `${now.date.slice(0, 4)}-w${Math.floor((Date.parse(now.date) - Date.parse(now.date.slice(0, 4) + "-01-01")) / (7 * 864e5))}`;
  for (const [cat, titles] of Object.entries(late)) {
    if (titles.length < 3) continue;
    const declined = profile.help?.[cat]?.declined || 0;
    if (Date.now() - declined < 30 * 864e5) continue; // they said not now recently
    if (!(await once(user, "checkin", `${cat}:${week}`))) continue;
    const name = CAT_NAMES[cat] || cat;
    const text = `Hey, I've noticed you're behind on your ${name}. Want me to help?`;
    await chatSay(user, text, ["Yes, help me", "Not now"], {checkin: cat});
    await sendTo(subs, {title: "Worldly", body: text, url: "./?chat=1", tag: "checkin-" + cat});
    return; // one check-in at a time
  }
}

async function weekly(user: string, subs: Sub[]) {
  const now = localNow(subs[0].tz || "UTC");
  if (now.weekday !== 0 || now.minutes < 15 * 60 || now.minutes >= 15 * 60 + 15) return; // Sunday 3:00 pm
  if (!(await once(user, "weekly", now.date))) return;
  const text = "It's Sunday. Want help planning your week?";
  await chatSay(user, text, ["Yes, let's plan", "Not this week"], {weekly: now.date});
  await sendTo(subs, {title: "Plan your week", body: "Want help laying out the week ahead?", url: "./?chat=1", tag: "weekly"});
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: cors});
  // signed-in user asking for a test
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {headers: {Authorization: req.headers.get("Authorization") || "", apikey: req.headers.get("apikey") || ""}});
    if (!who.ok) return json({error: "signin"}, 401);
    const user = (await who.json()).id;
    const {data: subs} = await db.from("push_subs").select("*").eq("user_id", user);
    if (!subs?.length) return json({sent: 0});
    const sent = await sendTo(subs, {title: "Worldly", body: "Notifications are working.", url: "./"});
    return json({sent});
  }
  // scheduled run
  const {data: all, error: subErr} = await db.from("push_subs").select("*");
  if (subErr) return json({error: subErr.message, keyKind: (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "none").slice(0, 8)}, 500);
  const byUser = new Map<string, Sub[]>();
  (all || []).forEach((s: Sub) => byUser.set(s.user_id, [...(byUser.get(s.user_id) || []), s]));
  const {data: settings} = await db.from("user_settings").select("user_id,data").in("user_id", [...byUser.keys()]);
  const prefsOf = (u: string) => ({...DEFAULTS, ...((settings || []).find((x: any) => x.user_id === u)?.data?.notify || {})});
  for (const [user, subs] of byUser) {
    const prefs = prefsOf(user);
    try { if (prefs.digest) await digest(user, subs, prefs); } catch (e) { console.error("digest", user, e); }
    try { if (prefs.weekly) await weekly(user, subs); } catch (e) { console.error("weekly", user, e); }
    try { if (prefs.checkins) await checkins(user, subs); } catch (e) { console.error("checkins", user, e); }
  }
  return json({users: byUser.size});
});
