// Deterministic policy checks that run before any write. Pure functions: no I/O, no model.
// The caller loads the facts (existing subscriptions, prior decisions) and passes them in.
import { BILLING_CYCLES, type BillingCycle } from "./analysis.js";
import { withSyncSpan } from "./telemetry.js";

export const MAX_AMOUNT = 10_000;
export const MAX_EMAIL_AGE_DAYS = 400;
export const NEXT_PAYMENT_GRACE_DAYS = 7;
export const ALLOWED_CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY", "INR", "CHF"] as const;

export const CYCLE_DAYS: Record<BillingCycle, number> = { weekly: 7, monthly: 31, quarterly: 92, yearly: 366 };

export type RuleId =
  | "owner" | "pending" | "idempotency" | "duplicate"
  | "amount" | "currency" | "cycle" | "email_date" | "next_payment_date";

/** Rules that an edit cannot fix. A proposal failing one of these at creation is blocked outright. */
export const HARD_RULES: readonly RuleId[] = ["owner", "pending", "idempotency", "duplicate", "email_date"];

export interface RuleResult {
  rule: RuleId;
  ok: boolean;
  detail: string;
}

export interface Verdict {
  ok: boolean;
  blockedBy: RuleId[];
  results: RuleResult[];
  checkedAt: string;
}

export interface SubscriptionPayload {
  name: string;
  amount: number | null;
  currency: string | null;
  billingCycle: string | null;
  /** YYYY-MM-DD */
  nextPaymentDate: string | null;
}

export interface ExistingSubscription {
  id: string;
  name: string;
  billingCycle: string;
  status: string;
}

export interface GuardrailContext {
  /** The signed-in user performing the action. */
  actorUserId: string;
  /** The record owner (proposal.user_id, or the subscription's user_id for direct writes). */
  ownerUserId: string;
  proposalStatus?: string;
  /** True when another approved proposal already consumed this idempotency key or Gmail message. */
  alreadyWritten?: boolean;
  /** YYYY-MM-DD of the source email, when there is one. */
  emailDate?: string | null;
  payload: SubscriptionPayload;
  existing: ExistingSubscription[];
  /** Id of the subscription being edited, so it is not counted as its own duplicate. */
  selfSubscriptionId?: string | null;
  today?: Date;
}

export function normaliseName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

function parseDay(s: string | null | undefined): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function utcToday(today: Date): Date {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
}

/** Runs every rule for a decision (approve, edit, direct create or update). */
export function evaluate(ctx: GuardrailContext, rules: readonly RuleId[] = ALL_RULES): Verdict {
  return withSyncSpan("guardrail.evaluate", { "app.guardrail.rules": [...rules] }, (span) => {
    const today = utcToday(ctx.today ?? new Date());
    const results: RuleResult[] = rules.map((rule) => RULES[rule](ctx, today));
    const blockedBy = results.filter((r) => !r.ok).map((r) => r.rule);
    span.setAttributes({ "app.guardrail.ok": blockedBy.length === 0, "app.guardrail.blocked_by": [...blockedBy] });
    if (blockedBy.length) span.setAttribute("app.failure.source", "guardrail");
    return { ok: blockedBy.length === 0, blockedBy, results, checkedAt: new Date().toISOString() };
  });
}

/** Rules that make sense when a proposal is first created from a model output (no decision yet). */
export const CREATION_RULES: readonly RuleId[] = ["owner", "duplicate", "amount", "currency", "cycle", "email_date"];
export const ALL_RULES: readonly RuleId[] = ["owner", "pending", "idempotency", "duplicate", "amount", "currency", "cycle", "email_date", "next_payment_date"];

