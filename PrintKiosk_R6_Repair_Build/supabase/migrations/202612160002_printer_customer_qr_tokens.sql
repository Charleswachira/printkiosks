-- PrintKiosk customer-facing QR identity for every physical printer.
-- Additive and safe for existing installations: old printer rows are backfilled;
-- no existing business, station, printer, order or document is deleted.

alter table public.printers
  add column if not exists qr_token text;

-- Preserve a pre-existing UUID column as UUID, or a text/varchar column as text.
-- Both use the same canonical UUID v4 token shape accepted by the public RPC.
do $$
declare
  qr_data_type text;
begin
  select data_type into qr_data_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'printers' and column_name = 'qr_token';

  if qr_data_type = 'uuid' then
    execute 'alter table public.printers alter column qr_token set default gen_random_uuid()';
    execute 'update public.printers set qr_token = gen_random_uuid() where qr_token is null or length(btrim(qr_token::text)) < 32';
  else
    execute 'alter table public.printers alter column qr_token set default gen_random_uuid()::text';
    execute 'update public.printers set qr_token = gen_random_uuid()::text where qr_token is null or length(btrim(qr_token::text)) < 32';
  end if;
end $$;

create unique index if not exists printers_customer_qr_token_unique_idx
  on public.printers (qr_token)
  where qr_token is not null;

comment on column public.printers.qr_token is
  'High-entropy, permanent customer portal token used by resolve_printkiosk_printer; never expose other printer identifiers as public tokens.';
