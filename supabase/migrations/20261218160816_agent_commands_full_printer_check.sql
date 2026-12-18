-- PrintKiosk R10.3: secure admin-to-laptop printer scan and physical test commands.
-- The command table lives in the private schema; browser clients never access it directly.

create table if not exists private.device_agent_commands (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  device_id uuid not null,
  command_type text not null check (command_type in ('scan_printers','full_diagnostics','test_printer')),
  printer_name text,
  status text not null default 'pending' check (status in ('pending','claimed','completed','failed')),
  requested_by uuid not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint device_agent_commands_test_printer_name check (
    (command_type = 'test_printer' and nullif(trim(printer_name), '') is not null)
    or (command_type <> 'test_printer')
  )
);

create index if not exists device_agent_commands_device_pending_idx
  on private.device_agent_commands (device_id, created_at)
  where status = 'pending';
create index if not exists device_agent_commands_org_recent_idx
  on private.device_agent_commands (organization_id, created_at desc);

revoke all on table private.device_agent_commands from public, anon, authenticated;

create or replace function public.request_printkiosk_agent_command_v1(
  p_organization_id uuid,
  p_device_id uuid,
  p_command_type text,
  p_printer_name text default null
) returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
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

  select * into v_agent
  from public.device_agents da
  where da.device_id = p_device_id and da.organization_id = p_organization_id;
  if not found then raise exception 'This laptop is not registered to the selected business.'; end if;
  if v_agent.status <> 'online' or v_agent.last_seen_at is null or v_agent.last_seen_at < now() - interval '2 minutes' then
    raise exception 'The shop laptop is offline. Reconnect it before requesting a printer check.';
  end if;

  if p_command_type = 'test_printer' then
    if nullif(trim(coalesce(p_printer_name,'')), '') is null then
      raise exception 'Choose a detected Windows printer queue first.';
    end if;
    if not exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(coalesce(v_agent.installed_printers,'[]'::jsonb)) = 'array'
             then coalesce(v_agent.installed_printers,'[]'::jsonb) else '[]'::jsonb end
      ) q
      where q->>'name' = p_printer_name
        and lower(coalesce(q->>'isVirtual','false')) <> 'true'
        and lower(coalesce(q->>'queueKind','physical')) <> 'virtual'
    ) then
      raise exception 'That queue is not a currently detected physical printer. Virtual queues are blocked.';
    end if;
  end if;

  select c.id into v_existing
  from private.device_agent_commands c
  where c.device_id = p_device_id
    and c.command_type = p_command_type
    and c.status in ('pending','claimed')
    and (p_command_type <> 'test_printer' or c.printer_name = p_printer_name)
  order by c.created_at desc
  limit 1;
  if v_existing is not null then return v_existing; end if;

  insert into private.device_agent_commands (
    organization_id, device_id, command_type, printer_name, requested_by
  ) values (
    p_organization_id, p_device_id, p_command_type, nullif(trim(p_printer_name),''), auth.uid()
  ) returning id into v_command_id;
  return v_command_id;
end;
$function$;

create or replace function public.poll_printkiosk_agent_command_v1(
  p_device_id uuid,
  p_secret_hash text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_command private.device_agent_commands%rowtype;
begin
  if length(coalesce(p_secret_hash,'')) <> 64 or not exists (
    select 1 from private.device_agent_credentials c
    where c.device_id = p_device_id and c.secret_hash = lower(p_secret_hash) and c.revoked_at is null
  ) then
    raise exception 'Laptop command authentication failed. This device is not paired or has been revoked.';
  end if;

  update private.device_agent_commands c
  set status = 'claimed', claimed_at = now(), updated_at = now()
  where c.id = (
    select pending.id
    from private.device_agent_commands pending
    where pending.device_id = p_device_id and pending.status = 'pending'
    order by pending.created_at
    for update skip locked
    limit 1
  )
  returning c.* into v_command;

  if v_command.id is null then return null; end if;
  return jsonb_build_object(
    'command_id', v_command.id,
    'command_type', v_command.command_type,
    'printer_name', v_command.printer_name,
    'created_at', v_command.created_at
  );
end;
$function$;

create or replace function public.complete_printkiosk_agent_command_v1(
  p_device_id uuid,
  p_secret_hash text,
  p_command_id uuid,
  p_status text,
  p_result jsonb default '{}'::jsonb
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if length(coalesce(p_secret_hash,'')) <> 64 or not exists (
    select 1 from private.device_agent_credentials c
    where c.device_id = p_device_id and c.secret_hash = lower(p_secret_hash) and c.revoked_at is null
  ) then
    raise exception 'Laptop command authentication failed. This device is not paired or has been revoked.';
  end if;
  if p_status not in ('completed','failed') then raise exception 'Invalid laptop command result.'; end if;
  update private.device_agent_commands c
  set status = p_status,
      result = case when jsonb_typeof(coalesce(p_result,'{}'::jsonb)) = 'object' then coalesce(p_result,'{}'::jsonb) else jsonb_build_object('detail', left(p_result::text,2000)) end,
      completed_at = now(), updated_at = now()
  where c.id = p_command_id and c.device_id = p_device_id and c.status = 'claimed';
  return found;
end;
$function$;

create or replace function public.get_printkiosk_agent_command_v1(
  p_command_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_command private.device_agent_commands%rowtype;
begin
  select c.* into v_command
  from private.device_agent_commands c
  where c.id = p_command_id
    and private.can_manage_org(c.organization_id);
  if v_command.id is null then raise exception 'The requested laptop check was not found or you do not have permission to view it.'; end if;
  return jsonb_build_object(
    'id',v_command.id,'command_type',v_command.command_type,'printer_name',v_command.printer_name,
    'status',v_command.status,'result',v_command.result,'created_at',v_command.created_at,
    'claimed_at',v_command.claimed_at,'completed_at',v_command.completed_at
  );
end;
$function$;

revoke all on function public.request_printkiosk_agent_command_v1(uuid,uuid,text,text) from public, anon;
revoke all on function public.poll_printkiosk_agent_command_v1(uuid,text) from public;
revoke all on function public.complete_printkiosk_agent_command_v1(uuid,text,uuid,text,jsonb) from public;
revoke all on function public.get_printkiosk_agent_command_v1(uuid) from public, anon;
grant execute on function public.request_printkiosk_agent_command_v1(uuid,uuid,text,text) to authenticated;
grant execute on function public.poll_printkiosk_agent_command_v1(uuid,text) to anon, authenticated;
grant execute on function public.complete_printkiosk_agent_command_v1(uuid,text,uuid,text,jsonb) to anon, authenticated;
grant execute on function public.get_printkiosk_agent_command_v1(uuid) to authenticated;
