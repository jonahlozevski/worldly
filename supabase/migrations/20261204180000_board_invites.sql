-- Friend boards: adding someone now sends an invite to their Inbox; they join only if they accept.
create table if not exists public.fboard_invites (
  board_id uuid not null references public.fboards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  invited_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
alter table public.fboard_invites enable row level security;
drop policy if exists "see board invites" on public.fboard_invites;
create policy "see board invites" on public.fboard_invites for select to authenticated using (is_member(board_id) or user_id = auth.uid());
grant select on public.fboard_invites to authenticated;
grant all on public.fboard_invites to service_role;

-- members can no longer add other people directly; only the creator adds themself to a new board
drop policy if exists "add members" on public.fboard_members;
create policy "add members" on public.fboard_members for insert to authenticated with check (
  user_id = auth.uid() and exists (select 1 from fboards f where f.id = board_id and f.created_by = auth.uid()));

-- Inbox card data: a snapshot of the board (the invitee can't read it before joining)
create or replace function public.board_invite_card(bid uuid, sender uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'boardId', f.id, 'board', f.name, 'fromId', sender,
    'from', coalesce((select username from usernames where user_id = sender), 'A friend'),
    'fromAv', (select avatar from usernames where user_id = sender),
    'memberCount', (select count(*) from fboard_members where board_id = f.id),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', x.user_id, 'name', coalesce(x.username, 'Someone'), 'av', x.avatar)) from (
      select m.user_id, u.username, u.avatar from fboard_members m left join usernames u on u.user_id = m.user_id
      where m.board_id = f.id order by (m.user_id = sender) desc, m.joined_at limit 6) x), '[]'::jsonb),
    'taskCount', (select count(*) from ftasks where board_id = f.id and not coalesce((data->>'done')::boolean, false)),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('title', t.data->>'title', 'color', t.data->>'color')) from (
      select data from ftasks where board_id = f.id and not coalesce((data->>'done')::boolean, false) order by created_at limit 3) t), '[]'::jsonb))
  from fboards f where f.id = bid
$$;

create or replace function public.invite_to_board(bid uuid, u uuid) returns text language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null or not is_member(bid, me) or not are_friends(me, u) then return null; end if;
  if is_member(bid, u) then return 'member'; end if;
  insert into fboard_invites (board_id, user_id, invited_by) values (bid, u, me) on conflict (board_id, user_id) do nothing;
  insert into inbox (user_id, id, kind, status, data) values (u, 'fbinv-' || bid, 'boardinvite', 'new', board_invite_card(bid, me))
    on conflict (user_id, id) do update set status = 'new', data = excluded.data;
  return 'invited';
end $$;

create or replace function public.answer_board_invite(bid uuid, yes boolean) returns boolean language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); inviter uuid; ok boolean;
begin
  delete from fboard_invites where board_id = bid and user_id = me returning invited_by into inviter;
  ok := inviter is not null;
  if ok and yes and exists (select 1 from fboards where id = bid) then
    insert into fboard_members (board_id, user_id, added_by) values (bid, me, inviter) on conflict do nothing;
  end if;
  update inbox set status = case when yes and ok then 'accepted' else 'dismissed' end where user_id = me and id = 'fbinv-' || bid;
  return ok;
end $$;

-- inviter can take an invite back
create or replace function public.cancel_board_invite(bid uuid, u uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_member(bid, auth.uid()) then return; end if;
  delete from fboard_invites where board_id = bid and user_id = u;
  update inbox set status = 'dismissed' where user_id = u and id = 'fbinv-' || bid and status = 'new';
end $$;

revoke execute on function public.board_invite_card(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invite_to_board(uuid, uuid), public.answer_board_invite(uuid, boolean), public.cancel_board_invite(uuid, uuid) to authenticated;

do $$ begin alter publication supabase_realtime add table public.fboard_invites; exception when duplicate_object then null; end $$;
