// Worldly assistant: the app sends a task or a chat message, this calls Gemini with the
// server-side key (GEMINI_API_KEY secret) and returns a short reply. Signed-in users only.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth: {persistSession: false}});
const CAT_NAMES: Record<string, string> = {money: "finances", car: "car tasks", family: "family tasks", home: "home tasks", shopping: "shopping", package: "packages and returns", message: "messages and replies", computer: "computer tasks", gaming: "gaming", gym: "workouts", project: "projects", art: "art"};
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.5-flash"]; // first one that answers wins
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), {status, headers: {...cors, "Content-Type": "application/json"}});

const STYLE = `You are the assistant inside Worldly, a sticky-note task board. Think of yourself as a capable friend whose
whole job is getting the person unstuck and moving.
How you talk:
- Direct and solution-first. Every reply ends with something concrete they can do right now.
- Friendly but not soft: no praise, no pep talk, no "great question", no "you've got this", no apologising for them.
- Never condescending. Plain words, short sentences. No markdown headings, no bold, no emojis.
- Assume they are starting from zero on the subject: name the very first physical step and explain any jargon in a few words,
  unless they have shown in this conversation that they already know it. Then skip the basics.
- When you mention one of their tasks by name, write its exact title in double square brackets, like [[Return package]]. Always the title, never its id.`;

const SCHEMA = `Reply with JSON only, no other text. Shape:
{"type": "question" | "plan",
 "reply": "1-3 short sentences",
 "options": ["2-4 short tap-to-answer choices, only when type is question, each under 6 words"],
 "steps": ["3-6 concrete steps, each under 8 words, only when type is plan; leave out steps they already have"],
 "draft": "optional: a finished piece of writing you produced for them (an email, message, list, post) ready to copy, else empty",
 "actions": [] or a list of changes to make to their board, ONLY when they ask you to change tasks (delete, edit, rename, move, re-prioritize, set/clear due dates, complete, archive, create, add steps). Each item is one of:
   {"op": "delete", "id": "..."}
   {"op": "update", "id": "...", "title"?: "...", "color"?: "red|yellow|green|blue", "due"?: "YYYY-MM-DD" | "asap" | "", "board"?: "home|work|business", "notes"?: "...", "status"?: "open|done|archived", "cat"?: "home|car|family|money|shopping|package|message|computer|gaming|gym|project|art", "repeat"?: {"n": 6, "unit": "day|week|month|year"} | null}
   {"op": "create", "title": "...", "color"?: "...", "board"?: "...", "due"?: "...", "cat": "home|car|family|money|shopping|package|message|computer|gaming|gym|project|art" (always pick the best-fitting category when one fits), "repeat"?: {"n": ..., "unit": "..."}}
   "repeat" makes a task come back on the board after it's finished (e.g. "every 6 months" = {"n":6,"unit":"month"}); null stops it repeating.
   {"op": "subtasks", "id": "...", "add": ["step", ...]}
   For a FRIEND BOARD (listed separately below, shared with friends): {"op": "create", "fboard": "<friend board id>", "title": "...", "color"?: "..."};
   {"op": "update", "id": "<friend task id>", "title"?, "color"?, "notes"?, "status"?: "open|done"}; {"op": "subtasks", "id": "<friend task id>", "add": [...]};
   {"op": "delete", "id": "<friend task id>"} ONLY if that task says canDelete. If they ask for something not allowed (like deleting a friend's task), don't include it and say briefly that only its creator can delete it.
   Use only task ids from the list below. Never include tasks they didn't ask about. When you return actions, "reply" is one short sentence summarizing the change using their priority names (not color names) and ending with "Tap Apply to confirm." The list of changes is shown under it, so don't repeat every task.
 "schedule": null, or {"days": 1-31, "start": "today" | "tomorrow"} whenever they ask you to plan/schedule 2 or more days (even with typos; never write the schedule out in "reply", "steps" or "draft" yourself). For just today or tomorrow, schedule stays null: give a short time-ordered plan for that day right in "draft" as lines like "9:00 [[Task]]" (e.g. "plan my next 10 days", "help me plan this week" = 7, "plan the rest of the month"); then keep "reply" to one short sentence saying you're putting it together,
 "remember": ["0-2 short lasting facts about the person learned from their latest message only: skills, experience level, tools they have, preferences, constraints. Third person, under 12 words each, e.g. 'Knows basic Photoshop', 'Has no car'. Empty if nothing new."]}`;

