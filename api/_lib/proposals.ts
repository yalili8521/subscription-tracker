// Proposals: what the model suggested, the evidence, and the human decision that turns one into a subscription.
import type pg from "pg";
import crypto from "crypto";
import { z } from "zod";
import { HttpError, withTransaction, type Queryable } from "./db.js";
import { writeAudit } from "./audit.js";
import { type AnalysisResult, BILLING_CYCLES, type BillingCycle } from "./analysis.js";
import { evaluate, nextPaymentFrom, CREATION_RULES, HARD_RULES, type Verdict } from "./guardrails.js";
import { activeSubscriptionsFor, rowToSubscription, type Subscription } from "./subscriptions.js";
import { withSpan } from "./telemetry.js";

export interface ProposedSubscription {
  name: string;
  amount: number | null;
  currency: string | null;
  billingCycle: BillingCycle | null;
  nextPaymentDate: string;
  category: string;
  color: string;
  icon: string;
  notes: string | null;
}

export interface Proposal {
  id: string;
  userId: string;
  status: "pending" | "approved" | "rejected" | "blocked";
  /** "gmail": a model read a billing email. "agent": an agent proposed it through the MCP endpoint. */
  origin: "gmail" | "agent";
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  rfcMessageId: string | null;
  gmailAccount: string | null;
  emailSubject: string;
  emailSender: string;
  emailDate: string;
  redactedSnippet: string[];
  model: string;
  promptVersion: string;
  confidence: number | null;
  rawModelOutput: unknown;
  proposed: ProposedSubscription;
  guardrailVerdict: Verdict | null;
  requestId: string;
  createdAt: string;
  decidedAt: string | null;
  decision: { decision: "approve" | "edit" | "reject"; reason: string; finalPayload: unknown; subscriptionId: string | null; createdAt: string } | null;
}

const PROPOSAL_COLUMNS = `p.id, p.user_id, p.status, p.origin, p.gmail_message_id, p.gmail_thread_id, p.rfc_message_id, p.gmail_account,
  p.email_subject, p.email_sender, p.email_date, p.redacted_snippet, p.model, p.prompt_version, p.confidence, p.raw_model_output,
  p.proposed, p.guardrail_verdict, p.request_id, p.created_at, p.decided_at,
  a.decision as a_decision, a.reason as a_reason, a.final_payload as a_final_payload, a.subscription_id as a_subscription_id, a.created_at as a_created_at`;

function rowToProposal(r: any): Proposal {
  return {
    id: r.id, userId: r.user_id, status: r.status, origin: r.origin, gmailMessageId: r.gmail_message_id, gmailThreadId: r.gmail_thread_id,
    rfcMessageId: r.rfc_message_id, gmailAccount: r.gmail_account, emailSubject: r.email_subject, emailSender: r.email_sender,
    emailDate: r.email_date, redactedSnippet: r.redacted_snippet, model: r.model, promptVersion: r.prompt_version,
    confidence: r.confidence == null ? null : Number(r.confidence), rawModelOutput: r.raw_model_output, proposed: r.proposed,
    guardrailVerdict: r.guardrail_verdict, requestId: r.request_id, createdAt: new Date(r.created_at).toISOString(),
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    decision: r.a_decision ? { decision: r.a_decision, reason: r.a_reason, finalPayload: r.a_final_payload, subscriptionId: r.a_subscription_id, createdAt: new Date(r.a_created_at).toISOString() } : null,
  };
}

export interface SourceEmail {
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  rfcMessageId: string | null;
  gmailAccount: string | null;
  subject: string;
  sender: string;
  /** YYYY-MM-DD */
  date: string;
}

export function idempotencyKey(userId: string, email: SourceEmail): string {
  const source = email.gmailMessageId ? `gm:${email.gmailMessageId}`
    : email.rfcMessageId ? `rfc:${email.rfcMessageId}`
    : `sd:${email.subject}|${email.date}`;
  return crypto.createHash("sha256").update(`${userId}:${source}`).digest("hex");
}

export interface CreateProposalInput {
  userId: string;
  requestId: string;
  email: SourceEmail;
  result: AnalysisResult & { snippet: string[] };
  today?: Date;
  /** Set for proposals that come from an agent instead of an email scan. The token id is the audit actor. */
  agent?: { tokenId: string };
  /** Overrides the default next payment date (email date rolled forward by whole cycles). */
  nextPaymentDate?: string;
}

