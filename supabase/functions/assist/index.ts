// Worldly assistant: the app sends a task or a chat message, this calls Gemini with the
// server-side key (GEMINI_API_KEY secret) and returns a short reply. Signed-in users only.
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
- When you mention one of their tasks by name, write its exact title in double square brackets, like [[Return package]].`;

const SCHEMA = `Reply with JSON only, no other text. Shape:
{"type": "question" | "plan",
 "reply": "1-3 short sentences",
 "options": ["2-4 short tap-to-answer choices, only when type is question, each under 6 words"],
 "steps": ["3-6 concrete steps, each under 8 words, only when type is plan; leave out steps they already have"],
 "draft": "optional: a finished piece of writing you produced for them (an email, message, list, post) ready to copy, else empty"}`;

type Task = {title: string; board?: string; color?: string; due?: string; notes?: string; subtasks?: string[]};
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
Only ask another question if you truly cannot help without it.`;
    }
    const prompt = `${STYLE}

${taskBlock}
${tasks.length ? `Their other open tasks:\n${tasks.map(fmt).join("\n")}` : ""}
Today is ${body.today || "unknown"}.
${history ? `Conversation so far:\n${history}` : ""}

${job}

${SCHEMA}`;
    const out = await ask(prompt), p = parseJson(out);
    if (!p) return json({type: "plan", reply: out.slice(0, 1200), steps: [], options: [], draft: ""});
    const list = (v: unknown, n: number) => (Array.isArray(v) ? v : []).map(String).filter(Boolean).slice(0, n);
    return json({
      type: p.type === "question" ? "question" : "plan",
      reply: String(p.reply || "").slice(0, 1200),
      options: p.type === "question" ? list(p.options, 4) : [],
      steps: list(p.steps, 6),
      draft: String(p.draft || "").slice(0, 4000),
    });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({error: /429|quota/i.test(msg) ? "busy" : "failed", detail: msg}, 502);
  }
});
