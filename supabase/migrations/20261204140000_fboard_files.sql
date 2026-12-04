-- Friend board attachments and group chat pictures: fb/<board id>/... in the task-images bucket,
-- readable and writable by everyone on that board.
create policy "board files read" on storage.objects for select to authenticated
  using (bucket_id = 'task-images' and (storage.foldername(name))[1] = 'fb' and public.is_member(((storage.foldername(name))[2])::uuid));
create policy "board files add" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-images' and (storage.foldername(name))[1] = 'fb' and public.is_member(((storage.foldername(name))[2])::uuid));
create policy "board files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'task-images' and (storage.foldername(name))[1] = 'fb' and public.is_member(((storage.foldername(name))[2])::uuid));