export type CreateProposalResult = { status: "created"; proposal: Proposal } | { status: "skipped"; reason: "duplicate_source" | "not_subscription" };

/** Turns one model result into a pending (or blocked) proposal. Never touches subscriptions. */
export async function createProposal(pool: pg.Pool, input: CreateProposalInput): Promise<CreateProposalResult> {
  return withSpan("proposal.create", { "gen_ai.response.model": input.result.model, "app.prompt_version": input.result.promptVersion }, async (span) => {
    const r = await createProposalInner(pool, input);
    span.setAttribute("app.proposal.outcome", r.status);
    if (r.status === "created") span.setAttributes({ "app.proposal.id": r.proposal.id, "app.proposal.status": r.proposal.status });
    else span.setAttribute("app.proposal.skip_reason", r.reason);
    return r;
  });
}

async function createProposalInner(pool: pg.Pool, input: CreateProposalInput): Promise<CreateProposalResult> {
  const { userId, requestId, email, result } = input;
  if (!result.analysis.isSubscription) return { status: "skipped", reason: "not_subscription" };

  const a = result.analysis;
  const proposed: ProposedSubscription = {
    name: a.serviceName ?? "Unknown service",
    amount: a.amount,
    currency: a.currency,
    billingCycle: a.billingCycle,
    nextPaymentDate: input.nextPaymentDate ?? nextPaymentFrom(email.date, a.billingCycle, input.today),
    category: "software",
    color: "#01696F",
    icon: "mail",
    notes: input.agent ? `Proposed by agent (${email.sender})` : `Imported from email: ${email.subject}`,
  };
  const origin = input.agent ? "agent" : "gmail";

  const existing = await activeSubscriptionsFor(pool, userId);
  const verdict = evaluate({
    actorUserId: userId, ownerUserId: userId, emailDate: email.date, existing, today: input.today,
    payload: { name: proposed.name, amount: proposed.amount, currency: proposed.currency, billingCycle: proposed.billingCycle, nextPaymentDate: proposed.nextPaymentDate },
  }, CREATION_RULES);
  const hardBlocked = verdict.blockedBy.filter((r) => HARD_RULES.includes(r));
  const status = hardBlocked.length ? "blocked" : "pending";

  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into proposals (user_id, status, idempotency_key, gmail_message_id, gmail_thread_id, rfc_message_id, gmail_account,
         email_subject, email_sender, email_date, redacted_snippet, model, prompt_version, confidence, raw_model_output, proposed, guardrail_verdict, request_id, origin)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       on conflict (idempotency_key) do nothing
       returning id`,
      [userId, status, idempotencyKey(userId, email), email.gmailMessageId, email.gmailThreadId, email.rfcMessageId, email.gmailAccount,
        email.subject, email.sender, email.date, result.snippet, result.model, result.promptVersion, a.confidence,
        result.rawOutput == null ? null : JSON.stringify(result.rawOutput), JSON.stringify(proposed), JSON.stringify(verdict), requestId, origin],
    );
    if (!rows[0]) return { status: "skipped", reason: "duplicate_source" } as const;
    const id: string = rows[0].id;
    await writeAudit(client, {
      requestId, actorType: input.agent ? "agent" : "model", actorId: input.agent ? input.agent.tokenId : result.model, action: "proposal.created", entityType: "proposal", entityId: id,
      after: proposed, model: result.model, promptVersion: result.promptVersion,
      details: { confidence: a.confidence, emailDate: email.date, gmailMessageId: email.gmailMessageId, status, origin },
    });
    await writeAudit(client, {
      requestId, actorType: "system", actorId: "guardrails", action: verdict.ok ? "guardrail.passed" : "guardrail.blocked",
      entityType: "proposal", entityId: id, rule: verdict.blockedBy[0] ?? null, details: { verdict, stage: "creation", hardBlocked },
    });
    const proposal = await getProposal(client, userId, id);
    return { status: "created", proposal: proposal! } as const;
  });
}

export async function listProposals(q: Queryable, userId: string, statuses?: Proposal["status"][]): Promise<Proposal[]> {
  const params: unknown[] = [userId];
  let where = "p.user_id = $1";
  if (statuses?.length) { params.push(statuses); where += ` and p.status = any($2::text[])`; }
  const { rows } = await q.query(
    `select ${PROPOSAL_COLUMNS} from proposals p left join approvals a on a.proposal_id = p.id where ${where} order by p.created_at desc, p.id`,
    params,
  );
  return rows.map(rowToProposal);
}

export async function getProposal(q: Queryable, userId: string, id: string): Promise<Proposal | null> {
  const { rows } = await q.query(`select ${PROPOSAL_COLUMNS} from proposals p left join approvals a on a.proposal_id = p.id where p.user_id = $1 and p.id = $2`, [userId, id]);
  return rows[0] ? rowToProposal(rows[0]) : null;
}

export const editSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  amount: z.number().optional(),
  currency: z.string().max(5).optional(),
  billingCycle: z.enum(BILLING_CYCLES).optional(),
  nextPaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  category: z.string().min(1).max(50).optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const decisionSchema = z.object({
  decision: z.enum(["approve", "edit", "reject"]),
  reason: z.string().trim().min(3, "A reason of at least 3 characters is required").max(1000),
  edits: editSchema.optional(),
});
export type DecisionInput = z.infer<typeof decisionSchema>;

export type DecideResult =
  | { status: "approved"; proposal: Proposal; subscription: Subscription }
  | { status: "rejected"; proposal: Proposal }
  | { status: "blocked"; verdict: Verdict; proposal: Proposal | null };

/**
 * The only path from a proposal to a subscription. One transaction: lock the proposal, run every guardrail
 * on the final payload, then write approval + subscription + audit rows together or not at all.
 */
export async function decideProposal(pool: pg.Pool, ctx: { userId: string; requestId: string; today?: Date }, proposalId: string, input: DecisionInput): Promise<DecideResult> {
  return withSpan("proposal.decide", { "app.proposal.id": proposalId, "app.decision": input.decision }, async (span) => {
    const r = await decideProposalInner(pool, ctx, proposalId, input);
    span.setAttribute("app.proposal.outcome", r.status);
    if (r.status === "blocked") span.setAttributes({ "app.guardrail.blocked_by": [...r.verdict.blockedBy], "app.failure.source": "guardrail" });
    if (r.status === "rejected") span.setAttribute("app.failure.source", "human");
    return r;
  });
}

async function decideProposalInner(pool: pg.Pool, ctx: { userId: string; requestId: string; today?: Date }, proposalId: string, input: DecisionInput): Promise<DecideResult> {
  const { userId, requestId } = ctx;
  if (input.decision === "edit" && (!input.edits || Object.keys(input.edits).length === 0)) throw new HttpError(400, "An edit decision needs at least one changed field");

  const outcome = await withTransaction(pool, async (client) => {
    // Lock by id without a user filter so a wrong-user attempt is judged (and logged) by the owner rule.
    const { rows } = await client.query(`select ${PROPOSAL_COLUMNS} from proposals p left join approvals a on a.proposal_id = p.id where p.id = $1 for update of p`, [proposalId]);
    if (!rows[0]) throw new HttpError(404, "Proposal not found");
    const proposal = rowToProposal(rows[0]);

    if (input.decision === "reject") {
      const verdict = evaluate({ actorUserId: userId, ownerUserId: proposal.userId, proposalStatus: proposal.status === "blocked" ? "pending" : proposal.status, payload: { ...proposal.proposed }, existing: [] }, ["owner", "pending"]);
      if (!verdict.ok) return { kind: "blocked", verdict, proposal } as const;
      await client.query(`insert into approvals (proposal_id, user_id, decision, reason, final_payload, request_id) values ($1, $2, 'reject', $3, null, $4)`, [proposal.id, userId, input.reason, requestId]);
      await client.query(`update proposals set status = 'rejected', decided_at = now() where id = $1`, [proposal.id]);
      await writeAudit(client, { requestId, actorType: "user", actorId: userId, action: "approval.reject", entityType: "proposal", entityId: proposal.id, before: proposal.proposed, details: { reason: input.reason, previousStatus: proposal.status } });
      return { kind: "rejected", proposal: (await getProposal(client, proposal.userId, proposal.id))! } as const;
    }

    const final: ProposedSubscription = { ...proposal.proposed, ...(input.decision === "edit" ? stripUndefined(input.edits ?? {}) : {}) };
    const existing = await activeSubscriptionsFor(client, proposal.userId);
    const { rowCount } = await client.query(`select 1 from subscriptions where proposal_id = $1`, [proposal.id]);
    const verdict = evaluate({
      actorUserId: userId, ownerUserId: proposal.userId, proposalStatus: proposal.status, alreadyWritten: (rowCount ?? 0) > 0 || proposal.decision !== null,
      emailDate: proposal.emailDate, existing, today: ctx.today,
      payload: { name: final.name, amount: final.amount, currency: final.currency, billingCycle: final.billingCycle, nextPaymentDate: final.nextPaymentDate },
    });
    if (!verdict.ok) return { kind: "blocked", verdict, proposal, final } as const;

    const fromAgent = proposal.origin === "agent";
    const gmailUrl = fromAgent ? null : `https://mail.google.com/mail/#search/${encodeURIComponent(proposal.emailSubject)}`;
    const sub = await client.query(
      `insert into subscriptions (user_id, name, amount, currency, billing_cycle, category, next_payment_date, color, icon, status, notes, source,
         source_email_url, source_email_subject, source_email_sender, source_email_date, proposal_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $16, $11, $12, $13, $14, $15)
       returning id, user_id, name, amount, currency, billing_cycle, category, next_payment_date, color, icon, status, notes, source,
         source_email_url, source_email_subject, source_email_sender, source_email_date, proposal_id, created_at, updated_at`,
      [proposal.userId, final.name, final.amount, final.currency, final.billingCycle, final.category, final.nextPaymentDate, final.color, final.icon, final.notes,
        gmailUrl, proposal.emailSubject, proposal.emailSender, proposal.emailDate, proposal.id, fromAgent ? "agent" : "email"],
    );
    const subscription = rowToSubscription(sub.rows[0]);
    await client.query(
      `insert into approvals (proposal_id, user_id, decision, reason, final_payload, subscription_id, request_id) values ($1, $2, $3, $4, $5, $6, $7)`,
      [proposal.id, userId, input.decision, input.reason, JSON.stringify(final), subscription.id, requestId],
    );
    await client.query(`update proposals set status = 'approved', decided_at = now() where id = $1`, [proposal.id]);
    await writeAudit(client, { requestId, actorType: "system", actorId: "guardrails", action: "guardrail.passed", entityType: "proposal", entityId: proposal.id, details: { verdict, stage: "decision" } });
    await writeAudit(client, { requestId, actorType: "user", actorId: userId, action: input.decision === "edit" ? "approval.edit" : "approval.approve", entityType: "proposal", entityId: proposal.id, before: proposal.proposed, after: final, model: proposal.model, promptVersion: proposal.promptVersion, details: { reason: input.reason, subscriptionId: subscription.id } });
    await writeAudit(client, { requestId, actorType: "user", actorId: userId, action: "subscription.created", entityType: "subscription", entityId: subscription.id, after: subscription, model: proposal.model, promptVersion: proposal.promptVersion, details: { proposalId: proposal.id } });
    return { kind: "approved", proposal: (await getProposal(client, proposal.userId, proposal.id))!, subscription } as const;
  });

  if (outcome.kind === "blocked") {
    // Nothing was written above; the block itself is recorded outside the rolled-back transaction.
    await writeAudit(pool, {
      requestId, actorType: "user", actorId: userId, action: "guardrail.blocked", entityType: "proposal", entityId: outcome.proposal.id,
      rule: outcome.verdict.blockedBy[0], details: { verdict: outcome.verdict, stage: "decision", decision: input.decision, attempted: "final" in outcome ? outcome.final : null },
    });
    // A wrong-user attempt gets no details about someone else's proposal.
    const visible = outcome.proposal.userId === userId ? outcome.proposal : null;
    return { status: "blocked", verdict: outcome.verdict, proposal: visible };
  }
  if (outcome.kind === "rejected") return { status: "rejected", proposal: outcome.proposal };
  return { status: "approved", proposal: outcome.proposal, subscription: outcome.subscription };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
