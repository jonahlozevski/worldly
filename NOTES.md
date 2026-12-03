# Worldly — how it fits together

Plain-language notes so any future session can pick up where we left off.

## Pieces
- **App** (`index.html`): the whole board in one file. Hosted free on GitHub Pages at
  https://jonahlozevski.github.io/worldly/ . Installable on iPhone / Mac / PC (PWA).
- **Offline** (`sw.js`): saves the app on the device so it opens without internet.
  Bump `VERSION` in sw.js when changing icons or other files it caches.
- **Sync** (Supabase project `task-board`, ref `tjayxryojlwbpcfvgcik`): table `tasks`,
  one row per task, locked per user with row level security. See `supabase/migrations/`.
  The app keeps a local copy, uploads changes, and receives other devices' changes live.
- **AI**: Supabase Edge Function `assist` (supabase/functions/assist) calls Gemini through the
  Interactions API (new keys can't use the old generateContent models). Key = Supabase secret
  `GEMINI_API_KEY`. Signed-in users only. Deploy: `supabase functions deploy assist --use-api`.
  Used by the Get Started button (steps -> "Add as subtasks") and the Assistant chat.

## Making changes
1. Edit `index.html` (test locally by opening it).
2. `git commit` and `git push` → live in about a minute; devices update next time the app opens.
3. Undo: `git revert` the commit and push.

## Rules from Jonah
Extremely minimal UI, no unrequested extras, no visual glitches. Boards: Life/Work/Art.
Colors: ASAP red, This week yellow, Whenever green, TBD blue, grey = done/archived.
Don't commit personal tasks: the repo is public; tasks live only in Supabase.

## Pictures
Up to 5 per task (images: jpg, png, svg, heic -> stored as jpg, or png when transparent with a white/black backing `bg`; PDFs stored as-is with a first-page `thumb`), stored privately in Supabase Storage bucket `task-images` at
`<user id>/<task id>/<picture id>.jpg` (shrunk to 1600px JPEG before upload). Task rows only
keep the paths (`images: [{id, path}]`). Free plan storage is 1 GB (~3,000+ pictures).

## Account settings
Table `user_settings` (one row per user): board names, hidden boards, color meanings. Synced like
tasks. Per-device only: current board/view and layout.
