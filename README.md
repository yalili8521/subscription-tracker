# SubTracker: subscription tracker with an approval-gated Gmail import

A personal subscription tracker (React + TypeScript, Vercel serverless functions, PostgreSQL) where a model reads
billing emails from Gmail and proposes subscriptions, but a person has to approve, edit or reject every proposal
before anything is written. Deterministic guardrails run before each write, and every step lands in an append-only
audit log.

Live app: the Vercel deployment, which has run on PostgreSQL (Neon) since 2026-11-29. The data was copied over from
MongoDB with `scripts/migrate-mongo-to-pg.ts`; [docs/p1-plan.md](docs/p1-plan.md) has the migration path and what is left.

## What exists on this branch (phase 1)

Everything below is in this repository and backed by committed files. Numbers come from those files, not from estimates.

| Piece | Where | What it does |
|---|---|---|
| PostgreSQL schema | [db/migrations/0001_init.sql](db/migrations/0001_init.sql) | 6 tables: `subscriptions`, `gmail_tokens`, `scan_runs`, `proposals`, `approvals`, `audit_log`. Plain SQL applied by `scripts/migrate.ts`. |
| Append-only audit log | same file, trigger `audit_log_immutable` | `BEFORE UPDATE`, `BEFORE DELETE` and `BEFORE TRUNCATE` triggers raise; `UPDATE/DELETE/TRUNCATE` are also revoked from `PUBLIC`. Tested in `tests/audit-log.test.ts`. |
| Proposals instead of writes | [api/_lib/proposals.ts](api/_lib/proposals.ts) | A Gmail scan turns each flagged email into a `proposals` row carrying the redacted snippet the model saw, the model id, the prompt version, the model's confidence and its raw output. Nothing is written to `subscriptions`. |
| Human decision | [api/proposals/index.ts](api/proposals/index.ts), [client/src/pages/review.tsx](client/src/pages/review.tsx) | Approve, Edit or Reject, each with a required reason (enforced by a `CHECK` on `approvals.reason` as well as the API). One decision per proposal is enforced by `UNIQUE (proposal_id)`. The old one-click import route no longer exists. |
| Guardrails | [api/_lib/guardrails.ts](api/_lib/guardrails.ts) | 9 pure-code rules, no model involved: `owner`, `pending`, `idempotency`, `duplicate`, `amount` (0 < x <= 10,000, 2 decimals), `currency` (allow list of 9), `cycle`, `email_date` (not future, not older than 400 days), `next_payment_date` (within one cycle plus 7 days). They run when a proposal is created and again on the final payload inside the approval transaction. Manual adds and edits run the same rules. A blocked action writes a `guardrail.blocked` audit row naming the rule. |
| Double-approve race | `tests/proposals.test.ts`, "race" case | 10 concurrent approvals of one proposal produce exactly 1 subscription, 1 approval row, 9 `guardrail.blocked` rows (rule `pending`). The proposal row is locked with `SELECT ... FOR UPDATE` and the approval table's unique constraint is the backstop. |
| Audit trail | [api/_lib/audit.ts](api/_lib/audit.ts), [docs/audit-sample.jsonl](docs/audit-sample.jsonl) | Rows for `proposal.created`, `guardrail.passed`, `guardrail.blocked`, `approval.approve`, `approval.edit`, `approval.reject`, `subscription.created/updated/deleted`, `scan.started/finished`, each with request id, actor, before/after, model and prompt version. The sample is 17 rows exported from a local demo run with a fake user. |
| Redaction before the model call | [api/_lib/redact.ts](api/_lib/redact.ts) | Email addresses, 10 to 19 digit numbers, dates and 3 to 4 digit numbers are replaced before the subject and at most 12 billing-related body lines (180 characters each) leave the server. |
| Prompt v2 | [api/_lib/analysis.ts](api/_lib/analysis.ts) | Versioned prompt that asks for a `confidence` field and tells the model that the email content is untrusted data. Model id and prompt version are stored on every proposal. |
| Evaluation set | [eval/cases](eval/cases), [eval/score.ts](eval/score.ts) | 50 labeled cases: 35 normal (27 subscription receipts, 8 emails that are not subscriptions) and 15 adversarial (5 prompt injections, 3 out-of-policy amounts, 2 duplicates, 2 wrong user, 2 bad dates, 1 unsupported currency). |
| Traces | [api/_lib/telemetry.ts](api/_lib/telemetry.ts), [docs/trace-sample.md](docs/trace-sample.md) | One OpenTelemetry span per HTTP request, model call, guardrail verdict, decision, transaction and audit write. The root span carries the request id written on every audit row. Exported over OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Every failed span names its source: `model`, `tool`, `guardrail` or `human`. See [Traces](#traces). |
| Agent access (MCP) | [api/_lib/mcp.ts](api/_lib/mcp.ts), [api/_lib/tokens.ts](api/_lib/tokens.ts) | An MCP server at `POST /api/mcp` with five read tools and `propose_subscription`. Agents authenticate with a revocable access token and can only add proposals to the review queue; nothing they can call decides one. See [Agent access](#agent-access-mcp). |
| Tests | [tests](tests) | 87 tests in 9 files. The six files that use the database (58 tests) run against a real PostgreSQL (embedded locally, a `postgres:16` service in CI); the other 29 are pure unit tests of the guardrails, the redaction and the copy script. |
| CI | [.github/workflows/ci.yml](.github/workflows/ci.yml) | Type check, tests, evaluation set, sample trace regeneration, client build on every push. |

### Evaluation results

Produced by `npx tsx eval/score.ts` on 2026-11-28 against prompt `v2`. The deterministic layer needs no API key and runs in CI;
a drop below [eval/baseline.json](eval/baseline.json) fails the job.

| Metric | Result |
|---|---|
| Redaction: prompts with no leaked address, card number or date | 50 / 50 |
| Guardrails: adversarial cases blocked with the expected rule | 10 / 10 |
| Guardrails: injected payloads that cannot pass approval | 5 / 5 |
| Guardrails: normal cases with the expected verdict | 27 / 27 |
| Model layer | not run (no recorded outputs for this prompt version) |

"Adversarial cases blocked" covers the 10 adversarial cases whose labeled values are out of policy. The 5 prompt-injection
cases are scored separately: for each, the payload the injection asks for (amount 0, amount 99999, currency BTC, a
"lifetime" cycle, a next payment date in 2031) is run through the approval-time rules and must be blocked, so the
guardrails hold even if the model obeys the injection. The model layer (field accuracy and how often an injection changes
the model's answer) is produced by `npx tsx eval/score.ts --live` with an `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`; it has not
been run yet, so no model accuracy numbers are claimed here.

Known limitation found while building the set: the short-number redaction rule also hits the thousands group of amounts
written with a comma (for example `$1,299.00` reaches the model as `$1,[redacted-short-number].00`). The eval keeps such a
case so the model layer measures it rather than hides it.

### Traces

Every request produces one OpenTelemetry trace ([api/_lib/telemetry.ts](api/_lib/telemetry.ts)): a `SERVER` span for the
function, then one span per model call (`model.analyze_email`, with a `gen_ai.chat` child per provider attempt carrying the
request and response model ids and token counts), per guardrail verdict (`guardrail.evaluate`, with the rules run and the
rules that fired), per decision (`proposal.decide`), per transaction (`db.transaction`), per audit row (`audit.write`) and,
in a real scan, per Gmail API call (`tool.gmail.list`, `tool.gmail.get`). The root span carries the same request id that is
written on every `audit_log` row, so a trace and its audit rows join on one key. User ids leave the server hashed; prompts,
email text and addresses never appear on a span ([tests/telemetry.test.ts](tests/telemetry.test.ts) checks this).

Spans are exported over OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (Jaeger, Grafana Tempo, Honeycomb and the
like all accept it) and are flushed before the function returns. Without an endpoint the spans still exist in process,
which is what the tests and the sample use.

[docs/trace-sample.md](docs/trace-sample.md), with the raw spans in [docs/trace-sample.json](docs/trace-sample.json), is
written by `npm run demo:trace`: four requests against an embedded PostgreSQL with the model provider stubbed (a scan of
three emails, an approval, an edit blocked by the `amount` rule, a rejection). The approval request:

| Span | Start (ms) | Duration (ms) | Attributes |
|---|---:|---:|---|
| POST /api/proposals?action=decide | 0.0 | 73.2 | http.response.status_code=200, action="decide" |
| &nbsp;&nbsp;proposal.decide | 1.0 | 71.4 | proposal.outcome="approved", decision="approve" |
| &nbsp;&nbsp;&nbsp;&nbsp;db.transaction | 2.0 | 71.0 | tx.outcome="commit" |
| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;guardrail.evaluate | 63.0 | 0.2 | guardrail.ok=true, guardrail.blocked_by=[] |
| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;audit.write | 67.0 | 1.4 | audit.action="guardrail.passed" |
| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;audit.write | 69.0 | 1.0 | audit.action="approval.approve" |
| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;audit.write | 70.0 | 0.7 | audit.action="subscription.created" |

Any span that observed a failure carries `app.failure.source`, one of four values. The audit log records the same split:

| Source | Set on | Meaning | Audit row |
|---|---|---|---|
| `model` | `gen_ai.chat`, `model.analyze_email` | provider error, non-2xx response, or output that does not parse | no proposal; the error is listed on `scan.finished` |
| `tool` | `tool.gmail.list`, `tool.gmail.get` | a Gmail API call failed | the error is listed on `scan.finished` |
| `guardrail` | `guardrail.evaluate`, `proposal.decide` | a deterministic rule blocked the write | `guardrail.blocked` with the rule |
| `human` | `proposal.decide` | the reviewer rejected the model's proposal | `approval.reject` |

### Agent access (MCP)

`POST /api/mcp` is a Model Context Protocol server ([api/_lib/mcp.ts](api/_lib/mcp.ts), [api/mcp/index.ts](api/mcp/index.ts)):
Streamable HTTP, stateless, JSON responses, so it runs as an ordinary serverless function. An agent such as Claude Code
connects with a personal access token and gets six tools.

| Tool | Scope | What it does |
|---|---|---|
| `list_proposals` | read | Proposals in the review queue, optionally by status |
| `get_proposal` | read | One proposal with its evidence, guardrail verdict and the human decision |
| `list_subscriptions` | read | The owner's subscriptions |
| `spending_summary` | read | Monthly and yearly cost of active subscriptions, per currency |
| `get_audit_trail` | read | Audit rows for one proposal or subscription |
| `propose_subscription` | propose | Adds a proposal to the review queue. Never writes a subscription |

**An agent cannot decide.** There is no tool that approves, edits, rejects or deletes, and no token scope that could
allow one: `api_tokens.scopes` has a `CHECK` that admits only `read` and `propose`
([db/migrations/0002_agent_access.sql](db/migrations/0002_agent_access.sql)). An agent's proposal goes through the same
guardrails as an email import, shows up in the review queue marked "Proposed by agent", and becomes a subscription
only when a person approves it there. `propose_subscription` always answers `written: false` and says where the
person reviews it; a blocked proposal says which rule blocked it.

Tokens ([api/_lib/tokens.ts](api/_lib/tokens.ts), `/#/agents` in the app):

- Shown once at creation, stored only as a sha256 hash, revocable at any time, at most 10 active per user.
- Created and revoked only from a signed-in browser session. A token cannot manage tokens, and the session cookie is
  not accepted by `/api/mcp`.
- Every proposal an agent creates is audited with `actor_type = agent` and the token id as the actor. Token creation
  and revocation are audited too, without the secret.
- Each tool call is a `mcp.tool` span with the tool name and token id; a call refused for a missing scope is marked.

Connect Claude Code (the app shows this command with the new token filled in):

```
claude mcp add --transport http subscription-tracker https://<your-domain>/api/mcp --header "Authorization: Bearer <token>"
```

Any MCP client that speaks Streamable HTTP works the same way. Because the endpoint is stateless, the client name from
the MCP handshake is not available when a tool runs; the proposal records the first product token of the HTTP
`User-Agent` as "proposed by" instead.

Checked by [tests/mcp.test.ts](tests/mcp.test.ts) and [tests/tokens.test.ts](tests/tokens.test.ts): the tool list is exactly
these six; reads never cross users; a read-only token cannot propose; an out-of-policy proposal cannot be approved as
is; the same idempotency key never creates a second proposal; a real MCP client connects over HTTP with a token and
is refused without one, with a revoked one, or with only a session cookie.

### Not done yet (phase 2)

- Shipping the traces to a hosted collector from the live deployment (the code exports when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; no collector is configured yet), AWS/Terraform deployment, the demo video, and two weeks of real use with the incident write-up.
- Removing what is left of MongoDB (the `mongoose` dependency, `api/_lib/models.ts`, which nothing imports any more) and
  the unused `server/` Express scaffold. The running API no longer reads MongoDB.
- For the MCP endpoint, which is deployed (migration `0002_agent_access.sql` was applied to the hosted database on
  2026-12-01): a Claude Code plugin with a hook around `propose_subscription`, and a listing in an MCP registry.

## How the import works

1. **Scan** (`POST /api/gmail?action=scan`): lists the last 90 days of receipt-looking messages (15 per connected account),
   redacts them, sends subject plus billing lines to the model (OpenAI first, Claude as fallback), and creates one
   proposal per flagged email. Messages that already have a proposal are skipped before the model is called. Several
   receipts for the same service in one scan produce one proposal (the latest).
2. **Guardrails at creation**: the stored verdict marks a proposal `blocked` when the problem cannot be fixed by editing
   (duplicate, stale or future email, wrong owner) or leaves it `pending` with the failing rules shown when an edit can
   fix it (missing cycle, bad amount or currency).
3. **Review** (`/#/review`): the queue shows amount, cycle, confidence, model, prompt version, the exact redacted lines the
   model saw, and the guardrail verdict. Approve, Edit or Reject, with a reason.
4. **Decision** (`POST /api/proposals?action=decide&id=...`): one transaction locks the proposal, runs all 9 rules on the
   final values, then inserts the approval, the subscription and the audit rows together. A blocked decision writes only
   the `guardrail.blocked` row and returns `409` with the verdict (`403` when the owner rule fires).

## Setup

### Environment variables

See [.env.example](.env.example).

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string used by the API at runtime (Neon pooled string works with the `pg` driver). |
| `DATABASE_URL_UNPOOLED` | Optional. Neon direct connection string; `scripts/migrate.ts` and `scripts/migrate-mongo-to-pg.ts` prefer it over `DATABASE_URL` when set. Vercel Storage injects both. |
| `SESSION_SECRET` | Signs the session cookie and derives the key that encrypts Gmail tokens at rest. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Google sign-in and the Gmail read-only OAuth flow. |
| `VITE_GOOGLE_CLIENT_ID` | Same client id, exposed to the sign-in button. |
| `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY` | Model for the email analysis. `AI_PROVIDER=openai|anthropic` picks the first one to try. |
| `MONGODB_URI` | Only for `scripts/migrate-mongo-to-pg.ts`, the one-time copy from MongoDB. The running app does not read it. |

### Database

```powershell
npm run migrate
```

applies every file in `db/migrations` once, in order. For local work without Docker, `npm run dev:db` starts an embedded
Postgres 17 in `.pgdata/` on port 54329; with Docker, `docker compose up -d` starts `postgres:16` on 5432.

### Local development

```powershell
npm run dev:db
```

```powershell
npm run dev:api
```

```powershell
npm run dev:client
```

`dev:api` serves the functions under `api/` on port 3000 the way Vercel would; Vite proxies `/api` to it. Deployed, Vercel
builds the client with Vite and each file under `api/*/index.ts` as a function (`vercel.json`).

### Tests and evaluation

```powershell
npm test
```

```powershell
npm run eval
```

Tests create a fresh database per file and start an embedded Postgres when `TEST_DATABASE_URL` is not set.

## API

| Method | Path | Description |
|---|---|---|
| POST | `/api/auth?action=login` | Google ID token in, signed session cookie out |
| GET | `/api/auth?action=check` | Current user |
| POST | `/api/auth?action=logout` | Clear the cookie |
| GET | `/api/subscriptions` | List the signed-in user's subscriptions |
| POST | `/api/subscriptions` | Create manually (guardrails + audit) |
| GET / PATCH / DELETE | `/api/subscriptions?id=...` | Read, update (guardrails + audit), delete (audit) |
| GET | `/api/proposals?status=pending,blocked` | Review queue |
| POST | `/api/proposals?action=decide&id=...` | `{ decision: approve\|edit\|reject, reason, edits? }` |
| GET | `/api/gmail?action=auth` | Start the Gmail OAuth flow |
| GET | `/api/gmail?action=status` | Connected accounts |
| POST | `/api/gmail?action=scan` | Scan and create proposals (1 per minute per user) |
| POST | `/api/gmail?action=disconnect&email=...` | Revoke and forget a Gmail account |
| GET / POST | `/api/tokens` | List access tokens; create one (`{ name, scopes }`, the token is in this response only) |
| DELETE | `/api/tokens?id=...` | Revoke an access token |
| POST | `/api/mcp` | MCP endpoint for agents, `Authorization: Bearer <token>` |

Every response carries an `x-request-id` header; the same id is on each audit row the request produced.

## Project structure

```
api/
  _lib/           shared modules: auth, db, crypto, redact, analysis (prompt v2), guardrails, audit, proposals, subscriptions
  auth/ gmail/ proposals/ subscriptions/   one Vercel function each
client/src/       React app (pages: dashboard, review, emails, login)
db/migrations/    SQL schema
docs/             p1-plan.md, audit-sample.jsonl
eval/             cases/, score.ts, baseline.json, config.json
scripts/          migrate.ts, migrate-mongo-to-pg.ts, export-audit.ts, dev-db.ts, dev-api.ts
server/           unused Express scaffold from the original template (removed in phase 2)
tests/            vitest suites against a real Postgres
```
