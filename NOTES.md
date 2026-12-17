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

## Making changes (admin preview → release)
Version numbers start at 1.0.0 (`APP_VERSION` at the top of index.html; shown at the bottom of Settings).
Admin = `ADMIN_EMAIL` (Jonah); Settings shows an "Admin" pill for him ("Admin · Preview" while on a preview).
1. Edit `index.html` (test locally by opening it). Leave it uncommitted.
2. `tools/preview.sh 1.1.0` → copies it to `next/index.html` (with `<base href="../">`) + `next/version.json`, commits only next/, pushes.
   Signed in as the admin, the live app sees next/version.json and hops to `next/` (keeps ?query); anyone else opening next/ is sent back.
   The service worker saves next/ apart from the live page and never caches version.json.
3. Ask Jonah before releasing. `tools/release.sh` → commits index.html, deletes next/, bumps sw.js VERSION, pushes; the admin's
   preview page notices version.json is gone and returns to the live app.
4. Undo a release: `git revert` the release commit, bump sw.js VERSION, push.
Shared links (tasks, friend invites, sign-up emails) always use `APP_HOME`, the live address.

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

## Chat, notifications, memory
- `chat_messages`: assistant conversation, one row per message, synced like tasks.
- Push: VAPID keys are Supabase secrets (VAPID_PUBLIC/VAPID_PRIVATE; public key also in index.html).
  Devices in `push_subs` (with time zone). Function `notify` runs every 15 min via pg_cron
  (job `worldly-notify`, secret `cron_secret` in Vault). Sends: daily summary (user's time),
  Sunday 3pm planning offer, and "behind on X" check-ins (3+ late tasks in one life area in 60 days; the AI labels each late task from its title, cached in profiles.data.kinds;
  daytime only, max once a week per category, 2-week back-off after "Not now").
  Each is a toggle in Notifications (stored in user_settings.data.notify).
  IMPORTANT: deploy notify with `--no-verify-jwt` (the scheduler has no login; the function checks x-cron-secret itself).
- `profiles` (shown as "AI profile"; `{optOut:true}` = turned off, nothing read or stored anywhere): facts the assistant learned from chats and (daily, from finished tasks) from work — max 60, refined daily by the AI (merges related facts, drops duplicates/outdated, ≤25), removable in Settings; late counts per life area; `kinds` = AI label per late task.
- New tables need `grant ... to service_role` here (auto-grants are off).

## Weekly schedule + Inbox
Sunday 3pm (user tz) `notify` calls function `plan` (deploy with --no-verify-jwt) which builds next Mon–Sun from open
tasks + profile `rules` (learned planning preferences, max 15) + facts, and stores it in table `inbox` (kind "week").
Push "Weekly Schedule — Your week is ready." opens ./?inbox=1. Inbox icon (top bar) has a red dot when items wait.
Accept sets each task's `plan` (YYYY-MM-DD): shown as a day tag on the card and used by the calendar while open.
Refine sends feedback to `plan` {mode:"refine"}; first schedule may ask one capacity question instead.
Chat can request any span (1–31 days): assist returns `schedule:{days,start}`, app calls `plan` {mode:"span"} → inbox kind "plan".
Inbox UI = panel with side arrows (desktop) and ‹ n of N › (all), ←/→ keys; label "Weekly Proposal" (purple) vs "Personal Request" (blue); inbox icon badge shows the count; only the newest chat schedule is kept (older → status replaced); accepting one clears any other schedule with overlapping dates (Undo); desktop shows a Mon–Sun week grid like the calendar (empty weeks collapse to one line; plans of 7 days or fewer show just their own days in one centered row), phones show a day list; dismiss has Undo; plans expire after their last day.

## Assistant edits the board
`assist` can return `actions` (delete/update/create/subtasks with task ids). The app shows them as a list
with Apply / Cancel; nothing changes until Apply, which is one undoable change. Actions are re-checked
against the current board when applied.

## Account & more notification options
- Function `account`: change email (admin update, no verification, needs current password) and delete account
  (needs password + typed DELETE; app adds a checkbox and a 5-second armed button). jonah.lozevski@gmail.com is a
  PRACTICE account: delete runs every check and reports counts but removes nothing (PRACTICE list in the function).
- Table `devices` (id per browser in localStorage "worldly-device", label from user agent, last_seen).
- notify prefs: weeklyDay/weeklyTime (default Sun 15:00), quiet {on,start,end}, snoozeUntil, overdue {on, repeat once|daily, scope all|asap, time}.
- Settings has "Your stats" (computed in the app from finished tasks).

## Themes
Settings → Appearance: light / dark (soft slate) / black. Per device (localStorage "worldly-theme"), not synced; applied as
`<html data-theme>`; theme overrides are the `:root[data-theme=...]` variable blocks at the top of the CSS.
Stylesheet colors use variables (--panel, --inkRGB, --hiRGB, --onInk), so new CSS should too.

## Adding tasks
Enter adds the task to the board. Once there's text, a ↗ button shows at the end of the task box (phone and desktop):
it adds the task and opens it straight in the edit view (cursor in subtasks). Shift+Enter does the same on desktop.
(Dropped 2026-12-03: "tap and type" in-place editing and a bottom sheet; Jonah didn't like either. Keep the edit view as is.)

## Also planned: "performance pass"
App feels choppy. Suspects: modal backdrop-filter blur, full board re-render on every change, stacked animations.

## Recurring tasks
- Task field `repeat: {n, unit: day|week|month|year, next}`; set in the edit view (Repeat line under Due date) or from chat
  (assist actions accept `repeat`). Finishing a repeating task sets `repeat.next` (from the day it was finished).
- `notify` (every 15 min, everyone with tasks) puts a fresh open copy on the board a week before `next` (half the gap
  for short repeats). Copy id = `<original id>~<next date>` so it's made once and a deleted copy stays deleted; it then
  sends one push "Back on your board".
- Assistant suggestions: `notify` asks Gemini which finished tasks normally recur (cached in profiles.data.recurs) and
  puts an Inbox item kind "repeat" (id `repeat-<task id>`) with a push "You have a new recurring task suggestion."
  Setting Notifications → Recurring suggestions: "due" (when it's due again, default) | "done" (right after finishing) | "off".
  Accept sets the repeat and puts the next one on the board. Skipped when the AI profile is turned off.
- Archived repeating tasks keep repeating. While waiting they show as dotted "ghost" cards at the end of the board
  (Settings → Appearance → Upcoming repeating tasks, per device `settings.ghosts`). Deleting a repeating task asks first
  ("stops future … tasks"). Archive view: the clean-up button (bin icon, where Smart Sort sits) deletes archived tasks
  except repeating ones, after a confirm, with Undo.

## Guided tour + Demo
Settings → Guided tour (own page): replay the tour, or "Try the demo". Demo (`DEMO` flag) swaps in sample tasks, chat,
Inbox items (demoInbox) and an AI profile (demoProfile). While on, nothing is saved to localStorage or synced, the AI
and schedule requests are blocked, and Inbox writes go nowhere. "Back to my stuff" reloads the real data from this device.
Tour steps include Repeating tasks, Notifications and Friend boards (online only).
Demo friend boards: Friends.demo() fills two boards (Friendsgiving Potluck, Bio 201 Study Group) with members, tasks, reactions
and chat; nothing reaches the server (sb() is a no-op in DEMO), notes/reactions/new tasks stay on screen; membership changes say
"Not available in the demo". demoInbox also has a board invite.

## Board check-ins
`notify` → boardCheckins: a board with 3+ open tasks older than 3 weeks and nothing finished on it in 4 weeks gets a chat
check-in + push ("Nothing on your Art board has been finished in a few weeks. Want help getting it moving?").
Weekends 10am–8pm only, only if no other check-in went out that run, max once a month per board and once every 2 weeks
overall, 60 days quiet after "Not now" (profiles.data.help["board:<key>"]). Test kinds: boardcheck, repeatback.

## Friends (migration 20261204120000_friends.sql)
- `usernames` (optional, unique, readable by all signed-in users). `friendships` (a<b; pending → accepted by the other
  person; `accept_invite(token)` makes an accepted pair from an invite link in `friend_invites`).
- Send a task: share button in a task → row in `task_shares` + link `?task=<id>`; opening it calls `claim_share`, which
  puts an Inbox item (kind "shared") in the opener's Inbox → "Save to my board". Links opened signed-out are kept in
  localStorage (worldly-pending-share / -invite) and finished after sign-in.
- Friend boards: `fboards`, `fboard_members` (any member adds friends or removes anyone, like a group chat), `ftasks`
  (members edit any task; delete only your own, or ones whose creator left), `fnotes` (light notes strip),
  `freactions` (👍 ❤️ ❓ 😂, one per person per task/note). Online only (no offline copy), live via realtime.
  The 4th view in the board/list/calendar cycle once you have a friend or a board. Schedules, check-ins and notify never touch them.
- Assistant + friend boards: chat requests only (not Get Started) send `fboards` = each board's TASKS (Friends.aiContext; never
  fnotes/group chat). assist only uses them when asked; actions: create {fboard}, update (title/color/notes/open|done), subtasks,
  delete only if canDelete. Shown in the usual Apply list ("on <board>"); Friends.applyAi writes them (RLS still enforces). Not undoable.
- Board invites (migration 20261204180000_board_invites.sql): members can't add people directly any more. "Invite" calls
  `invite_to_board` → row in `fboard_invites` + Inbox item kind "boardinvite" (id `fbinv-<board id>`, snapshot of name,
  members, 3 tasks). Join/Decline call `answer_board_invite`; inviter can `cancel_board_invite`. Invited people show as "Invited".
- Not built yet: push notifications for friend activity (incl. board invites); "pin a friend task to my board".
