-- Safe upload: a device sends each changed task with the version it last saw ("base").
-- If the server copy has moved on since then, that task is not overwritten; the device is told,
-- merges the newer copy in, and sends again. Runs as the signed-in user (row level security applies).
create or replace function public.push_tasks(items jsonb)
returns jsonb language plpgsql security invoker as $$
declare
  it jsonb; cur timestamptz; got timestamptz;
  applied jsonb := '[]'::jsonb; conflicts jsonb := '[]'::jsonb;
begin
  for it in select * from jsonb_array_elements(items) loop
    select updated_at into cur from public.tasks where user_id = auth.uid() and id = it->>'id' for update;
    if cur is null then
      insert into public.tasks (id, data, deleted, modified)
      values (it->>'id', it->'data', coalesce((it->>'deleted')::boolean, false), (it->>'modified')::bigint)
      returning updated_at into got;
      applied := applied || jsonb_build_object('id', it->>'id', 'updated_at', got);
    elsif (it->>'base') is not null and (it->>'base')::timestamptz = cur then
      update public.tasks set data = it->'data', deleted = coalesce((it->>'deleted')::boolean, false), modified = (it->>'modified')::bigint
      where user_id = auth.uid() and id = it->>'id'
      returning updated_at into got;
      applied := applied || jsonb_build_object('id', it->>'id', 'updated_at', got);
    else
      conflicts := conflicts || to_jsonb(it->>'id');
    end if;
  end loop;
  return jsonb_build_object('applied', applied, 'conflicts', conflicts);
end $$;
grant execute on function public.push_tasks(jsonb) to authenticated;
