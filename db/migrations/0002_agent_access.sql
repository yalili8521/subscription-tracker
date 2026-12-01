-- 0002_agent_access: personal access tokens for agents (the MCP endpoint) and agent-originated proposals.

-- A token lets an agent read the owner's data and, with the propose scope, add proposals to the review queue.
-- There is deliberately no scope that can decide a proposal: the CHECK below makes such a token impossible to store.
create table api_tokens (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null,
  name          text not null check (length(btrim(name)) between 1 and 80),
  -- sha256 of the token. The token itself is shown once at creation and never stored.
  token_hash    text not null unique,
  token_prefix  text not null,
  scopes        text[] not null check (cardinality(scopes) >= 1 and scopes <@ array['read', 'propose']::text[]),
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
create index api_tokens_user_idx on api_tokens (user_id, created_at desc);

-- Where a proposal came from, so the reviewer can tell an email import from an agent's suggestion.
alter table proposals
  add column origin text not null default 'gmail' check (origin in ('gmail', 'agent'));

-- Agents are their own kind of actor in the audit log.
alter table audit_log drop constraint audit_log_actor_type_check;
alter table audit_log
  add constraint audit_log_actor_type_check check (actor_type in ('user', 'model', 'system', 'agent'));
