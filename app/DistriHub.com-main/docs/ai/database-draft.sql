-- Historical draft. The runtime migration is 20261213194721_distrihub_ai_runtime.sql.
-- No grants to browser roles: all access must go through a verified server endpoint.
begin;
create schema if not exists distrihub_ai;
revoke all on schema distrihub_ai from public, anon, authenticated;
create table distrihub_ai.company_settings (
  company_id uuid primary key references public.partner_profiles(id) on delete cascade,
  enabled boolean not null default false,
  monthly_request_limit integer not null default 0 check (monthly_request_limit between 0 and 1000000),
  monthly_budget_microusd bigint not null default 0 check (monthly_budget_microusd >= 0),
  updated_at timestamptz not null default now()
);
create table distrihub_ai.request_ledger (
  request_id uuid primary key,
  company_id uuid not null references distrihub_ai.company_settings(company_id) on delete cascade,
  actor_id uuid not null,
  capability text not null check (capability in ('stock_read','price_read','quote_draft','analytics_read')),
  state text not null default 'reserved' check (state in ('reserved','completed','failed','uncertain')),
  reserved_microusd bigint not null check (reserved_microusd >= 0),
  actual_microusd bigint check (actual_microusd >= 0),
  input_tokens bigint check (input_tokens >= 0),
  output_tokens bigint check (output_tokens >= 0),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index ai_ledger_company_created_idx on distrihub_ai.request_ledger(company_id,created_at);
alter table distrihub_ai.company_settings enable row level security;
alter table distrihub_ai.request_ledger enable row level security;
revoke all on all tables in schema distrihub_ai from public, anon, authenticated;
commit;
-- No prompts, customer messages or API keys are stored.
-- Before activation: verify owner/PIN session, subscription entitlement and branch scope server-side.
-- Reserve request and worst-case cost atomically under company lock before provider call.
-- Add explicit server-only access, reconciliation, retention and cross-tenant tests.