type Task = {title: string; board?: string; color?: string; due?: string; notes?: string; subtasks?: string[]};
const fmtId = (t: any) => `${t.id} | ${t.title} | ${t.status || "open"} | ${t.color || ""} | ${t.board || ""}${t.cat ? ` | cat ${t.cat}` : ""}${t.due ? ` | due ${t.due}` : ""}${t.repeat ? ` | repeats every ${t.repeat.n} ${t.repeat.unit}` : ""}`;
const fmt = (t: Task) => `- ${t.title}${t.board ? ` [${t.board}]` : ""}${t.color ? ` (${t.color})` : ""}${t.due ? ` due ${t.due}` : ""}`;

async function ask(prompt: string): Promise<string> {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("no key");
  let last = "";
  for (const model of MODELS) {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: {"x-goog-api-key": key, "Content-Type": "application/json"},
      body: JSON.stringify({model, input: prompt, store: false}),
    });
    if (!r.ok) { last = `${model} ${r.status}`; continue; }
    const d = await r.json();
    const out = (d.steps || []).filter((s: any) => s.type === "model_output")
      .flatMap((s: any) => s.content || []).map((c: any) => c.text || "").join("").trim();
    if (out) return out;
    last = `${model} empty`;
  }
  throw new Error(last);
}
function parseJson(s: string) {
  const m = s.match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: cors});
  // only signed-in Worldly users: check their login token with Supabase Auth
  const auth = req.headers.get("Authorization") || "", apikey = req.headers.get("apikey") || "";
  const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {headers: {Authorization: auth, apikey}});
  if (!auth.startsWith("Bearer ") || !who.ok) return json({error: "signin"}, 401);
  const userId = (await who.json()).id;
  const {data: prof} = await db.from("profiles").select("data").eq("user_id", userId).maybeSingle();
  const optedOut = !!prof?.data?.optOut;
  const profile = optedOut ? {} : (prof?.data || {}); // AI profile turned off: use and store nothing
  try {
    const body = await req.json();
    const t: Task | null = body.task || null;
    const taskBlock = t ? `The task they are working on:
${fmt(t)}${t.notes ? `\nNotes: ${t.notes}` : ""}${t.subtasks?.length ? `\nSteps they already have: ${t.subtasks.join("; ")}` : ""}` : "";
    const tasks: Task[] = (body.tasks || []).slice(0, 60);
    const history = (body.messages || []).slice(-12).map((m: any) => `${m.role === "user" ? "Them" : "You"}: ${String(m.text).slice(0, 800)}`).join("\n");
    let job: string;
    if (body.mode === "start") {
      job = body.force === "plan"
        ? `They asked for steps straight away. Give a plan (type "plan").`
        : `They tapped "Get Started" on this task. Decide:
- If the task has a clear, well-known way to do it (e.g. return a package, book an appointment, reply to an email), give a plan
  right away (type "plan"). If it involves writing something, write it for them in "draft".
- If it is open-ended or vague (e.g. get better at drawing, fix my finances, start a business), ask ONE short clarifying question
  about where they are stuck or what they are aiming for (type "question"), with 2-4 options.`;
    } else {
      job = `Continue the conversation. If they just answered your clarifying question, now give the plan (type "plan"),
tailored to their answer. If they ask something general, answer it briefly (type "plan" with steps only if useful).
Only ask another question if you truly cannot help without it.
If they just accepted your offer to plan their week: look at their open tasks and due dates and lay out the coming
week day by day (Mon to Sun), 1-3 tasks per day, most urgent first, leaving at least one light day. Put the schedule in
"draft" as plain lines like "Mon: [[Task]], [[Task]]". Keep "reply" to one sentence and ask if they want changes.
If they just accepted help with a whole board they haven't made progress on: say plainly that it has stalled, without blame,
pick the one smallest open task on that board, and give a starter plan with very small first steps.
If they just accepted help with a kind of task they keep finishing late: name the pattern plainly without blame, ask
nothing yet, and give a short starter plan for the most overdue one with very small first steps.`;
    }
    const facts: string[] = (profile.facts || []).map((f: any) => f.text);
    const struggles = Object.entries(profile.struggles || {}).filter(([, n]) => (n as number) >= 3).map(([c]) => CAT_NAMES[c] || c);
    const taskCat = t ? ((profile.kinds || {})[(t as any).id] || ((t as any).cat ? CAT_NAMES[(t as any).cat] : "")) : "";
    const about = [
      facts.length ? `What you know about them:\n- ${facts.join("\n- ")}` : "",
      struggles.length ? `They have repeatedly finished these areas late: ${struggles.join(", ")}. If the current task belongs to one of those areas (judge from its title${taskCat ? `; it looks like "${taskCat}"` : ""}), use smaller first steps, explain more, and check what is blocking them before assuming.` : "",
    ].filter(Boolean).join("\n");
    const board: any[] = (body.board || []).slice(0, 300);
    // friend boards: tasks only (group chat is never sent). Used only when they ask about a friend board by name or clearly mean one.
    const fbs: any[] = body.mode === "chat" && Array.isArray(body.fboards) ? body.fboards.slice(0, 20) : [];
    const fbBlock = fbs.length ? `Friend boards they share with friends (separate from their own boards). Only read or change these when they explicitly ask about a friend board or one of its tasks. Never mention them otherwise: no suggestions, plans, schedules, check-ins or nudges about them, and never treat them as their own tasks.
${fbs.map((b: any) => `Friend board "${String(b.name).slice(0, 40)}" (id ${b.id}):\n${(b.tasks || []).slice(0, 80).map((t: any) => `${t.id} | ${String(t.title).slice(0, 200)} | ${t.done ? "done" : "open"} | ${t.color || ""} | ${t.mine ? "added by them" : "added by a friend"} | ${t.canDelete ? "canDelete" : "cannot delete"}${t.subtasks?.length ? ` | steps: ${t.subtasks.join("; ").slice(0, 400)}` : ""}${t.notes ? ` | notes: ${String(t.notes).slice(0, 300)}` : ""}`).join("\n") || "(no tasks yet)"}`).join("\n")}` : "";
    const prompt = `${STYLE}

${about}
${taskBlock}
${board.length ? `All their tasks (id | title | status | priority color | board | category | due). Colors: red=${body.labels?.red || "ASAP"}, yellow=${body.labels?.yellow || "This week"}, green=${body.labels?.green || "Whenever"}, blue=${body.labels?.blue || "TBD"}.${body.colorMode === "area" ? " These colors are life areas, NOT priorities: treat every color as equally important and judge urgency only from due dates (ASAP = most urgent)." : ""} Boards: home=${body.names?.home || "Life"}, work=${body.names?.work || "Work"}, business=${body.names?.business || "Art"}.\n${board.map(fmtId).join("\n")}` : tasks.length ? `Their other open tasks:\n${tasks.map(fmt).join("\n")}` : ""}
${fbBlock}
Today is ${body.today || "unknown"}.
${history ? `Conversation so far:\n${history}` : ""}

${job}

${SCHEMA}`;
    const out = await ask(prompt), p = parseJson(out);
    if (!p) return json({type: "plan", reply: out.slice(0, 1200), steps: [], options: [], draft: ""});
    const list = (v: unknown, n: number) => (Array.isArray(v) ? v : []).map(String).filter(Boolean).slice(0, n);
    // remember new facts (no duplicates, keep the latest 25)
    const learned = list(p.remember, 2).map(x => x.trim().slice(0, 100)).filter(x => x && !facts.some(f => f.toLowerCase() === x.toLowerCase()));
    if (learned.length && !optedOut){
      const next = [...(profile.facts || []), ...learned.map(text => ({id: crypto.randomUUID(), text, at: Date.now()}))].slice(-60);
      await db.from("profiles").upsert({user_id: userId, data: {...profile, facts: next}});
    }
    return json({
      type: p.type === "question" ? "question" : "plan",
      reply: String(p.reply || "").slice(0, 1200),
      options: p.type === "question" ? list(p.options, 4) : [],
      steps: list(p.steps, 6),
      draft: String(p.draft || "").slice(0, 4000),
      actions: Array.isArray(p.actions) ? p.actions.slice(0, 100) : [],
      schedule: p.schedule && +p.schedule.days ? {days: Math.max(1, Math.min(31, Math.round(+p.schedule.days))), start: p.schedule.start === "today" ? "today" : "tomorrow"} : null,
    });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({error: /429|quota/i.test(msg) ? "busy" : "failed", detail: msg}, 502);
  }
});
