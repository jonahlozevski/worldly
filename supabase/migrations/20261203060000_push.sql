-- Devices that allowed notifications (one row per device), and a log so nothing is sent twice.
create table if not exists public.push_subs (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text primary key,
  sub jsonb not null,
  tz text not null default 'UTC',
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
create policy "own subs all" on public.push_subs for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.push_subs to authenticated;

create table if not exists public.notify_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, kind, key)
);
alter table public.notify_log enable row level security; -- only the server (service role) touches this
