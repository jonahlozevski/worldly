-- One row per task. Each user can only see and change their own rows (row level security).
create table if not exists public.tasks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  modified bigint not null,              -- client time of the last edit, used to pick the newest copy
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists tasks_user_updated on public.tasks (user_id, updated_at);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists tasks_touch on public.tasks;
create trigger tasks_touch before insert or update on public.tasks for each row execute function public.touch_updated_at();

alter table public.tasks enable row level security;
create policy "own tasks select" on public.tasks for select to authenticated using (user_id = auth.uid());
create policy "own tasks insert" on public.tasks for insert to authenticated with check (user_id = auth.uid());
create policy "own tasks update" on public.tasks for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own tasks delete" on public.tasks for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.tasks to authenticated;

alter publication supabase_realtime add table public.tasks;