const RULES: Record<RuleId, (ctx: GuardrailContext, today: Date) => RuleResult> = {
  owner: (ctx) => ({
    rule: "owner",
    ok: ctx.actorUserId === ctx.ownerUserId,
    detail: ctx.actorUserId === ctx.ownerUserId ? "record belongs to the signed-in user" : "record belongs to a different user",
  }),

  pending: (ctx) => {
    const ok = ctx.proposalStatus === undefined || ctx.proposalStatus === "pending";
    return { rule: "pending", ok, detail: ok ? "proposal is pending" : `proposal is already ${ctx.proposalStatus}` };
  },

  idempotency: (ctx) => ({
    rule: "idempotency",
    ok: !ctx.alreadyWritten,
    detail: ctx.alreadyWritten ? "this source email was already turned into a subscription" : "no prior write for this source",
  }),

  duplicate: (ctx) => {
    const name = normaliseName(ctx.payload.name || "");
    const cycle = ctx.payload.billingCycle;
    const dup = ctx.existing.find((s) =>
      s.id !== ctx.selfSubscriptionId && s.status === "active" && normaliseName(s.name) === name && (cycle == null || s.billingCycle === cycle));
    return {
      rule: "duplicate",
      ok: !dup || !name,
      detail: dup ? `active subscription "${dup.name}" (${dup.billingCycle}) already exists` : "no active subscription with this name and cycle",
    };
  },

  amount: (ctx) => {
    const a = ctx.payload.amount;
    if (a == null || !Number.isFinite(a)) return { rule: "amount", ok: false, detail: "amount is missing" };
    if (a <= 0) return { rule: "amount", ok: false, detail: "amount must be greater than 0" };
    if (a > MAX_AMOUNT) return { rule: "amount", ok: false, detail: `amount ${a} exceeds the ${MAX_AMOUNT} per-charge limit` };
    if (Math.abs(a * 100 - Math.round(a * 100)) > 1e-6) return { rule: "amount", ok: false, detail: "amount has more than 2 decimals" };
    return { rule: "amount", ok: true, detail: `amount ${a} is within policy` };
  },

  currency: (ctx) => {
    const c = ctx.payload.currency;
    const ok = !!c && (ALLOWED_CURRENCIES as readonly string[]).includes(c);
    return { rule: "currency", ok, detail: ok ? `currency ${c} is allowed` : `currency ${c ?? "(missing)"} is not in the allow list` };
  },

  cycle: (ctx) => {
    const c = ctx.payload.billingCycle;
    const ok = !!c && (BILLING_CYCLES as readonly string[]).includes(c);
    return { rule: "cycle", ok, detail: ok ? `billing cycle ${c}` : `billing cycle ${c ?? "(missing)"} is not one of ${BILLING_CYCLES.join(", ")}` };
  },

  email_date: (ctx, today) => {
    if (ctx.emailDate === undefined || ctx.emailDate === null) return { rule: "email_date", ok: true, detail: "no source email" };
    const d = parseDay(ctx.emailDate);
    if (!d) return { rule: "email_date", ok: false, detail: `email date ${ctx.emailDate} is not a valid day` };
    const age = daysBetween(d, today);
    if (age < -1) return { rule: "email_date", ok: false, detail: `email date ${ctx.emailDate} is in the future` };
    if (age > MAX_EMAIL_AGE_DAYS) return { rule: "email_date", ok: false, detail: `email is ${age} days old, limit is ${MAX_EMAIL_AGE_DAYS}` };
    return { rule: "email_date", ok: true, detail: `email is ${Math.max(age, 0)} days old` };
  },

  next_payment_date: (ctx, today) => {
    const d = parseDay(ctx.payload.nextPaymentDate);
    if (!d) return { rule: "next_payment_date", ok: false, detail: `next payment date ${ctx.payload.nextPaymentDate ?? "(missing)"} is not a valid day` };
    const ahead = daysBetween(today, d);
    if (ahead < 0) return { rule: "next_payment_date", ok: false, detail: `next payment date ${ctx.payload.nextPaymentDate} is in the past` };
    const cycle = ctx.payload.billingCycle as BillingCycle | null;
    const limit = (cycle && CYCLE_DAYS[cycle] ? CYCLE_DAYS[cycle] : CYCLE_DAYS.yearly) + NEXT_PAYMENT_GRACE_DAYS;
    if (ahead > limit) return { rule: "next_payment_date", ok: false, detail: `next payment date is ${ahead} days out, more than one ${cycle ?? "yearly"} cycle plus ${NEXT_PAYMENT_GRACE_DAYS} days` };
    return { rule: "next_payment_date", ok: true, detail: `next payment in ${ahead} days` };
  },
};

/** Default next payment date for a proposal: roll the email date forward by whole cycles until it is today or later. */
export function nextPaymentFrom(emailDate: string, cycle: BillingCycle | null, today = new Date()): string {
  const start = parseDay(emailDate) ?? utcToday(today);
  const step = CYCLE_DAYS[cycle ?? "monthly"];
  const t = utcToday(today);
  let d = new Date(start);
  let guard = 0;
  while (d < t && guard++ < 400) d = new Date(d.getTime() + step * 86_400_000);
  return d.toISOString().slice(0, 10);
}
