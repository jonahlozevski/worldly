-- Per-account settings (board names, which boards are shown, color meanings). One row per user.
create table if not exists public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null,
  modified bigint not null,
  updated_at timestamptz not null default now()
);
drop trigger if exists user_settings_touch on public.user_settings;
create trigger user_settings_touch before insert or update on public.user_settings for each row execute function public.touch_updated_at();
alter table public.user_settings enable row level security;
create policy "own settings select" on public.user_settings for select to authenticated using (user_id = auth.uid());
create policy "own settings insert" on public.user_settings for insert to authenticated with check (user_id = auth.uid());
create policy "own settings update" on public.user_settings for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.user_settings to authenticated;
alter publication supabase_realtime add table public.user_settings;
