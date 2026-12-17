# Worldly
Read NOTES.md first: architecture, deploy steps, and the planned work ("tap and type", "performance pass").
RELEASES (always, every change, forever): changes reach Jonah's account first, never everyone directly.
1. Make the change in index.html. Do NOT commit index.html yourself.
2. Publish it for Jonah only: `tools/preview.sh X.Y.Z` (semver: patch = fix, minor = feature, major = big redesign; current live version
   is APP_VERSION at the top of index.html). Tell him the preview version is up for his account (Settings shows "Admin · Preview").
3. Ask him explicitly, e.g. "Ready to push X.Y.Z to everyone?" Never release without a clear yes in that conversation.
4. On yes: `tools/release.sh` (commits index.html, removes next/, bumps sw.js VERSION, pushes). Confirm "X.Y.Z is live for everyone."
Server changes (supabase functions, migrations) and sw.js reach everyone at once: gate new server behavior to the admin
(ADMIN_EMAIL) until release, keep data changes backwards compatible, and say so when asking. UI rules: keep margins, no nested cards,
long chip text gets "…", headers/footers never scroll off, match existing row heights and alignment.
