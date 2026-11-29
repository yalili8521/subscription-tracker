-- 0001_init: core tables for the approval-gated subscription import.
-- Applied by scripts/migrate.ts inside one transaction.

create table subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  user_id              text not null,
  name                 text not null,
  amount               numeric(12,2) not null check (amount >= 0),
  currency             char(3) not null default 'USD',
  billing_cycle        text not null check (billing_cycle in ('weekly', 'monthly', 'quarterly', 'yearly')),
  category             text not null,
  next_payment_date    date not null,
  color                text not null default '#01696F',
  icon                 text not null default 'credit-card',
  status               text not null default 'active' check (status in ('active', 'paused', 'cancelled')),
  notes                text,
  source               text not null default 'manual',
  source_email_url     text,
  source_email_subject text,
  source_email_sender  text,
  source_email_date    text,
  proposal_id          uuid,
  legacy_mongo_id      text unique,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index subscriptions_user_idx on subscriptions (user_id);

create table gmail_tokens (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null,
  email             text not null,
  access_token_enc  text not null,
  refresh_token_enc text not null,
  expires_at        bigint not null,
  legacy_mongo_id   text unique,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (user_id, email)
);

create table scan_runs (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  request_id  text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  scanned     integer not null default 0,
  proposed    integer not null default 0,
  skipped     integer not null default 0
);
create index scan_runs_user_started_idx on scan_runs (user_id, started_at desc);

-- One row per billing email the model flagged. Nothing here is a subscription yet.
create table proposals (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null,
  status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'blocked')),
  idempotency_key   text not null unique,
  gmail_message_id  text,
  gmail_thread_id   text,
  rfc_message_id    text,
  gmail_account     text,
  email_subject     text not null,
  email_sender      text not null,
  email_date        date not null,
  -- Evidence: exactly what the model saw and said.
  redacted_snippet  text[] not null default '{}',
  model             text not null,
  prompt_version    text not null,
  confidence        numeric(3,2) check (confidence between 0 and 1),
  raw_model_output  jsonb,
  -- The structured output turned into a proposed subscription (name, amount, currency, cycle).
  proposed          jsonb not null,
  guardrail_verdict jsonb,
  request_id        text not null,
  created_at        timestamptz not null default now(),
  decided_at        timestamptz
);
create index proposals_user_status_idx on proposals (user_id, status, created_at desc);

-- The human decision. unique (proposal_id) makes a second decision impossible at the database level.
create table approvals (
  id              uuid primary key default gen_random_uuid(),
  proposal_id     uuid not null unique references proposals (id),
  user_id         text not null,
  decision        text not null check (decision in ('approve', 'edit', 'reject')),
  reason          text not null check (length(btrim(reason)) >= 3),
  final_payload   jsonb,
  subscription_id uuid references subscriptions (id),
  request_id      text not null,
  created_at      timestamptz not null default now()
);

alter table subscriptions
  add constraint subscriptions_proposal_fk foreign key (proposal_id) references proposals (id);

-- Append-only audit log. Every proposal, guardrail verdict, approval and write adds a row.
create table audit_log (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  request_id     text not null,
  actor_type     text not null check (actor_type in ('user', 'model', 'system')),
  actor_id       text not null,
  action         text not null,
  entity_type    text not null,
  entity_id      text,
  before         jsonb,
  after          jsonb,
  model          text,
  prompt_version text,
  rule           text,
  details        jsonb
);
create index audit_log_entity_idx on audit_log (entity_type, entity_id);
create index audit_log_request_idx on audit_log (request_id);
create index audit_log_actor_idx on audit_log (actor_id, at desc);

-- The database, not the application, rejects any change to an audit row.
create function audit_log_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only: % rejected', tg_op
    using errcode = 'P0001', hint = 'Insert a new row instead of changing an existing one.';
end
$$;

create trigger audit_log_no_update
  before update on audit_log
  for each row execute function audit_log_immutable();

create trigger audit_log_no_delete
  before delete on audit_log
  for each row execute function audit_log_immutable();

create trigger audit_log_no_truncate
  before truncate on audit_log
  for each statement execute function audit_log_immutable();

revoke update, delete, truncate on audit_log from public;
