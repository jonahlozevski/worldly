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
  quiet: {on: false, start: "22:00", end: "08:00"}, snoozeUntil: 0, overdue: {on: true, repeat: "once", scope: "all", time: "17:00"}, repeatSuggest: "due"};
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
  const both = [...late, ...today], names = both.slice(0, 3).map((t: any) => t.title).join(", ") + (both.length > 3 ? ` +${both.length - 3} more` : "");
  const title = today.length ? `${today.length} task${today.length === 1 ? "" : "s"} for today${late.length ? `, ${late.length} overdue` : ""}` : `${late.length} task${late.length === 1 ? " is" : "s are"} overdue`;
  await sendTo(subs, {title, body: names, url: "./"});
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

// Repeating tasks: a finished task with repeat.next gets a fresh open copy on the board a week before
// that date (half the gap for short repeats). The copy's id is fixed (<id>~<date>), so it's made only once,
// and if they delete it, it stays deleted.
function addInterval(iso: string, rp: any) {
  const d = new Date(iso + "T12:00:00Z"), n = +rp.n;
  if (rp.unit === "day") d.setUTCDate(d.getUTCDate() + n);
  if (rp.unit === "week") d.setUTCDate(d.getUTCDate() + 7 * n);
  if (rp.unit === "month") { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); }
  if (rp.unit === "year") d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
}
const leadDays = (rp: any) => Math.min(7, Math.floor(+rp.n * ({day: 1, week: 7, month: 30, year: 365} as any)[rp.unit] / 2));
const minusDays = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
async function spawnRepeats(user: string, tz: string, prefs: any) {
  const today = localNow(tz).date;
  const {data: rows} = await db.from("tasks").select("id,data").eq("user_id", user).eq("deleted", false);
  const due = (rows || []).map(r => r.data).filter((t: any) => t.repeat?.next && t.status !== "open"
    && minusDays(t.repeat.next, leadDays(t.repeat)) <= today);
  for (const t of due) {
    const id = `${String(t.id).split("~")[0]}~${t.repeat.next}`;
    const copy = {id, title: t.title, workspace: t.workspace, color: t.color, status: "open", created: Date.now(), due: t.repeat.next, cat: t.cat || "",
      notes: t.notes || "", subtasks: (t.subtasks || []).map((s: any) => ({id: crypto.randomUUID(), text: s.text, done: false})), images: [],
      repeat: {n: t.repeat.n, unit: t.repeat.unit, lead: null, next: ""}, repeatOf: t.id};
    // ignoreDuplicates: a copy that exists (even one they deleted) is left alone
    await db.from("tasks").upsert({user_id: user, id, data: copy, deleted: false, modified: Date.now()}, {onConflict: "user_id,id", ignoreDuplicates: true});
  }
}
async function repeatPush(user: string, subs: Sub[]) {
  // one notification per repeating task that came back (it's on the board by now)
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const back = (rows || []).map(r => r.data).filter((t: any) => t.repeatOf && t.status === "open");
  for (const t of back) {
    if (!(await once(user, "repeat", t.id))) continue;
    const day = new Date(t.due + "T12:00:00Z").toLocaleDateString("en-US", {month: "short", day: "numeric", timeZone: "UTC"});
    await sendTo(subs, {title: t.title, body: `Back on your board, due ${day}.`, url: "./", tag: "repeat-" + t.id});
  }
  // one notification per new suggestion in the Inbox
  const {data: sug} = await db.from("inbox").select("id,data").eq("user_id", user).eq("kind", "repeat").eq("status", "new");
  for (const s of sug || []) {
    if (!(await once(user, "repeat-suggest", s.id))) continue;
    await sendTo(subs, {title: s.data?.title || "Recurring task", body: "You have a new recurring task suggestion.", url: "./?inbox=1", tag: "repeat-suggest"});
  }
}

