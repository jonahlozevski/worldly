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
const DEFAULTS: any = {digest: true, time: "09:00", checkins: true, weekly: true, weeklyDay: 0, weeklyTime: "15:00",
  quiet: {on: false, start: "22:00", end: "08:00"}, snoozeUntil: 0, overdue: {on: true, repeat: "once", scope: "all", time: "17:00"}};
const mins = (t: string) => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + m; };
function quietNow(prefs: any, minutes: number) { // inside the person's quiet hours?
  const q = prefs.quiet || {}; if (!q.on) return false;
  const a = mins(q.start), b = mins(q.end);
  return a <= b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}
const CAT_NAMES: Record<string, string> = {money: "finances", car: "car tasks", family: "family tasks", home: "home tasks", shopping: "shopping", package: "packages and returns", message: "messages and replies", computer: "computer tasks", gaming: "gaming", gym: "workouts", project: "projects", art: "art"};

const lastErrors: string[] = [];
async function sendTo(subs: Sub[], payload: Record<string, unknown>) {
  let ok = 0;
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload), {TTL: 6 * 3600, urgency: "high"}); ok++; }
    catch (e: any) {
      lastErrors.push(`${e?.statusCode || ""} ${String(e?.body || e?.message || e).slice(0, 200)}`);
      console.error("push failed", e?.statusCode, e?.body || e?.message);
      if (e?.statusCode === 404 || e?.statusCode === 410) await db.from("push_subs").delete().eq("endpoint", s.endpoint); // device turned them off
    }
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

async function digest(user: string, subs: Sub[], prefs: typeof DEFAULTS, force = false) {
  const tz = subs[0].tz || "UTC", now = localNow(tz);
  const [h, m] = prefs.time.split(":").map(Number), at = h * 60 + m;
  if (!force && (now.minutes < at || now.minutes >= at + 15)) return;
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const open = (rows || []).map(r => r.data).filter((t: any) => t.status === "open");
  const late = open.filter((t: any) => t.due && t.due !== "asap" && t.due < now.date);
  const today = open.filter((t: any) => t.due === "asap" || t.due === now.date);
  if (!late.length && !today.length){ if (force) await sendTo(subs, {title: "Today: nothing due", body: "No tasks due today or overdue.", url: "./"}); return; }
  if (!force && !(await once(user, "digest", now.date))) return;
  const names = [...late, ...today].slice(0, 3).map((t: any) => t.title).join(", ");
  const bits = [today.length && `${today.length} for today`, late.length && `${late.length} overdue`].filter(Boolean).join(", ");
  await sendTo(subs, {title: `Today: ${bits}`, body: names, url: "./"});
}

// Overdue nudges: at the chosen time, once per task (or daily), all tasks or only the most urgent ones
async function overdue(user: string, subs: Sub[], prefs: any, force = false) {
  const o = {...DEFAULTS.overdue, ...(prefs.overdue || {})};
  const now = localNow(subs[0].tz || "UTC"), at = mins(o.time);
  if (!force && (now.minutes < at || now.minutes >= at + 15)) return;
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  let late = (rows || []).map(r => r.data).filter((t: any) => t.status === "open" && t.due && t.due !== "asap" && t.due < now.date);
  if (o.scope === "asap" && prefs.colorMode !== "area") late = late.filter((t: any) => t.color === "red");
  if (!force) {
    if (o.repeat === "daily") { if (!(await once(user, "overdue", now.date))) return; }
    else { const fresh = []; for (const t of late) if (await once(user, "overdue-task", t.id)) fresh.push(t); late = fresh; }
  }
  if (!late.length) { if (force) await sendTo(subs, {title: "Nothing overdue", body: "You're all caught up.", url: "./"}); return; }
  const names = late.slice(0, 3).map((t: any) => t.title).join(", ") + (late.length > 3 ? ` +${late.length - 3} more` : "");
  await sendTo(subs, {title: late.length === 1 ? "1 task is overdue" : `${late.length} tasks are overdue`, body: names, url: "./", tag: "overdue"});
}

// put a message from the assistant into the person's chat (it syncs to their devices)
async function chatSay(user: string, text: string, options: string[], extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID(), at = Date.now();
  await db.from("chat_messages").insert({user_id: user, id, at, data: {id, role: "ai", text, options, at, ...extra}});
}

