-- The server-side functions (service role) need access to these tables; new tables don't get it automatically here.
grant select, insert, update, delete on public.tasks, public.user_settings, public.chat_messages, public.push_subs, public.notify_log, public.profiles to service_role;
