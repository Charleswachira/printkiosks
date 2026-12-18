-- PrintKiosk: additive M-Pesa ledger. This migration does not reset or rewrite
-- organizations, locations, printers, print_jobs, customer files, or existing payments.
create table if not exists public.mpesa_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  job_id uuid not null references public.print_jobs(id) on delete restrict,
  initiated_by uuid not null references auth.users(id) on delete restrict,
  amount bigint not null check (amount > 0),
  currency text not null default 'KES' check (currency = 'KES'),
  phone_number text not null check (phone_number ~ '^254[17][0-9]{8}$'),
  account_reference text not null,
  checkout_request_id text unique,
  merchant_request_id text,
  receipt_number text,
  result_code text,
  result_description text,
  status text not null default 'created'
    check (status in ('created','initiated','pending','paid','failed','cancelled','expired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists mpesa_attempts_org_created_idx
  on public.mpesa_payment_attempts (organization_id, created_at desc);
create index if not exists mpesa_attempts_job_created_idx
  on public.mpesa_payment_attempts (job_id, created_at desc);
create index if not exists mpesa_attempts_status_idx
  on public.mpesa_payment_attempts (status, created_at desc);
create unique index if not exists mpesa_attempts_receipt_unique_idx
  on public.mpesa_payment_attempts (receipt_number)
  where receipt_number is not null;

-- Prevent two managers from sending duplicate active STK prompts for one order.
create unique index if not exists mpesa_attempts_one_active_per_job_idx
  on public.mpesa_payment_attempts (job_id)
  where status in ('created', 'initiated', 'pending');

alter table public.mpesa_payment_attempts enable row level security;
revoke all on public.mpesa_payment_attempts from anon, authenticated;
grant select on public.mpesa_payment_attempts to authenticated;

-- Read access is limited to managers of the same business. Writes are performed
-- only by Edge Functions using the Supabase secret key, never by browser clients.
drop policy if exists "Managers can read business M-Pesa attempts" on public.mpesa_payment_attempts;
create policy "Managers can read business M-Pesa attempts"
  on public.mpesa_payment_attempts
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.organization_members as member
      where member.organization_id = mpesa_payment_attempts.organization_id
        and member.user_id = auth.uid()
        and member.role in ('owner', 'regional_manager', 'branch_manager')
    )
  );