// The assistant spots finished tasks that normally recur (oil change, dentist, haircut…) and asks in the Inbox
// whether to put the next one on the board: "due" = when it's due again (default), "done" = right after finishing.
const DAY = 864e5;
async function suggestRepeats(user: string, tz: string, prefs: any) {
  const mode = prefs.repeatSuggest || "due"; if (mode === "off") return;
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", user).maybeSingle();
  if (prof?.data?.optOut) return; // AI turned off
  const profile = prof?.data || {}, recurs: Record<string, any> = profile.recurs || {};
  const {data: rows} = await db.from("tasks").select("data").eq("user_id", user).eq("deleted", false);
  const all = (rows || []).map(r => r.data), key = (s: string) => String(s || "").trim().toLowerCase();
  const openTitles = new Set(all.filter((t: any) => t.status === "open").map((t: any) => key(t.title)));
  const repeating = new Set(all.filter((t: any) => t.repeat).map((t: any) => key(t.title)));
  // the latest finished copy of each title that isn't already repeating or back on the board
  const latest = new Map<string, any>();
  for (const t of all) {
    if (!t.doneAt || t.status === "open" || t.repeat || Date.now() - t.doneAt > 400 * DAY) continue;
    const k = key(t.title); if (openTitles.has(k) || repeating.has(k)) continue;
    if (!latest.has(k) || latest.get(k).doneAt < t.doneAt) latest.set(k, t);
  }
  let cands = [...latest.values()];
  if (mode === "done") cands = cands.filter(t => Date.now() - t.doneAt < 3 * DAY);
  if (!cands.length) return;
  const unknown = cands.filter(t => !(t.id in recurs)).slice(0, 40);
  if (unknown.length) {
    const got = await gemini(`For each finished to-do item, say whether people normally have to do it again on a regular schedule
(oil change, dentist checkup, haircut, replacing a filter, renewing a license, a yearly bill). One-off things (returning a
package, replying to an email, buying a gift, a project) are no. Items:
${unknown.map((t: any) => `${t.id}: ${t.title}`).join("\n")}
Also pick the category that fits best: home, car, family, money, shopping, package, message, computer, gaming, gym, project, art (or "" if none fits).
Reply with JSON only: {"<id>": {"n": <number>, "unit": "day|week|month|year", "cat": "<category>"} or null, ...} using the usual interval.`);
    for (const t of unknown) {
      const v = got && !Array.isArray(got) ? got[t.id] : undefined;
      recurs[t.id] = v && ["day", "week", "month", "year"].includes(v.unit) && +v.n >= 1 && +v.n <= 400 ? {n: Math.round(+v.n), unit: v.unit, cat: CAT_NAMES[v.cat] ? v.cat : ""} : 0;
    }
    const keep = Object.fromEntries(Object.entries(recurs).slice(-500));
    await db.from("profiles").upsert({user_id: user, data: {...profile, recurs: keep}});
  }
  const today = localNow(tz).date, fmt = (ms: number) => new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date(ms));
  for (const t of cands) {
    const rp = recurs[t.id]; if (!rp) continue;
    const last = fmt(t.doneAt), due = addInterval(last, rp);
    if (mode === "due" && (minusDays(due, leadDays(rp)) > today || due < minusDays(today, 30))) continue; // not yet, or long gone
    // a fixed id: one suggestion per finished task, and a dismissed one stays dismissed
    await db.from("inbox").upsert({user_id: user, id: `repeat-${t.id}`, kind: "repeat", status: "new",
      data: {taskId: t.id, title: t.title, workspace: t.workspace, color: t.color, cat: t.cat || rp.cat || "", n: rp.n, unit: rp.unit, last, due, mode}}, {onConflict: "user_id,id", ignoreDuplicates: true});
  }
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
    await sendTo(subs, {title: "Need help?", body: text, url: "./?chat=1", tag: "checkin-" + cat});
    return true; // one check-in at a time
  }
  if (force){ // nothing actually late: send a sample so the look can be checked
    const text = "Hey, I've noticed you're behind on your finances. Want me to help?";
    await chatSay(user, text, ["Yes, help me", "Not now"], {checkin: "finances"});
    await sendTo(subs, {title: "Need help?", body: text, url: "./?chat=1", tag: "checkin-test"});
  }
}

