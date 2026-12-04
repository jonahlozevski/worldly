-- Friends: usernames, friendships (by username request or invite link), shared tasks by link,
-- and friend boards (shared tasks + light notes + reactions), all protected by row level security.

-- Usernames (optional; needed to use friends). Everyone signed in can read them (to find and show friends).
create table if not exists public.usernames (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_.]{3,20}$'),
  created_at timestamptz not null default now()
);
alter table public.usernames enable row level security;
create policy "read usernames" on public.usernames for select to authenticated using (true);
create policy "own username insert" on public.usernames for insert to authenticated with check (user_id = auth.uid());
create policy "own username update" on public.usernames for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own username delete" on public.usernames for delete to authenticated using (user_id = auth.uid());

-- Friendships: one row per pair (a < b). pending until the other person accepts; invite links create accepted rows.
create table if not exists public.friendships (
  a uuid not null references auth.users(id) on delete cascade,
  b uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  requested_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);
alter table public.friendships enable row level security;
create policy "see own friendships" on public.friendships for select to authenticated using (auth.uid() in (a, b));
create policy "request friendship" on public.friendships for insert to authenticated with check (auth.uid() in (a, b) and requested_by = auth.uid() and status = 'pending');
create policy "accept friendship" on public.friendships for update to authenticated using (auth.uid() in (a, b) and requested_by <> auth.uid()) with check (auth.uid() in (a, b));
create policy "end friendship" on public.friendships for delete to authenticated using (auth.uid() in (a, b));

create or replace function public.are_friends(x uuid, y uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from friendships where a = least(x, y) and b = greatest(x, y) and status = 'accepted') $$;

-- Invite links: anyone who opens one becomes friends with its owner.
create table if not exists public.friend_invites (
  token text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.friend_invites enable row level security;
create policy "own invites" on public.friend_invites for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.accept_invite(t text) returns uuid language plpgsql security definer set search_path = public as $$
declare owner uuid; me uuid := auth.uid();
begin
  select user_id into owner from friend_invites where token = t;
  if owner is null or me is null or owner = me then return owner; end if;
  insert into friendships (a, b, status, requested_by) values (least(me, owner), greatest(me, owner), 'accepted', owner)
    on conflict (a, b) do update set status = 'accepted';
  return owner;
end $$;

-- A task shared by link (iMessage etc.). Opening the link puts it in the receiver's Inbox.
create table if not exists public.task_shares (
  id text primary key,
  from_user uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.task_shares enable row level security;
create policy "create shares" on public.task_shares for insert to authenticated with check (from_user = auth.uid());
create policy "see own shares" on public.task_shares for select to authenticated using (from_user = auth.uid());

create or replace function public.claim_share(t text) returns text language plpgsql security definer set search_path = public as $$
declare s task_shares%rowtype; me uuid := auth.uid();
begin
  select * into s from task_shares where id = t;
  if s.id is null or me is null then return null; end if;
  insert into inbox (user_id, id, kind, status, data) values (me, 'share-' || t, 'shared', 'new', s.data)
    on conflict (user_id, id) do nothing;
  return 'share-' || t;
end $$;

-- Friend boards
create table if not exists public.fboards (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 40),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create table if not exists public.fboard_members (
  board_id uuid not null references public.fboards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  added_by uuid not null default auth.uid(),
  joined_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
create or replace function public.is_member(bid uuid, u uuid default auth.uid()) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from fboard_members where board_id = bid and user_id = u) $$;

alter table public.fboards enable row level security;
create policy "members see board" on public.fboards for select to authenticated using (is_member(id) or created_by = auth.uid());
create policy "make board" on public.fboards for insert to authenticated with check (created_by = auth.uid());
create policy "members rename board" on public.fboards for update to authenticated using (is_member(id)) with check (is_member(id));

alter table public.fboard_members enable row level security;
create policy "members see members" on public.fboard_members for select to authenticated using (is_member(board_id));
-- like a group chat: any member adds their friends; the creator adds themself first
create policy "add members" on public.fboard_members for insert to authenticated with check (
  (user_id = auth.uid() and exists (select 1 from fboards f where f.id = board_id and f.created_by = auth.uid()))
  or (is_member(board_id) and are_friends(auth.uid(), user_id)));
-- any member can remove anyone (or leave)
create policy "remove members" on public.fboard_members for delete to authenticated using (is_member(board_id));

create table if not exists public.ftasks (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.fboards(id) on delete cascade,
  data jsonb not null,
  created_by uuid not null default auth.uid(),
  updated_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.ftasks enable row level security;
create policy "members see tasks" on public.ftasks for select to authenticated using (is_member(board_id));
create policy "members add tasks" on public.ftasks for insert to authenticated with check (is_member(board_id) and created_by = auth.uid());
create policy "members edit tasks" on public.ftasks for update to authenticated using (is_member(board_id)) with check (is_member(board_id) and updated_by = auth.uid());
-- you can delete your own tasks, or tasks whose creator has left the board
create policy "delete own or orphaned tasks" on public.ftasks for delete to authenticated using (
  is_member(board_id) and (created_by = auth.uid() or not is_member(board_id, created_by)));
drop trigger if exists ftasks_touch on public.ftasks;
create trigger ftasks_touch before update on public.ftasks for each row execute function public.touch_updated_at();

create table if not exists public.fnotes (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.fboards(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  text text not null check (length(text) between 1 and 500),
  created_at timestamptz not null default now()
);
alter table public.fnotes enable row level security;
create policy "members see notes" on public.fnotes for select to authenticated using (is_member(board_id));
create policy "members write notes" on public.fnotes for insert to authenticated with check (is_member(board_id) and user_id = auth.uid());
create policy "delete own notes" on public.fnotes for delete to authenticated using (user_id = auth.uid());

-- one reaction per person per task/note, like iMessage
create table if not exists public.freactions (
  board_id uuid not null references public.fboards(id) on delete cascade,
  target_id uuid not null,
  user_id uuid not null default auth.uid(),
  emoji text not null check (emoji in ('👍', '❤️', '❓', '😂')),
  created_at timestamptz not null default now(),
  primary key (target_id, user_id)
);
alter table public.freactions enable row level security;
create policy "members see reactions" on public.freactions for select to authenticated using (is_member(board_id));
create policy "react" on public.freactions for insert to authenticated with check (is_member(board_id) and user_id = auth.uid());
create policy "change reaction" on public.freactions for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "unreact" on public.freactions for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.usernames, public.friendships, public.friend_invites, public.task_shares,
  public.fboards, public.fboard_members, public.ftasks, public.fnotes, public.freactions to authenticated;
grant all on public.usernames, public.friendships, public.friend_invites, public.task_shares,
  public.fboards, public.fboard_members, public.ftasks, public.fnotes, public.freactions to service_role;
grant execute on function public.accept_invite(text), public.claim_share(text), public.are_friends(uuid, uuid), public.is_member(uuid, uuid) to authenticated;

alter publication supabase_realtime add table public.friendships, public.fboards, public.fboard_members, public.ftasks, public.fnotes, public.freactions;
