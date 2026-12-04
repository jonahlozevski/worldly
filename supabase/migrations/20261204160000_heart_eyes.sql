alter table public.freactions drop constraint if exists freactions_emoji_check;
alter table public.freactions add constraint freactions_emoji_check check (emoji in ('👍', '❤️', '❓', '😂', '😍'));