// Board check-ins: a whole board (Life / Work / Art) has stalled. Much rarer than the other check-ins:
// - the board has 3+ open tasks that are 3+ weeks old, and nothing on it was finished in the last 4 weeks
// - only on weekends, daytime, and only if no other check-in went out today
// - at most once a month per board and once every 2 weeks overall; 2 months of quiet after "Not now"
const BOARD_KEYS = ["home", "work", "business"], DEF_NAMES: Record<string, string> = {home: "Life", work: "Work", business: "Art"};
async function boardCheckins(user: string, subs: Sub[], force = false) {
  const tz = subs[0].tz || "UTC", now = localNow(tz);
  if (!force && (now.minutes < 10 * 60 || now.minutes >= 20 * 60 || ![0, 6].includes(now.weekday))) return;
  const [{data: rows}, {data: set}, {data: prof}] = await Promise.all([
    db.from("tasks").select("data").eq("user_id", user).eq("deleted", false),
    db.from("user_settings").select("data").eq("user_id", user).maybeSingle(),
    db.from("profiles").select("data").eq("user_id", user).maybeSingle()]);
  if (prof?.data?.optOut && !force) return;
  const names = {...DEF_NAMES, ...(set?.data?.names || {})}, hidden = set?.data?.hidden || {}, help = prof?.data?.help || {};
  const all = (rows || []).map(r => r.data), DAY = 864e5, t0 = Date.now();
  const stalled = BOARD_KEYS.filter(b => !hidden[b]).find(b => {
    const mine = all.filter((t: any) => t.workspace === b);
    const old = mine.filter((t: any) => t.status === "open" && (t.created || t0) < t0 - 21 * DAY);
    const recent = mine.filter((t: any) => t.doneAt && t.doneAt > t0 - 28 * DAY);
    return old.length >= 3 && !recent.length && t0 - (help["board:" + b]?.declined || 0) > 60 * DAY;
  });
  const b = stalled || (force ? "business" : null); if (!b) return;
  if (!force) {
    const month = now.date.slice(0, 7), fortnight = Math.floor(Date.parse(now.date) / (14 * DAY));
    if (!(await once(user, "boardcheck", `${b}:${month}`))) return;
    if (!(await once(user, "boardcheck-any", String(fortnight)))) return;
  }
  const text = `Nothing on your ${names[b] || DEF_NAMES[b]} board has been finished in a few weeks. Want help getting it moving?`;
  await chatSay(user, text, ["Yes, help me", "Not now"], {checkin: "board:" + b, board: b});
  await sendTo(subs, {title: "Need help?", body: text, url: "./?chat=1", tag: "boardcheck-" + b});
}

async function weekly(user: string, subs: Sub[], force = false, prefs: any = DEFAULTS) {
  const now = localNow(subs[0].tz || "UTC"), at = mins(prefs.weeklyTime || "15:00");
  if (!force && (now.weekday !== (prefs.weeklyDay ?? 0) || now.minutes < at || now.minutes >= at + 15)) return; // their chosen day and time
  if (!force && !(await once(user, "weekly", now.date))) return;
  // build the schedule now and put it in their Inbox, then let them know it's there
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/plan`, {method: "POST",
    headers: {"Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET")!}, body: JSON.stringify({user, mode: "new"})});
  if (!r.ok) { console.error("plan failed", await r.text()); return; }
  await sendTo(subs, {title: "Weekly Schedule", body: "Review your new weekly schedule.", url: "./?inbox=1", tag: "weekly"});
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
      if (kind === "boardcheck") await boardCheckins(user, subs, true);
      if (kind === "repeatback") {
        const due = new Date(Date.now() + 7 * 864e5).toLocaleDateString("en-US", {month: "short", day: "numeric"});
        await sendTo(subs, {title: "Oil change", body: `Back on your board, due ${due}.`, url: "./", tag: "repeat-test"});
      }
      if (kind === "repeat") { // a sample recurring-task suggestion in the Inbox, plus its push
        const last = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10), due = new Date().toISOString().slice(0, 10);
        await db.from("inbox").insert({user_id: user, id: `repeat-test-${Date.now()}`, kind: "repeat", status: "new",
          data: {taskId: "", title: "Oil change", workspace: "home", color: "yellow", cat: "car", n: 6, unit: "month", last, due, mode: "due"}});
        await sendTo(subs, {title: "Oil change", body: "You have a new recurring task suggestion.", url: "./?inbox=1", tag: "repeat-suggest"});
      }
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
  const {data: owners} = await db.rpc("task_owners");
  const {data: settings} = await db.from("user_settings").select("user_id,data").in("user_id", [...new Set([...byUser.keys(), ...(owners || []).map((o: any) => o.user_id)])]);
  const prefsOf = (u: string): any => { const d = (settings || []).find((x: any) => x.user_id === u)?.data || {}; return {...DEFAULTS, ...(d.notify || {}), colorMode: d.colorMode}; };
  // learning, pattern tracking and repeating tasks happen for everyone who has tasks
  const tzOf = (u: string) => (byUser.get(u) || [])[0]?.tz || "America/New_York";
  for (const o of owners || []) {
    const u = o.user_id;
    try { await spawnRepeats(u, tzOf(u), prefsOf(u)); } catch (e) { console.error("repeat", u, e); }
    try { await suggestRepeats(u, tzOf(u), prefsOf(u)); } catch (e) { console.error("repeat suggest", u, e); }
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
    try { if (prefs.checkins && !(await checkins(user, subs))) await boardCheckins(user, subs); } catch (e) { console.error("checkins", user, e); }
    try { if ((prefs.overdue || DEFAULTS.overdue).on !== false) await overdue(user, subs, prefs); } catch (e) { console.error("overdue", user, e); }
    try { await repeatPush(user, subs); } catch (e) { console.error("repeat push", user, e); }
  }
  return json({users: byUser.size});
});
