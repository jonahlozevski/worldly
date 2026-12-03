// Worldly weekly schedule. Builds next week's plan from a person's open tasks, their planning rules
// and what the assistant knows about them, and keeps it in their Inbox.
//  - Scheduler (x-cron-secret) or a signed-in user: {mode: "new"}            -> fresh schedule
//  - Signed-in user: {mode: "refine", id, feedback}                            -> updated schedule
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth: {persistSession: false}});
const cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS"};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), {status, headers: {...cors, "Content-Type": "application/json"}});
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

async function gemini(prompt: string): Promise<any> {
  const key = Deno.env.get("GEMINI_API_KEY");
  for (const model of ["gemini-3.5-flash", "gemini-3.5-flash-lite"]) {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {method: "POST",
      headers: {"x-goog-api-key": key!, "Content-Type": "application/json"}, body: JSON.stringify({model, input: prompt, store: false})});
    if (!r.ok) continue;
    const d = await r.json();
    const out = (d.steps || []).filter((x: any) => x.type === "model_output").flatMap((x: any) => x.content || []).map((c: any) => c.text || "").join("");
    try { const m = out.match(/\{[\s\S]*\}/); if (m) return JSON.parse(m[0]); } catch { /* try next */ }
  }
  return null;
}
function daysFrom(tz: string, startOffset: number, n: number) { // n days starting today + startOffset
  const today = new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date());
  const d = new Date(today + "T12:00:00Z");
  return [...Array(n)].map((_, i) => new Date(d.getTime() + (startOffset + i) * 864e5).toISOString().slice(0, 10));
}
function weekFrom(tz: string) { // the coming Monday..Sunday in the person's time zone
  const today = new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date());
  const d = new Date(today + "T12:00:00Z"), dow = d.getUTCDay(); // 0 = Sunday
  const toMon = dow === 0 ? 1 : 8 - dow;
  return DAYS.map((_, i) => new Date(d.getTime() + (toMon + i) * 864e5).toISOString().slice(0, 10));
}

