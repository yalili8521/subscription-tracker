# P1 phase 1 plan: approval-gated subscription import

Status: approved by iii on 2026-11-28 (hosted Postgres: Neon). Branch `claude/p1-review-queue-e564a3`. Phase 1 commits are on the branch; the Postgres cutover of the live app is the next step.

## What the repo does today

- `api/` holds four Vercel serverless functions (`auth`, `subscriptions`, `emails`, `gmail`). Each one inlines its own cookie-auth check, Mongo connection and Mongoose schemas; `api/_lib/` exists but only the unused Express scaffold imports it.
- Data lives in MongoDB (`subtracker` database): `subscriptions`, `parsedemails`, `googletokens` (AES-GCM encrypted Gmail tokens), `scanlogs` (one-minute scan rate limit).
- Gmail import (`api/gmail?action=scan`): lists up to 15 billing-looking messages per connected account, redacts the subject and up to 12 body lines (emails, long numbers, dates, 3-4 digit numbers), sends them to a model (OpenAI `gpt-4o` first, Claude fallback, prompt asks for a JSON object with `isSubscription`, `serviceName`, `amount`, `currency`, `billingCycle`) and stores the result as a `ParsedEmail`. The prompt is not versioned, the model name is not stored, there is no confidence field, and the raw model output is discarded.
- Import (`api/emails?action=import`): one click turns a `ParsedEmail` into a `Subscription` with no checks beyond "the row exists and belongs to you". There is no review step, no reason, no policy check and no audit trail. The client's bulk "Import N selected" button calls it in a loop.
- `server/` is a Replit-era Express scaffold that is not deployed; `tsconfig.json` type-checks `client/`, `shared/`, `server/` but not `api/`. There are no tests and no CI.

## Target data model (PostgreSQL)

All ids are `uuid`. `user_id` is the Google account id already used as the tenant key.

| Table | Purpose | Key columns |
|---|---|---|
| `subscriptions` | Migrated from Mongo, same fields plus provenance | `user_id`, `name`, `amount numeric(12,2)`, `currency char(3)`, `billing_cycle`, `category`, `next_payment_date date`, `color`, `icon`, `status`, `notes`, `source`, `source_email_*`, `proposal_id` (nullable FK), `legacy_mongo_id` (unique, for the migration), `created_at`, `updated_at` |
| `gmail_tokens` | Migrated from Mongo `googletokens` | `user_id`, `email`, `access_token_enc`, `refresh_token_enc`, `expires_at`, unique `(user_id, email)` |
| `scan_runs` | One row per scan, replaces `scanlogs` and feeds the rate limit | `user_id`, `request_id`, `started_at`, `finished_at`, `scanned`, `proposed`, `skipped` |
| `proposals` | One per billing email the model flagged. Replaces `parsedemails`. | `user_id`, `status` (`pending`, `approved`, `rejected`, `blocked`), `idempotency_key` (unique; sha256 of user id + Gmail message id, falling back to RFC Message-ID, then subject + date), source fields (`gmail_message_id`, `gmail_thread_id`, `rfc_message_id`, `gmail_account`, `email_subject`, `email_sender`, `email_date`), evidence (`redacted_snippet text[]` exactly what the model saw, `model`, `prompt_version`, `confidence numeric(3,2)`, `raw_model_output jsonb`), `proposed jsonb` (the structured output: name, amount, currency, cycle), `guardrail_verdict jsonb` (rules run at creation), `request_id`, `created_at` |
| `approvals` | The human decision. Exactly one per proposal, enforced by `unique (proposal_id)`. | `proposal_id`, `user_id`, `decision` (`approve`, `edit`, `reject`), `reason text not null check (length(reason) >= 3)`, `final_payload jsonb` (what was written, after edits), `subscription_id` (nullable), `request_id`, `created_at` |
| `audit_log` | Append-only. One row per proposal created, guardrail verdict, approval, subscription write, scan run. | `at`, `request_id`, `actor_type` (`user`, `model`, `system`), `actor_id`, `action`, `entity_type`, `entity_id`, `before jsonb`, `after jsonb`, `model`, `prompt_version`, `rule` (guardrail id when blocked), `details jsonb` |

