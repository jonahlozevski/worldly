-- Safer check: never cast a folder name that isn't a uuid (personal task folders aren't always uuids).
create or replace function public.board_file_ok(name text) returns boolean language sql stable security definer set search_path = public as $$
  select case when split_part(name, '/', 1) = 'fb' and split_part(name, '/', 2) ~ '^[0-9a-f-]{36}$'
    then is_member(split_part(name, '/', 2)::uuid) else false end $$;
grant execute on function public.board_file_ok(text) to authenticated;
drop policy if exists "board files read" on storage.objects;
drop policy if exists "board files add" on storage.objects;
drop policy if exists "board files delete" on storage.objects;
create policy "board files read" on storage.objects for select to authenticated using (bucket_id = 'task-images' and public.board_file_ok(name));
create policy "board files add" on storage.objects for insert to authenticated with check (bucket_id = 'task-images' and public.board_file_ok(name));
create policy "board files delete" on storage.objects for delete to authenticated using (bucket_id = 'task-images' and public.board_file_ok(name));
