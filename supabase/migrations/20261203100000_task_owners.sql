-- Everyone who has tasks (used by the daily learning pass). Server only.
create or replace function public.task_owners() returns table(user_id uuid) language sql security definer set search_path = public as
$$ select distinct user_id from public.tasks $$;
revoke execute on function public.task_owners() from public, anon, authenticated;
grant execute on function public.task_owners() to service_role;
