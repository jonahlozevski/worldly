// Worldly assistant: the app sends a task or a chat message, this calls Gemini with the
// server-side key (GEMINI_API_KEY secret) and returns a short reply. Signed-in users only.
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.5-flash"]; // first one that answers wins
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), {status, headers: {...cors, "Content-Type": "application/json"}});

const STYLE = `You are the assistant inside Worldly, a calm sticky-note task board used by someone with ADHD.
Be warm, plain and very brief. No lists longer than 6 items. No markdown headings, no bold, no emojis.
Whenever you mention one of their tasks by name, write its exact title inside double square brackets, like [[Return package]].`;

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
    if (body.mode === "start") {
      const t: Task = body.task || {title: ""};
      const prompt = `${STYLE}
Help them get started on this task:
${fmt(t)}${t.notes ? `\nNotes: ${t.notes}` : ""}${t.subtasks?.length ? `\nSteps they already have: ${t.subtasks.join("; ")}` : ""}

Reply with JSON only, no other text:
{"reply": "one or two short sentences: encouragement plus the very first tiny action", "steps": ["3 to 6 concrete steps, each under 7 words, not repeating steps they already have"]}`;
      const out = await ask(prompt), p = parseJson(out);
      if (!p) return json({reply: out.slice(0, 600), steps: []});
      return json({reply: String(p.reply || "").slice(0, 600), steps: (Array.isArray(p.steps) ? p.steps : []).map(String).slice(0, 6)});
    }
    // chat
    const tasks: Task[] = (body.tasks || []).slice(0, 60);
    const history = (body.messages || []).slice(-10).map((m: any) => `${m.role === "user" ? "Them" : "You"}: ${String(m.text).slice(0, 800)}`).join("\n");
    const prompt = `${STYLE}
Their open tasks right now (board, color meaning, due date):
${tasks.map(fmt).join("\n") || "(none)"}
Today is ${body.today || "unknown"}.

Conversation so far:
${history}

Write your next reply to them. Plain text, at most 5 short sentences or a short numbered list.`;
    return json({reply: (await ask(prompt)).slice(0, 1500)});
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({error: /429|quota/i.test(msg) ? "busy" : "failed", detail: msg}, 502);
  }
});
