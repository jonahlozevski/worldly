-- Inbox: things the assistant prepares for a person to accept, refine or dismiss (first: the weekly schedule).
create table if not exists public.inbox (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  kind text not null,
  status text not null default 'new',   -- new | accepted | dismissed
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
drop trigger if exists inbox_touch on public.inbox;
create trigger inbox_touch before insert or update on public.inbox for each row execute function public.touch_updated_at();
alter table public.inbox enable row level security;
create policy "own inbox select" on public.inbox for select to authenticated using (user_id = auth.uid());
create policy "own inbox update" on public.inbox for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, update on public.inbox to authenticated;
grant select, insert, update, delete on public.inbox to service_role;
alter publication supabase_realtime add table public.inbox;
