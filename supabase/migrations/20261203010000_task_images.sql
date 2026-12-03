-- Private picture storage. Each user can only touch files inside their own folder: <user id>/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-images', 'task-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "own images read" on storage.objects for select to authenticated
  using (bucket_id = 'task-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own images add" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own images change" on storage.objects for update to authenticated
  using (bucket_id = 'task-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own images delete" on storage.objects for delete to authenticated
  using (bucket_id = 'task-images' and (storage.foldername(name))[1] = auth.uid()::text);