// Ask Gemini to sort task titles into short life areas ("finances", "school", "cleaning"...).
async function gemini(prompt: string): Promise<any> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) return null;
  for (const model of ["gemini-3.5-flash-lite", "gemini-3.5-flash"]) {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {method: "POST",
      headers: {"x-goog-api-key": key, "Content-Type": "application/json"}, body: JSON.stringify({model, input: prompt, store: false})});
    if (!r.ok) continue;
    const d = await r.json();
    const out = (d.steps || []).filter((x: any) => x.type === "model_output").flatMap((x: any) => x.content || []).map((c: any) => c.text || "").join("");
    try { const m = out.match(/[\[{][\s\S]*[\]}]/); return m ? JSON.parse(m[0]) : null; } catch { return null; }
  }
  return null;
}

// Once a day: look at what the person finished recently and note lasting strengths, habits and experience.
async function learnFromWork(user: string, tz: string) {
  const today = localNow(tz).date;
  if (!(await once(user, "learn", today))) return;
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", user).maybeSingle();
  if (prof?.data?.optOut) return; // AI profile turned off
  const profile = prof?.data || {}, since = profile.learnedAt || Date.now() - 30 * 864e5;
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const done = (rows || []).map(r => r.data).filter((t: any) => t.doneAt && t.doneAt > since && t.status !== "open").slice(-80);
  if (done.length < 2) return; // wait until there are a couple to go on
  const fmtDay = (ms: number) => new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date(ms));
  const lines = done.map((t: any) => {
    const day = fmtDay(t.doneAt), timing = !t.due || t.due === "asap" ? "" : day > t.due ? "late" : day < t.due ? "early" : "on time";
    const took = Math.max(0, Math.round((t.doneAt - (t.created || t.doneAt)) / 864e5));
    return `- ${t.title}${timing ? ` (${timing})` : ""}, took ${took} day${took === 1 ? "" : "s"}${t.subtasks?.length ? `, ${t.subtasks.filter((s: any) => s.done).length}/${t.subtasks.length} steps done` : ""}`;
  }).join("\n");
  const facts: string[] = (profile.facts || []).map((f: any) => f.text);
  const got = await gemini(`You keep a short profile of a person so a task assistant can help them better.
Here is what they finished recently:
${lines}
Already known about them:
${facts.map(f => "- " + f).join("\n") || "(nothing yet)"}
Write 0-3 NEW lasting facts the assistant should remember: skills or experience they clearly have, habits (what they
finish quickly or on time), and what they tend to do well. Only what the list clearly supports; nothing about health,
money amounts or other private details; no duplicates of what is already known. Third person, under 12 words each.
Reply with a JSON array of strings only, e.g. ["Usually finishes workouts on time"].`);
  const learned = (Array.isArray(got) ? got : []).map((x: any) => String(x).trim().slice(0, 100))
    .filter((x: string) => x && !facts.some(f => f.toLowerCase() === x.toLowerCase())).slice(0, 3);
  const next = [...(profile.facts || []), ...learned.map(text => ({id: crypto.randomUUID(), text, at: Date.now(), from: "work"}))].slice(-60);
  await db.from("profiles").upsert({user_id: user, data: {...profile, facts: next, learnedAt: Date.now()}});
}

// Daily: rewrite the profile so it gets sharper over time instead of longer. Related facts are merged
// into one more insightful fact that keeps the useful specifics; duplicates and outdated facts go.
async function refineProfile(user: string) {
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", user).maybeSingle();
  if (prof?.data?.optOut) return; // AI profile turned off
  const profile = prof?.data || {}, facts: any[] = profile.facts || [];
  const newSince = facts.filter(f => f.at > (profile.refinedAt || 0)).length;
  if (facts.length < 8 || !newSince) return; // nothing worth reworking yet
  const got = await gemini(`Here is what a task assistant has noted about a person, oldest first:
${facts.map(f => "- " + f.text).join("\n")}

Rewrite it into a sharper profile:
- Merge related notes into one more insightful statement that keeps the useful specifics. Example: "Late on personal
  project tasks" + "Late on house cleaning tasks" + "On time for meetings" becomes
  "Puts off personal projects and cleaning, but reliable with commitments to other people".
- Drop duplicates and anything a newer note contradicts (newer wins).
- Keep skills, tools and experience levels as their own short notes.
- Do not invent anything not supported by the notes. Third person, under 18 words each, 25 notes at most.
Reply with a JSON array of strings only.`);
  if (!Array.isArray(got)) return;
  const refined = got.map((x: any) => String(x).trim().slice(0, 140)).filter(Boolean).slice(0, 25);
  if (refined.length < Math.min(3, facts.length)) return; // looks wrong: keep what we had
  const now = Date.now();
  const next = refined.map(text => { const same = facts.find(f => f.text.toLowerCase() === text.toLowerCase()); return same || {id: crypto.randomUUID(), text, at: now, from: "refined"}; });
  await db.from("profiles").upsert({user_id: user, data: {...profile, facts: next, refinedAt: now}});
}

