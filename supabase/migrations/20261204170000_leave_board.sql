-- Leaving a board hides it (even for its creator), and the last person out deletes it.
drop policy if exists "members see board" on public.fboards;
create policy "members see board" on public.fboards for select to authenticated using (
  is_member(id) or (created_by = auth.uid() and not exists (select 1 from public.fboard_members m where m.board_id = id)));

create or replace function public.drop_empty_board() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from fboard_members where board_id = old.board_id) then
    delete from fboards where id = old.board_id;
  end if;
  return null;
end $$;
drop trigger if exists fboard_members_empty on public.fboard_members;
create trigger fboard_members_empty after delete on public.fboard_members for each row execute function public.drop_empty_board();

-- clean up boards that are already empty
delete from public.fboards f where not exists (select 1 from public.fboard_members m where m.board_id = f.id);
