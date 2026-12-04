-- Profile pictures: either a preset ("p:3") or a small uploaded photo (a ~10 KB JPEG data URL, shrunk in the app).
alter table public.usernames add column if not exists avatar text check (avatar is null or avatar ~ '^p:[0-9]+$' or (avatar like 'data:image/%' and length(avatar) < 60000));