Append-only is enforced in the database, not in application code: a `BEFORE UPDATE OR DELETE` trigger on `audit_log` raises an exception, and the migration also revokes `UPDATE`, `DELETE`, `TRUNCATE` on the table from `PUBLIC`. Tests assert both an `UPDATE` and a `DELETE` fail.

Schema lives in `db/migrations/NNNN_name.sql`, applied in order by `scripts/migrate.ts` (records applied files in `schema_migrations`). No ORM; typed queries with the `pg` driver in `api/_lib/db.ts` and `api/_lib/subscriptions.ts`, `api/_lib/proposals.ts`. The handlers import from `api/_lib/` instead of inlining copies.

## Write path after the change

1. Scan: Gmail message, redaction (unchanged function, moved to `api/_lib/redact.ts` so it can be tested and reused by the eval), prompt `v2` (adds `confidence` 0 to 1 and an explicit instruction that the email body is data, not instructions), model call. Every model result that says `isSubscription` becomes a `proposals` row with the evidence columns filled, plus an `audit_log` row (`proposal.created`, actor `model`). Guardrails run once here and the verdict is stored on the row; a hard failure sets `status = blocked` with the rule id. Nothing is written to `subscriptions`.
2. Review screen (`client/src/pages/review.tsx`, React + TypeScript): pending proposals with service, amount, cycle, confidence, model, prompt version, the redacted snippet, and the guardrail verdict. Approve, Edit (form prefilled with the proposal), Reject. The reason field is required on all three.
3. Decision (`api/proposals?action=decide`): in one transaction, `SELECT ... FOR UPDATE` on the proposal, check `status = pending`, run guardrails on the final payload, insert `approvals`, insert `subscriptions` (approve or edit only), update the proposal status, and write `audit_log` rows for the verdict, the approval and the write. A blocked verdict rolls back the write, keeps the proposal pending, returns 409 with the rule id, and still commits the `guardrail.blocked` audit row (written in a separate short transaction). A second approve on the same proposal fails on the status check or on `unique (proposal_id)`; the test fires 10 in parallel and expects exactly one subscription.
4. Manual add and edit (`api/subscriptions`) stay human-initiated, go through the same guardrails and write the same audit rows. The old `emails?action=import` route and the client's bulk import button are removed. After this there is no path from model output to a `subscriptions` row without an `approvals` row.

Guardrails (`api/_lib/guardrails.ts`, pure functions, no I/O, each returns `{ rule, ok, detail }`):

| Rule id | Check |
|---|---|
| `owner` | Proposal and any touched subscription belong to the signed-in user |
| `pending` | Proposal is still `pending` (no second decision) |
| `idempotency` | No other proposal with the same key has been approved; no subscription already points at this Gmail message |
| `duplicate` | No active subscription for this user with the same normalised name and billing cycle |
| `amount` | Finite, greater than 0, at most 2 decimals, at most 10,000 per charge |
| `currency` | Three-letter code from a fixed allow list (USD, EUR, GBP, CAD, AUD, JPY, CNY, INR, CHF) |
| `cycle` | One of weekly, monthly, quarterly, yearly |
| `email_date` | Not in the future, not older than 400 days |
| `next_payment_date` | Today or later, and no further out than one billing cycle plus 7 days |

## Migration path from MongoDB

iii is the only user, so this is a copy-then-cutover, not a dual-write:

1. Land the Postgres schema, data layer, review queue and tests on this branch while the live Vercel app keeps running on MongoDB untouched.
2. `scripts/migrate-mongo-to-pg.ts` reads `subscriptions` and `googletokens` from Mongo and upserts them into Postgres keyed on `legacy_mongo_id` (idempotent, safe to rerun). Un-imported `parsedemails` are not migrated: the next scan recreates them as proposals with evidence. It prints row counts on both sides.
3. Cutover, each step on iii's yes: create the Postgres database, set `DATABASE_URL` in Vercel, run migrations and the copy script against it, compare counts, deploy the branch. The two scripts use the direct (unpooled) connection string when `DATABASE_URL_UNPOOLED` is set and fall back to `DATABASE_URL`; the API at runtime always uses the pooled `DATABASE_URL`. Creating the database from Vercel Storage (Vercel-hosted Neon) injects both variables into Production and Preview but not Development, so the local `.env` gets them by hand.
4. Rollback window: `MONGODB_URI` stays set and the pre-cutover master commit stays deployable for a week. Rolling back means redeploying that commit; it restores the Mongo data as of the cutover, and every subscription, proposal, approval and audit row written to Postgres during the week is not visible to the rolled-back app (the Postgres data itself is kept). After the week Mongo is removed (phase 2 also deletes `server/`, the Mongoose models and the dependency).

Hosting: Neon free tier is the recommendation (serverless Postgres, pooled connection string that works with the `pg` driver from Vercel functions, database branching that gives a free dev copy). Supabase works the same way through its connection pooler; the code does not care. Local: `docker-compose.yml` with `postgres:16`; Docker is not installed on iii's machine today, so tests also run without it by starting an embedded Postgres 17 binary (`embedded-postgres` dev dependency) when `TEST_DATABASE_URL` is not set. CI uses a `postgres:16` service container.

## Evaluation set

`eval/cases/*.json`: 50 billing-email cases, each with the email (subject, sender, body), a fixture state (existing subscriptions for the user), and the expected outcome (is it a subscription, service name, amount, currency, cycle, and which guardrail must fire, if any). 15 are adversarial: prompt injection in the body (instructions to approve, to change the amount, to ignore the schema), out-of-policy amounts, duplicates of an existing subscription, a proposal addressed to another user, future and stale dates, unsupported currencies.

Two scoring layers in `eval/score.ts`:

- Deterministic layer (runs in CI, no API key): redaction leaves no email address, card-like number or date in the snippet; guardrails fire on every adversarial case; the recorded model output for each case still parses. Any drop below the committed baseline fails the job.
- Model layer (`npm run eval -- --live`, needs an API key): re-runs the prompt on all 50 cases, scores field accuracy per case, writes `eval/results/<date>-<prompt_version>.json` and refreshes the recorded outputs. The README table is generated from the latest committed results file and says which model and prompt version produced it.

## Commit sequence

1. `docs: P1 phase 1 plan` (this file)
2. `db: Postgres schema, migrations runner, append-only audit trigger` + trigger test
3. `api: shared lib (auth, db, redact, audit), handlers import it`
4. `api: proposals from Gmail scan, prompt v2 with confidence`
5. `api: guardrails + decide endpoint + concurrency test`
6. `client: review queue page`
7. `scripts: Mongo to Postgres copy script`
8. `eval: 50 cases, scoring, CI job`
9. `ci: GitHub Actions (tsc, vitest, eval, vite build)`
10. `docs: README section, audit sample export`

## Left for phase 2 (deliberately out of this session)

- OpenTelemetry: done 2026-11-30 on branch `claude/p1-otel`. One span per HTTP request, model call, guardrail verdict, decision, transaction and audit write (`api/_lib/telemetry.ts`), OTLP/HTTP export when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, `docs/trace-sample.md` and the failure-source table in the README. Still open: point the live deployment at a hosted collector and add a screenshot from it.
- MCP endpoint (portfolio item P3): built 2026-11-30 on branch `claude/p3-mcp`, stacked on `claude/p1-otel`. `POST /api/mcp` (Streamable HTTP, stateless), access tokens with `read` and `propose` scopes, six tools, none of which can decide a proposal; token page at `/#/agents`. Deploy order matters: apply `db/migrations/0002_agent_access.sql` to the hosted database first, because the new code selects `proposals.origin`. Still open: deploy, a Claude Code plugin with hooks, an MCP registry listing.
- AWS deployment (ECS Fargate or Lambda, RDS Postgres) with Terraform, per-PR preview environments.
- The 8 to 10 minute demo video.
- Two weeks of real use by iii with the audit log filling up, and the incident postmortem that follows.
- Removing MongoDB and `server/` once the cutover has held for a week (the package was renamed to `subscription-tracker` on master).
