-- Assistant conversation, one row per message, synced across a user's devices.
create table if not exists public.chat_messages (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  at bigint not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists chat_user_updated on public.chat_messages (user_id, updated_at);
drop trigger if exists chat_touch on public.chat_messages;
create trigger chat_touch before insert or update on public.chat_messages for each row execute function public.touch_updated_at();
alter table public.chat_messages enable row level security;
create policy "own chat select" on public.chat_messages for select to authenticated using (user_id = auth.uid());
create policy "own chat insert" on public.chat_messages for insert to authenticated with check (user_id = auth.uid());
create policy "own chat update" on public.chat_messages for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own chat delete" on public.chat_messages for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.chat_messages to authenticated;
alter publication supabase_realtime add table public.chat_messages;
