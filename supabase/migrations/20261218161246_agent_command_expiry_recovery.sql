-- R10.3 recovery for laptop commands abandoned after a disconnect.
create or replace function public.request_printkiosk_agent_command_v1(
  p_organization_id uuid,
  p_device_id uuid,
  p_command_type text,
  p_printer_name text default null
) returns uuid
language plpgsql security definer set search_path = '' as $function$
declare
  v_agent public.device_agents%rowtype;
  v_existing uuid;
  v_command_id uuid;
begin
  if (select auth.uid()) is null or not private.can_manage_org(p_organization_id) then
    raise exception 'Only an authorised business owner or manager can request a laptop check.';
  end if;
  if p_command_type not in ('scan_printers','full_diagnostics','test_printer') then
    raise exception 'Unsupported laptop command.';
  end if;
  select * into v_agent from public.device_agents da
  where da.device_id=p_device_id and da.organization_id=p_organization_id;
  if not found then raise exception 'This laptop is not registered to the selected business.'; end if;
  if v_agent.status<>'online' or v_agent.last_seen_at is null or v_agent.last_seen_at<now()-interval '2 minutes' then
    raise exception 'The shop laptop is offline. Reconnect it before requesting a printer check.';
  end if;
  if p_command_type='test_printer' then
    if nullif(trim(coalesce(p_printer_name,'')),'') is null then raise exception 'Choose a detected Windows printer queue first.'; end if;
    if not exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(coalesce(v_agent.installed_printers,'[]'::jsonb))='array'
        then coalesce(v_agent.installed_printers,'[]'::jsonb) else '[]'::jsonb end
      ) q where q->>'name'=p_printer_name
        and lower(coalesce(q->>'isVirtual','false'))<>'true'
        and lower(coalesce(q->>'queueKind','physical'))<>'virtual'
    ) then raise exception 'That queue is not a currently detected physical printer. Virtual queues are blocked.'; end if;
  end if;
  update private.device_agent_commands c
  set status='failed',
      result=jsonb_build_object('message','The laptop did not finish this request. It has expired and can be retried safely.'),
      completed_at=now(),updated_at=now()
  where c.device_id=p_device_id and c.status in ('pending','claimed')
    and coalesce(c.claimed_at,c.created_at)<now()-interval '2 minutes';
  select c.id into v_existing from private.device_agent_commands c
  where c.device_id=p_device_id and c.command_type=p_command_type
    and c.status in ('pending','claimed')
    and (p_command_type<>'test_printer' or c.printer_name=p_printer_name)
  order by c.created_at desc limit 1;
  if v_existing is not null then return v_existing; end if;
  insert into private.device_agent_commands(organization_id,device_id,command_type,printer_name,requested_by)
  values(p_organization_id,p_device_id,p_command_type,nullif(trim(p_printer_name),''),auth.uid())
  returning id into v_command_id;
  return v_command_id;
end;
$function$;
revoke all on function public.request_printkiosk_agent_command_v1(uuid,uuid,text,text) from public,anon;
grant execute on function public.request_printkiosk_agent_command_v1(uuid,uuid,text,text) to authenticated;
