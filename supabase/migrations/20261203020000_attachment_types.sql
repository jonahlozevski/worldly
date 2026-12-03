-- Allow PDFs and transparent PNGs, up to 20 MB each
update storage.buckets set file_size_limit = 20971520,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id = 'task-images';
