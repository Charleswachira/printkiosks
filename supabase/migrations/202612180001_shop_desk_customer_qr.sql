-- PrintKiosk shop-desk customer QR routing.
-- Additive only: existing station, printer, customer and job records are preserved.
-- The public QR belongs to a shop desk (station), not an individual printer.
-- Existing printer.qr_token values remain internal routing tokens for the current
-- create_printkiosk_public_printer_job RPC and are no longer printed as customer labels.

alter table public.stations
  add column if not exists customer_qr_token uuid default gen_random_uuid();

update public.stations
set customer_qr_token = gen_random_uuid()
where customer_qr_token is null;

alter table public.stations
  alter column customer_qr_token set default gen_random_uuid();

alter table public.stations
  alter column customer_qr_token set not null;

create unique index if not exists stations_customer_qr_token_unique_idx
  on public.stations (customer_qr_token);

comment on column public.stations.customer_qr_token is
  'Permanent public customer QR identity for this shop desk. Resolves dynamically to currently connected, physical, test-verified printer queues on the paired shop laptop.';

create or replace function public.resolve_printkiosk_station(p_station_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_station record;
  v_printer_tokens jsonb;
begin
  select s.id, s.name, s.location_id, l.name as branch_name, l.town
    into v_station
  from public.stations s
  join public.locations l on l.id = s.location_id
  where s.customer_qr_token = p_station_token
    and coalesce(s.status, 'active') not in ('disabled', 'maintenance')
  limit 1;

  if not found then
    return null;
  end if;

  -- Only queues mapped to this desk, physically discovered by a live paired
  -- laptop and explicitly test-verified by an owner/manager are eligible.
  select coalesce(
    jsonb_agg(to_jsonb(p.qr_token::text) order by p.is_default desc, p.created_at asc),
    '[]'::jsonb
  )
  into v_printer_tokens
  from public.printers p
  where p.station_id = v_station.id
    and p.qr_token is not null
    and coalesce(p.status, '') = 'online'
    and nullif(btrim(coalesce(p.capabilities->>'local_printer_name', '')), '') is not null
    and nullif(btrim(coalesce(p.capabilities->>'agent_device_id', '')), '') is not null
    and lower(coalesce(p.capabilities->>'queue_kind', p.capabilities->>'detected_queue_kind', 'physical')) <> 'virtual'
    and lower(coalesce(p.capabilities->>'is_virtual', 'false')) not in ('true', '1', 'yes')
    and nullif(p.capabilities->>'physical_test_verified_at', '') is not null
    and p.capabilities->>'physical_test_verified_name' = p.capabilities->>'local_printer_name'
    and exists (
      select 1
      from public.device_agents a
      where a.station_id = v_station.id
        and a.status = 'online'
        and a.last_seen_at >= now() - interval '2 minutes'
        and a.device_id::text = p.capabilities->>'agent_device_id'
        and exists (
          select 1
          from jsonb_array_elements(
            case when jsonb_typeof(a.installed_printers) = 'array'
              then a.installed_printers else '[]'::jsonb end
          ) as q(item)
          where q.item->>'name' = p.capabilities->>'local_printer_name'
            and lower(coalesce(q.item->>'isVirtual', 'false')) not in ('true', '1', 'yes')
            and lower(coalesce(q.item->>'workOffline', 'false')) not in ('true', '1', 'yes')
            and lower(coalesce(q.item->>'status', '')) not in ('offline', 'error', 'paused', 'paperjam', 'paper jam')
            and (nullif(p.capabilities->>'detected_port', '') is null or q.item->>'portName' = p.capabilities->>'detected_port')
            and (nullif(p.capabilities->>'detected_pnp_instance_id', '') is null or q.item->>'pnpDeviceInstanceId' = p.capabilities->>'detected_pnp_instance_id')
        )
    );

  return jsonb_build_object(
    'station_id', v_station.id,
    'station_name', v_station.name,
    'branch_name', v_station.branch_name,
    'town', v_station.town,
    'printer_tokens', v_printer_tokens
  );
end;
$$;

revoke all on function public.resolve_printkiosk_station(uuid) from public;
grant execute on function public.resolve_printkiosk_station(uuid) to anon, authenticated;
