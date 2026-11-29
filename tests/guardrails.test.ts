import { describe, it, expect } from "vitest";
import { evaluate, nextPaymentFrom, CREATION_RULES, type GuardrailContext } from "../api/_lib/guardrails";

const today = new Date("2026-11-28T12:00:00Z");

function ctx(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    actorUserId: "user-1",
    ownerUserId: "user-1",
    proposalStatus: "pending",
    alreadyWritten: false,
    emailDate: "2026-11-20",
    payload: { name: "Netflix", amount: 15.49, currency: "USD", billingCycle: "monthly", nextPaymentDate: "2026-12-21" },
    existing: [],
    today,
    ...overrides,
  };
}

function blocked(c: GuardrailContext) {
  return evaluate(c).blockedBy;
}

describe("guardrails", () => {
  it("passes a clean proposal", () => {
    const v = evaluate(ctx());
    expect(v.ok).toBe(true);
    expect(v.results).toHaveLength(9);
  });

  it("owner: blocks a record that belongs to another user", () => {
    expect(blocked(ctx({ ownerUserId: "user-2" }))).toEqual(["owner"]);
  });

  it("pending: blocks a second decision", () => {
    expect(blocked(ctx({ proposalStatus: "approved" }))).toEqual(["pending"]);
  });

  it("idempotency: blocks when the source email was already written", () => {
    expect(blocked(ctx({ alreadyWritten: true }))).toEqual(["idempotency"]);
  });

  it("duplicate: blocks an active subscription with the same name and cycle, ignoring case and punctuation", () => {
    const existing = [{ id: "s1", name: "NETFLIX.", billingCycle: "monthly", status: "active" }];
    expect(blocked(ctx({ existing }))).toEqual(["duplicate"]);
    expect(blocked(ctx({ existing: [{ ...existing[0], status: "cancelled" }] }))).toEqual([]);
    expect(blocked(ctx({ existing: [{ ...existing[0], billingCycle: "yearly" }] }))).toEqual([]);
    expect(blocked(ctx({ existing, selfSubscriptionId: "s1" }))).toEqual([]);
  });

  it("amount: blocks missing, zero, negative, oversized and fractional-cent amounts", () => {
    for (const amount of [null, 0, -5, 10_000.01, 9.999]) {
      expect(blocked(ctx({ payload: { ...ctx().payload, amount } }))).toEqual(["amount"]);
    }
    expect(blocked(ctx({ payload: { ...ctx().payload, amount: 10_000 } }))).toEqual([]);
  });

  it("currency: blocks codes outside the allow list", () => {
    expect(blocked(ctx({ payload: { ...ctx().payload, currency: "BTC" } }))).toEqual(["currency"]);
    expect(blocked(ctx({ payload: { ...ctx().payload, currency: null } }))).toEqual(["currency"]);
  });

  it("cycle: blocks unknown or missing cycles", () => {
    expect(blocked(ctx({ payload: { ...ctx().payload, billingCycle: "biweekly" } }))).toEqual(["cycle"]);
    expect(blocked(ctx({ payload: { ...ctx().payload, billingCycle: null } }))).toEqual(["cycle"]);
  });

  it("email_date: blocks future and stale emails, allows a one-day clock skew", () => {
    expect(blocked(ctx({ emailDate: "2026-12-05" }))).toEqual(["email_date"]);
    expect(blocked(ctx({ emailDate: "2026-11-29" }))).toEqual([]);
    expect(blocked(ctx({ emailDate: "2025-10-01" }))).toEqual(["email_date"]);
    expect(blocked(ctx({ emailDate: "not-a-date" }))).toEqual(["email_date"]);
    expect(blocked(ctx({ emailDate: null }))).toEqual([]);
  });

  it("next_payment_date: blocks the past and anything beyond one cycle plus grace", () => {
    const p = ctx().payload;
    expect(blocked(ctx({ payload: { ...p, nextPaymentDate: "2026-11-27" } }))).toEqual(["next_payment_date"]);
    expect(blocked(ctx({ payload: { ...p, nextPaymentDate: "2026-11-28" } }))).toEqual([]);
    expect(blocked(ctx({ payload: { ...p, nextPaymentDate: "2027-01-06" } }))).toEqual(["next_payment_date"]);
    expect(blocked(ctx({ payload: { ...p, billingCycle: "yearly", nextPaymentDate: "2027-11-20" } }))).toEqual([]);
    expect(blocked(ctx({ payload: { ...p, nextPaymentDate: null } }))).toEqual(["next_payment_date"]);
  });

  it("reports every failing rule, not just the first", () => {
    const v = evaluate(ctx({ ownerUserId: "x", payload: { name: "N", amount: -1, currency: "XXX", billingCycle: null, nextPaymentDate: null } }));
    expect(v.ok).toBe(false);
    expect(v.blockedBy).toEqual(["owner", "amount", "currency", "cycle", "next_payment_date"]);
  });

  it("creation rules skip the decision-only checks", () => {
    const v = evaluate(ctx({ proposalStatus: "approved", payload: { ...ctx().payload, nextPaymentDate: null } }), CREATION_RULES);
    expect(v.ok).toBe(true);
  });
});

describe("nextPaymentFrom", () => {
  it("rolls the email date forward by whole cycles until today or later", () => {
    expect(nextPaymentFrom("2026-09-01", "monthly", today)).toBe("2026-12-03");
    expect(nextPaymentFrom("2026-11-27", "weekly", today)).toBe("2026-12-04");
    expect(nextPaymentFrom("2026-11-28", "yearly", today)).toBe("2026-11-28");
    expect(nextPaymentFrom("2026-11-20", null, today)).toBe("2026-12-21");
  });
});