async function build(user: string, prev: any, feedback: string, span?: {days: number, start: number}) {
  const [{data: rows}, {data: prof}, {data: set}, {data: subs}] = await Promise.all([
    db.from("tasks").select("data").eq("user_id", user).eq("deleted", false),
    db.from("profiles").select("data").eq("user_id", user).maybeSingle(),
    db.from("user_settings").select("data").eq("user_id", user).maybeSingle(),
    db.from("push_subs").select("tz").eq("user_id", user).limit(1),
  ]);
  const tz = subs?.[0]?.tz || "America/Phoenix";
  const dates: string[] = prev?.dates || (span ? daysFrom(tz, span.start, span.days) : weekFrom(tz));
  const wd = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", {weekday: "short", timeZone: "UTC"});
  const labels = set?.data?.labels?.home || {red: "ASAP", yellow: "This week", green: "Whenever", blue: "TBD"};
  const area = set?.data?.colorMode === "area"; // colors mean life areas (e.g. Work/Life/Art), not urgency
  const names = set?.data?.names || {home: "Life", work: "Work", business: "Art"};
  const hidden = set?.data?.hidden || {};
  const tasks = (rows || []).map(r => r.data).filter((t: any) => t.status === "open" && !hidden[t.workspace]);
  const optedOut = !!prof?.data?.optOut;
  const profile = optedOut ? {} : (prof?.data || {}), rules: string[] = (profile as any).rules || [], facts = ((profile as any).facts || []).map((f: any) => f.text);
  const today = new Intl.DateTimeFormat("en-CA", {timeZone: tz}).format(new Date());
  const list = tasks.map((t: any) => `${t.id} | ${t.title} | ${labels[t.color] || t.color} | ${names[t.workspace] || ""}${t.due ? ` | due ${t.due}` : ""}${t.subtasks?.length ? ` | ${t.subtasks.length} steps` : ""}`).join("\n");
  const prevPlan = prev?.days ? dates.map((iso, i) => `${iso}: ${(prev.days[iso] || prev.days[DAYS[i]] || []).map((x: any) => x.id ? (tasks.find((t: any) => t.id === x.id)?.title || x.id) : "+" + x.suggest).join(", ") || "-"}`).join("\n") : "";
  const got = await gemini(`You plan the coming days for someone using a task board. Today is ${today}. Plan ${dates.length} days: ${wd(dates[0])} ${dates[0]} to ${wd(dates[dates.length - 1])} ${dates[dates.length - 1]}.
${area ? `Colors are life areas, NOT priorities: ${labels.red}, ${labels.yellow}, ${labels.green}, ${labels.blue}. Every area is equally important; never rank a task higher because of its color.
Judge urgency only from due dates (a due of ASAP is the most urgent), overdue status and their rules. Keep a healthy mix of areas across the days.` : `Priority colors in order: ${labels.red} (most urgent), ${labels.yellow}, ${labels.green}, ${labels.blue} (undecided).`}

Their open tasks (id | title | ${area ? "area" : "priority"} | board | due | steps):
${list || "(none)"}

Their planning rules (always follow these):
${rules.map(r => "- " + r).join("\n") || "(none yet)"}
What else is known about them:
${facts.map((f: string) => "- " + f).join("\n") || "(nothing yet)"}
${prevPlan ? `\nThe schedule you proposed before:\n${prevPlan}` : ""}
${feedback ? `\nTheir feedback on it: "${feedback}"\nChange the plan to fit it. ${area ? `Colors are areas, so never change them ("priority" stays {}); if they want a task sooner or later, just move it.` : `If they ask for a task's priority to go up or down, set its new priority in "priority" using
one of: red (${labels.red}), yellow (${labels.yellow}), green (${labels.green}), blue (${labels.blue}), and schedule it to match.
Only change priorities they asked about.`} You cannot change due dates. Only add to "rules" a preference that will still apply in future
weeks (how many tasks a day, days off, how to mix priorities). A one-off request like skipping a task this week is not a rule.` : ""}

How to plan:
- Most urgent and overdue first, early in the week. Anything due this week goes on or before its due day.
- Spread work out; keep at least one light day per week unless their rules say otherwise. Over longer spans, leave
  later days lighter so there is room for new things; don't schedule every task just because there is space. Don't overload anyone: if there is more than fits, leave the least urgent tasks out.
- Each task at most once. Use only the ids above.
- Suggestions: only if something clearly missing would really help (e.g. a short block to break down a big overdue task). At most 2 per week, written as "+Short suggestion". Usually none.
${rules.length || feedback ? "- Do not ask a question: plan now using their rules." : "- If you truly cannot tell how much they can handle (more than 8 open tasks), do not plan: ask ONE short question with 2-4 tap options instead."}

Reply with JSON only:
{"question": null or {"text": "...", "options": ["..."]},
 "note": "ONE short sentence (under 22 words) on the thinking, e.g. 'Urgent bills first, a light Friday, and Leg day before the weekend.' Mention tasks as [[Exact title]]",
 "days": {${dates.map(iso => `"${iso}": []`).join(", ")}}  (each a list of "id" or "+Suggestion"),
 "priority": {"<task id>": "red|yellow|green|blue"}  (only tasks whose priority they asked to change; else {}),
 "rules": ["new lasting planning rules learned from their feedback, under 12 words each; empty if none"]}`);
  if (!got) throw new Error("ai");
  const ids = new Set(tasks.map((t: any) => t.id)), seen = new Set<string>();
  const days: Record<string, any[]> = {};
  dates.forEach((iso, i) => {
    const raw = got.days?.[iso] ?? got.days?.[DAYS[i]];
    days[iso] = (Array.isArray(raw) ? raw : []).map(String).map((x: string) => x.trim()).filter((x: string) => {
      if (x.startsWith("+")) return x.length > 1;
      if (!ids.has(x) || seen.has(x)) return false; seen.add(x); return true;
    }).map((x: string) => x.startsWith("+") ? {suggest: x.slice(1).trim().slice(0, 60)} : {id: x});
  });
  const q = got.question && got.question.text ? {text: String(got.question.text).slice(0, 200), options: (got.question.options || []).map(String).slice(0, 4)} : null;
  const newRules = (Array.isArray(got.rules) ? got.rules : []).map((r: any) => String(r).trim().slice(0, 100)).filter((r: string) => r && !rules.some(x => x.toLowerCase() === r.toLowerCase()));
  if (newRules.length && !optedOut) await db.from("profiles").upsert({user_id: user, data: {...profile, rules: [...rules, ...newRules].slice(-15)}});
  // make sure every task mentioned in the note shows as a colored task name
  let note = String(got.note || "").slice(0, 400);
  tasks.slice().sort((a: any, b: any) => b.title.length - a.title.length).forEach((t: any) => {
    const esc = t.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    note = note.replace(new RegExp(`(?<!\\[\\[)\\b${esc}\\b(?!\\]\\])`, "gi"), `[[${t.title}]]`);
  });
  // priority changes they asked for (kept from earlier refinements too); applied when they accept
  const prio: Record<string, string> = {...(prev?.priority || {})};
  if (!area) Object.entries(got.priority || {}).forEach(([id, c]) => { if (ids.has(id) && ["red", "yellow", "green", "blue"].includes(String(c))) prio[id] = String(c); });
  Object.keys(prio).forEach(id => { const t: any = tasks.find((x: any) => x.id === id); if (t && t.color === prio[id]) delete prio[id]; });
  return {dates, note, priority: prio, question: q && !seen.size ? q : null, days, history: [...(prev?.history || []), ...(feedback ? [feedback] : [])].slice(-10)};
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: cors});
  const body = await req.json().catch(() => ({}));
  let user = "";
  if (req.headers.get("x-cron-secret") === Deno.env.get("CRON_SECRET")) user = body.user;
  else {
    const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {headers: {Authorization: req.headers.get("Authorization") || "", apikey: req.headers.get("apikey") || ""}});
    if (!who.ok) return json({error: "signin"}, 401);
    user = (await who.json()).id;
  }
  if (!user) return json({error: "user"}, 400);
  try {
    if (body.mode === "span") { // asked for in chat: "help me plan the next 10 days"
      const n = Math.max(1, Math.min(31, Math.round(+body.days || 7))), start = body.start === "today" ? 0 : 1;
      const plan = await build(user, null, "", {days: n, start});
      const id = `plan-${plan.dates[0]}-${n}-${Date.now().toString(36)}`;
      // only the newest schedule asked for in chat is kept
      await db.from("inbox").update({status: "replaced"}).eq("user_id", user).eq("kind", "plan").eq("status", "new");
      await db.from("inbox").insert({user_id: user, id, kind: "plan", status: "new", data: plan});
      return json({id, data: plan});
    }
    if (body.mode === "refine") {
      const {data: item} = await db.from("inbox").select("data").eq("user_id", user).eq("id", body.id).maybeSingle();
      if (!item) return json({error: "missing"}, 404);
      const plan = await build(user, item.data, String(body.feedback || "").slice(0, 500));
      await db.from("inbox").update({data: plan, status: "new"}).eq("user_id", user).eq("id", body.id);
      return json({id: body.id, data: plan});
    }
    const plan = await build(user, null, "");
    const id = "week-" + plan.dates[0];
    await db.from("inbox").upsert({user_id: user, id, kind: "week", status: "new", data: plan}, {onConflict: "user_id,id"});
    return json({id, data: plan});
  } catch (e) {
    return json({error: "failed", detail: String((e as Error).message || e)}, 502);
  }
});
