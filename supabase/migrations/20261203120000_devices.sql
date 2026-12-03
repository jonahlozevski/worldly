-- Devices a person has used Worldly on (for "Your devices" in Account).
create table if not exists public.devices (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  label text not null,
  last_seen timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.devices enable row level security;
create policy "own devices all" on public.devices for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.devices to authenticated;
grant select, insert, update, delete on public.devices to service_role;
alter table public.push_subs add column if not exists device_id text;
