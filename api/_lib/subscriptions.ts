// Subscriptions table access. Every write runs the guardrails first and leaves an audit row.
import type pg from "pg";
import { z } from "zod";
import { HttpError, withTransaction, type Queryable } from "./db.js";
import { writeAudit } from "./audit.js";
import { evaluate, type ExistingSubscription, type RuleId, type Verdict } from "./guardrails.js";
import { BILLING_CYCLES } from "./analysis.js";

export interface Subscription {
  id: string;
  userId: string;
  name: string;
  amount: number;
  currency: string;
  billingCycle: string;
  category: string;
  nextPaymentDate: string;
  color: string;
  icon: string;
  status: string;
  notes: string | null;
  source: string;
  sourceEmailUrl: string | null;
  sourceEmailSubject: string | null;
  sourceEmailSender: string | null;
  sourceEmailDate: string | null;
  proposalId: string | null;
  createdAt: string;
  updatedAt: string;
}

const COLUMNS = `id, user_id, name, amount, currency, billing_cycle, category, next_payment_date, color, icon, status, notes, source,
  source_email_url, source_email_subject, source_email_sender, source_email_date, proposal_id, created_at, updated_at`;

export function rowToSubscription(r: any): Subscription {
  return {
    id: r.id, userId: r.user_id, name: r.name, amount: Number(r.amount), currency: r.currency.trim(), billingCycle: r.billing_cycle,
    category: r.category, nextPaymentDate: r.next_payment_date, color: r.color, icon: r.icon, status: r.status, notes: r.notes,
    source: r.source, sourceEmailUrl: r.source_email_url, sourceEmailSubject: r.source_email_subject,
    sourceEmailSender: r.source_email_sender, sourceEmailDate: r.source_email_date, proposalId: r.proposal_id,
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export const createSubscriptionSchema = z.object({
  name: z.string().min(1).max(200),
  amount: z.number().max(999999),
  currency: z.string().max(5).default("USD"),
  billingCycle: z.enum(BILLING_CYCLES),
  category: z.string().min(1).max(50),
  nextPaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  color: z.string().max(20).default("#01696F"),
  icon: z.string().max(50).default("credit-card"),
  status: z.enum(["active", "paused", "cancelled"]).default("active"),
  notes: z.string().max(1000).nullable().default(null),
});
export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;

export const updateSubscriptionSchema = createSubscriptionSchema.partial();
export type UpdateSubscriptionInput = z.infer<typeof updateSubscriptionSchema>;

export async function listSubscriptions(q: Queryable, userId: string): Promise<Subscription[]> {
  const { rows } = await q.query(`select ${COLUMNS} from subscriptions where user_id = $1 order by created_at, id`, [userId]);
  return rows.map(rowToSubscription);
}

export async function getSubscription(q: Queryable, userId: string, id: string): Promise<Subscription | null> {
  const { rows } = await q.query(`select ${COLUMNS} from subscriptions where user_id = $1 and id = $2`, [userId, id]);
  return rows[0] ? rowToSubscription(rows[0]) : null;
}

export async function activeSubscriptionsFor(q: Queryable, userId: string): Promise<ExistingSubscription[]> {
  const { rows } = await q.query(`select id, name, billing_cycle, status from subscriptions where user_id = $1`, [userId]);
  return rows.map((r) => ({ id: r.id, name: r.name, billingCycle: r.billing_cycle, status: r.status }));
}

export const CREATE_RULES: readonly RuleId[] = ["owner", "duplicate", "amount", "currency", "cycle", "next_payment_date"];

/** Rules to run on an update, chosen by which fields the patch touches. */
export function rulesForPatch(patch: UpdateSubscriptionInput): RuleId[] {
  const rules = new Set<RuleId>(["owner"]);
  if (patch.name !== undefined || patch.billingCycle !== undefined || patch.status !== undefined) rules.add("duplicate");
  if (patch.amount !== undefined) rules.add("amount");
  if (patch.currency !== undefined) rules.add("currency");
  if (patch.billingCycle !== undefined) rules.add("cycle");
  if (patch.nextPaymentDate !== undefined) rules.add("next_payment_date");
  return Array.from(rules);
}

export interface WriteContext {
  userId: string;
  requestId: string;
}

export type WriteResult<T> = { ok: true; value: T } | { ok: false; verdict: Verdict };

/** A blocked write is still recorded: the audit row is the evidence that the rule fired. */
async function recordBlocked(pool: pg.Pool, ctx: WriteContext, entityId: string | null, verdict: Verdict, attempted: unknown) {
  await writeAudit(pool, {
    requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "guardrail.blocked",
    entityType: "subscription", entityId, rule: verdict.blockedBy[0], details: { verdict, attempted },
  });
}

export async function createSubscription(pool: pg.Pool, ctx: WriteContext, input: CreateSubscriptionInput): Promise<WriteResult<Subscription>> {
  const existing = await activeSubscriptionsFor(pool, ctx.userId);
  const verdict = evaluate({
    actorUserId: ctx.userId, ownerUserId: ctx.userId, existing,
    payload: { name: input.name, amount: input.amount, currency: input.currency, billingCycle: input.billingCycle, nextPaymentDate: input.nextPaymentDate },
  }, CREATE_RULES);
  if (!verdict.ok) {
    await recordBlocked(pool, ctx, null, verdict, input);
    return { ok: false, verdict };
  }
  const sub = await withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into subscriptions (user_id, name, amount, currency, billing_cycle, category, next_payment_date, color, icon, status, notes, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'manual') returning ${COLUMNS}`,
      [ctx.userId, input.name, input.amount, input.currency, input.billingCycle, input.category, input.nextPaymentDate, input.color, input.icon, input.status, input.notes],
    );
    const sub = rowToSubscription(rows[0]);
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "guardrail.passed", entityType: "subscription", entityId: sub.id, details: { verdict } });
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "subscription.created", entityType: "subscription", entityId: sub.id, after: sub });
    return sub;
  });
  return { ok: true, value: sub };
}

export async function updateSubscription(pool: pg.Pool, ctx: WriteContext, id: string, patch: UpdateSubscriptionInput): Promise<WriteResult<Subscription | null>> {
  const before = await getSubscription(pool, ctx.userId, id);
  if (!before) return { ok: true, value: null };
  const merged = { ...before, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Subscription;
  const existing = await activeSubscriptionsFor(pool, ctx.userId);
  const verdict = evaluate({
    actorUserId: ctx.userId, ownerUserId: before.userId, existing, selfSubscriptionId: id,
    payload: { name: merged.name, amount: merged.amount, currency: merged.currency, billingCycle: merged.billingCycle, nextPaymentDate: merged.nextPaymentDate },
  }, rulesForPatch(patch));
  if (!verdict.ok) {
    await recordBlocked(pool, ctx, id, verdict, patch);
    return { ok: false, verdict };
  }
  const sub = await withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update subscriptions set name = $3, amount = $4, currency = $5, billing_cycle = $6, category = $7, next_payment_date = $8,
         color = $9, icon = $10, status = $11, notes = $12, updated_at = now()
       where user_id = $1 and id = $2 returning ${COLUMNS}`,
      [ctx.userId, id, merged.name, merged.amount, merged.currency, merged.billingCycle, merged.category, merged.nextPaymentDate, merged.color, merged.icon, merged.status, merged.notes],
    );
    const sub = rowToSubscription(rows[0]);
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "subscription.updated", entityType: "subscription", entityId: id, before, after: sub, details: { verdict } });
    return sub;
  });
  return { ok: true, value: sub };
}

export async function deleteSubscription(pool: pg.Pool, ctx: WriteContext, id: string): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(`delete from subscriptions where user_id = $1 and id = $2 returning ${COLUMNS}`, [ctx.userId, id]);
    if (!rows[0]) return false;
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "subscription.deleted", entityType: "subscription", entityId: id, before: rowToSubscription(rows[0]) });
    return true;
  });
}

export async function deleteAllSubscriptions(pool: pg.Pool, ctx: WriteContext): Promise<number> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(`delete from subscriptions where user_id = $1 returning ${COLUMNS}`, [ctx.userId]);
    for (const r of rows) {
      await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "subscription.deleted", entityType: "subscription", entityId: r.id, before: rowToSubscription(r), details: { bulk: true } });
    }
    return rows.length;
  });
}

export function assertUuid(id: unknown): string {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new HttpError(400, "Invalid id");
  return id;
}