async function labelTitles(items: {id: string; title: string; cat?: string}[], known: string[]): Promise<Record<string, string>> {
  if (!items.length) return {};
  const o = await gemini(`Sort each to-do item into a short life area: 1-2 lowercase words that would fit the sentence
"I've noticed you're behind on your ___" (e.g. finances, school, health, cleaning, emails, car, family, work projects).
Reuse one of these existing labels whenever it fits: ${known.join(", ") || "(none yet)"}.
Items:
${items.map(i => `${i.id}: ${i.title}${i.cat ? ` (category: ${CAT_NAMES[i.cat] || i.cat})` : ""}`).join("\n")}
Reply with JSON only: {"<id>": "<label>", ...}`);
  if (!o || Array.isArray(o)) return {};
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v).toLowerCase().trim().slice(0, 30)]).filter(([, v]) => v));
}

// Which areas of life keep finishing late (tasks due in the last 60 days). The AI reads each task's
// title to work out its area, so categories are optional. Saved to the profile so the assistant takes
// more care with those areas, and used for check-ins.
async function struggles(user: string, tz: string) {
  const now = localNow(tz), since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", user).maybeSingle();
  if (prof?.data?.optOut) return {late: {}, profile: prof.data}; // AI profile turned off: no pattern tracking
  const profile = prof?.data || {}, kinds: Record<string, string> = profile.kinds || {};
  const lateTasks = (rows || []).map(r => r.data).filter((t: any) => {
    if (!t.due || t.due === "asap" || t.due < since) return false;
    const doneDay = t.doneAt ? new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date(t.doneAt)) : null;
    return t.status === "open" ? t.due < now.date : !!doneDay && doneDay > t.due;
  });
  const unlabeled = lateTasks.filter((t: any) => !kinds[t.id]).slice(0, 100);
  if (unlabeled.length) Object.assign(kinds, await labelTitles(unlabeled.map((t: any) => ({id: t.id, title: t.title, cat: t.cat})), [...new Set(Object.values(kinds))]));
  const late: Record<string, string[]> = {};
  lateTasks.forEach((t: any) => { const k = kinds[t.id] || (t.cat && CAT_NAMES[t.cat]); if (k) (late[k] = late[k] || []).push(t.title); });
  const counts = Object.fromEntries(Object.entries(late).map(([c, l]) => [c, l.length]));
  const keep = Object.fromEntries(Object.entries(kinds).slice(-500));
  await db.from("profiles").upsert({user_id: user, data: {...profile, kinds: keep, struggles: counts}});
  return {late, profile};
}

async function checkins(user: string, subs: Sub[], force = false) {
  const tz = subs[0].tz || "UTC", now = localNow(tz);
  if (!force && (now.minutes < 10 * 60 || now.minutes >= 20 * 60)) return; // daytime only
  const {late, profile} = await struggles(user, tz);
  const week = `${now.date.slice(0, 4)}-w${Math.floor((Date.parse(now.date) - Date.parse(now.date.slice(0, 4) + "-01-01")) / (7 * 864e5))}`;
  for (const [cat, titles] of Object.entries(late)) {
    if (!force && titles.length < 3) continue;
    const declined = profile.help?.[cat]?.declined || 0;
    if (!force && Date.now() - declined < 14 * 864e5) continue; // they said not now: wait 2 weeks before asking about this again
    if (!force && !(await once(user, "checkin", `${cat}:${week}`))) continue;
    const text = `Hey, I've noticed you're behind on your ${cat}. Want me to help?`;
    await chatSay(user, text, ["Yes, help me", "Not now"], {checkin: cat});
    await sendTo(subs, {title: "Worldly", body: text, url: "./?chat=1", tag: "checkin-" + cat});
    return; // one check-in at a time
  }
  if (force){ // nothing actually late: send a sample so the look can be checked
    const text = "Hey, I've noticed you're behind on your finances. Want me to help?";
    await chatSay(user, text, ["Yes, help me", "Not now"], {checkin: "finances"});
    await sendTo(subs, {title: "Worldly", body: text, url: "./?chat=1", tag: "checkin-test"});
  }
}

