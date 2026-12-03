// Account changes that need the server: change email (no verification step, by request) and delete account.
// Both require the person's current password. Deleting also requires typing DELETE.
// Jonah's own account runs delete as a practice run: everything is checked, nothing is removed.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth: {persistSession: false}});
const cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS"};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), {status, headers: {...cors, "Content-Type": "application/json"}});
const PRACTICE = ["jonah.lozevski@gmail.com"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: cors});
  const url = Deno.env.get("SUPABASE_URL")!, apikey = req.headers.get("apikey") || "";
  const who = await fetch(`${url}/auth/v1/user`, {headers: {Authorization: req.headers.get("Authorization") || "", apikey}});
  if (!who.ok) return json({error: "signin"}, 401);
  const me = await who.json(), body = await req.json().catch(() => ({}));
  // the current password, checked fresh
  const pw = await fetch(`${url}/auth/v1/token?grant_type=password`, {method: "POST", headers: {apikey, "Content-Type": "application/json"}, body: JSON.stringify({email: me.email, password: String(body.password || "")})});
  if (!pw.ok) return json({error: "password"}, 400);

  if (body.mode === "email") {
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({error: "email"}, 400);
    const {error} = await db.auth.admin.updateUserById(me.id, {email, email_confirm: true});
    if (error) return json({error: /already|exists|registered/i.test(error.message) ? "taken" : "failed"}, 400);
    return json({ok: true, email});
  }

  if (body.mode === "delete") {
    if (body.confirm !== "DELETE") return json({error: "confirm"}, 400);
    const counts: Record<string, number> = {};
    for (const t of ["tasks", "chat_messages", "inbox", "push_subs", "devices"]) {
      const {count} = await db.from(t).select("*", {count: "exact", head: true}).eq("user_id", me.id);
      counts[t] = count || 0;
    }
    const files: string[] = [];
    const {data: folders} = await db.storage.from("task-images").list(me.id, {limit: 1000});
    for (const f of folders || []) {
      const {data: inner} = await db.storage.from("task-images").list(`${me.id}/${f.name}`, {limit: 1000});
      (inner || []).forEach(x => files.push(`${me.id}/${f.name}/${x.name}`));
    }
    counts.files = files.length;
    if (PRACTICE.includes(me.email)) return json({ok: true, practice: true, counts});
    if (files.length) await db.storage.from("task-images").remove(files);
    const {error} = await db.auth.admin.deleteUser(me.id); // everything else is removed with the account
    if (error) return json({error: "failed"}, 500);
    return json({ok: true, counts});
  }
  return json({error: "mode"}, 400);
});