async function weekly(user: string, subs: Sub[], force = false, prefs: any = DEFAULTS) {
  const now = localNow(subs[0].tz || "UTC"), at = mins(prefs.weeklyTime || "15:00");
  if (!force && (now.weekday !== (prefs.weeklyDay ?? 0) || now.minutes < at || now.minutes >= at + 15)) return; // their chosen day and time
  if (!force && !(await once(user, "weekly", now.date))) return;
  // build the schedule now and put it in their Inbox, then let them know it's there
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/plan`, {method: "POST",
    headers: {"Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET")!}, body: JSON.stringify({user, mode: "new"})});
  if (!r.ok) { console.error("plan failed", await r.text()); return; }
  await sendTo(subs, {title: "Weekly Schedule", body: "Your week is ready.", url: "./?inbox=1", tag: "weekly"});
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: cors});
  // signed-in user asking for a test
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {headers: {Authorization: req.headers.get("Authorization") || "", apikey: req.headers.get("apikey") || ""}});
    if (!who.ok) return json({error: "signin"}, 401);
    const me = await who.json(), user = me.id;
    const {data: subs} = await db.from("push_subs").select("*").eq("user_id", user);
    if (!subs?.length) return json({sent: 0});
    await new Promise(r => setTimeout(r, 5000)); // tests wait 5 s so you can switch apps (Macs don't pop up notifications for the app you're in)
    // TEMPORARY: lets Jonah fire each kind of notification on demand. Remove when done testing.
    const kind = (await req.clone().json().catch(() => ({}))).kind;
    if (kind && me.email === "jonah.lozevski@gmail.com") {
      lastErrors.length = 0;
      if (kind === "digest") await digest(user, subs, DEFAULTS, true);
      if (kind === "weekly") await weekly(user, subs, true);
      if (kind === "checkin") await checkins(user, subs, true);
      if (kind === "overdue") await overdue(user, subs, {}, true);
      return json({sent: subs.length - lastErrors.length, errors: lastErrors});
    }
    const sent = await sendTo(subs, {title: "Worldly", body: "Notifications are working.", url: "./"});
    return json({sent, devices: subs.length, errors: lastErrors});
  }
  // admin check: send a test to every device and report what happened
  const body = await req.json().catch(() => ({}));
  if (body.mode === "diagnose") {
    const {data: subs} = await db.from("push_subs").select("*");
    const sent = await sendTo(subs || [], {title: "Worldly", body: "Test notification", url: "./"});
    return json({sent, devices: (subs || []).length, errors: lastErrors});
  }
  // scheduled run
  const {data: all, error: subErr} = await db.from("push_subs").select("*");
  if (subErr) return json({error: subErr.message, keyKind: (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "none").slice(0, 8)}, 500);
  const byUser = new Map<string, Sub[]>();
  (all || []).forEach((s: Sub) => byUser.set(s.user_id, [...(byUser.get(s.user_id) || []), s]));
  const {data: settings} = await db.from("user_settings").select("user_id,data").in("user_id", [...byUser.keys()]);
  const prefsOf = (u: string): any => { const d = (settings || []).find((x: any) => x.user_id === u)?.data || {}; return {...DEFAULTS, ...(d.notify || {}), colorMode: d.colorMode}; };
  // learning and pattern tracking happen for everyone who has tasks
  const {data: owners} = await db.rpc("task_owners");
  const tzOf = (u: string) => (byUser.get(u) || [])[0]?.tz || "America/New_York";
  for (const o of owners || []) {
    const u = o.user_id;
    try { await learnFromWork(u, tzOf(u)); } catch (e) { console.error("learn", u, e); }
    try { if (await once(u, "refine", localNow(tzOf(u)).date)) await refineProfile(u); } catch (e) { console.error("refine", u, e); }
    if (!byUser.has(u)) { try { if (await once(u, "struggles", localNow(tzOf(u)).date)) await struggles(u, tzOf(u)); } catch (e) { console.error("struggles", u, e); } }
  }
  for (const [user, subs] of byUser) {
    const prefs = prefsOf(user);
    if (+prefs.snoozeUntil > Date.now()) continue; // snoozed
    if (quietNow(prefs, localNow(subs[0].tz || "UTC").minutes)) continue; // quiet hours
    try { if (prefs.digest) await digest(user, subs, prefs); } catch (e) { console.error("digest", user, e); }
    try { if (prefs.weekly) await weekly(user, subs, false, prefs); } catch (e) { console.error("weekly", user, e); }
    try { if (prefs.checkins) await checkins(user, subs); } catch (e) { console.error("checkins", user, e); }
    try { if ((prefs.overdue || DEFAULTS.overdue).on !== false) await overdue(user, subs, prefs); } catch (e) { console.error("overdue", user, e); }
  }
  return json({users: byUser.size});
});
