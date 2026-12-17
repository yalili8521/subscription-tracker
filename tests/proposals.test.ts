import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../api/_lib/db";
import { createTestDb, type TestDb } from "./helpers/db";
import { createProposal, decideProposal, listProposals, type SourceEmail } from "../api/_lib/proposals";
import { createSubscription, listSubscriptions } from "../api/_lib/subscriptions";
import type { AnalysisResult } from "../api/_lib/analysis";
import { HttpError } from "../api/_lib/db";

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

const today = new Date("2026-11-28T12:00:00Z");
// Manual subscription writes are checked against the real clock (createSubscription passes no `today`),
// so their next payment dates have to stay in the near future whenever the suite runs.
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
let counter = 0;

function email(overrides: Partial<SourceEmail> = {}): SourceEmail {
  counter += 1;
  return {
    gmailMessageId: `msg-${counter}`, gmailThreadId: `thr-${counter}`, rfcMessageId: `<${counter}@mail.example>`, gmailAccount: "me@example.com",
    subject: `Your Netflix receipt #${counter}`, sender: "Netflix <info@account.netflix.com>", date: "2026-11-20", ...overrides,
  };
}

function result(overrides: Partial<AnalysisResult["analysis"]> = {}): AnalysisResult & { snippet: string[] } {
  return {
    analysis: { isSubscription: true, serviceName: "Netflix", amount: 15.49, currency: "USD", billingCycle: "monthly", confidence: 0.92, ...overrides },
    model: "test-model-1", promptVersion: "v2", rawOutput: '{"isSubscription":true}', error: null,
    snippet: ["Subject: Your Netflix receipt", "Total: $15.49"],
  };
}

async function auditRows(entityId: string) {
  const { rows } = await db.pool.query("select action, actor_type, rule, details from audit_log where entity_id = $1 order by id", [entityId]);
  return rows;
}

const ctx = (userId = "user-1") => ({ userId, requestId: `req-${++counter}`, today });

describe("createProposal", () => {
  it("stores the model's output as evidence and writes audit rows, without creating a subscription", async () => {
    const r = await createProposal(db.pool, { userId: "user-1", requestId: "req-create", email: email(), result: result(), today });
    expect(r.status).toBe("created");
    if (r.status !== "created") return;
    expect(r.proposal.status).toBe("pending");
    expect(r.proposal.model).toBe("test-model-1");
    expect(r.proposal.promptVersion).toBe("v2");
    expect(r.proposal.confidence).toBe(0.92);
    expect(r.proposal.redactedSnippet).toEqual(["Subject: Your Netflix receipt", "Total: $15.49"]);
    expect(r.proposal.proposed).toMatchObject({ name: "Netflix", amount: 15.49, currency: "USD", billingCycle: "monthly", nextPaymentDate: "2026-12-21" });
    expect(r.proposal.guardrailVerdict?.ok).toBe(true);
    expect((await auditRows(r.proposal.id)).map((a) => a.action)).toEqual(["proposal.created", "guardrail.passed"]);
    expect(await listSubscriptions(db.pool, "user-1")).toHaveLength(0);
  });

  it("skips a second proposal for the same Gmail message", async () => {
    const e = email();
    await createProposal(db.pool, { userId: "user-1", requestId: "r", email: e, result: result(), today });
    const again = await createProposal(db.pool, { userId: "user-1", requestId: "r", email: e, result: result({ amount: 99 }), today });
    expect(again).toEqual({ status: "skipped", reason: "duplicate_source" });
  });

  it("skips emails the model did not flag", async () => {
    expect(await createProposal(db.pool, { userId: "user-1", requestId: "r", email: email(), result: result({ isSubscription: false }), today }))
      .toEqual({ status: "skipped", reason: "not_subscription" });
  });

  it("blocks a stale email outright and records the rule", async () => {
    const r = await createProposal(db.pool, { userId: "user-1", requestId: "r", email: email({ date: "2025-01-01" }), result: result(), today });
    expect(r.status === "created" && r.proposal.status).toBe("blocked");
    if (r.status !== "created") return;
    const rows = await auditRows(r.proposal.id);
    expect(rows[1]).toMatchObject({ action: "guardrail.blocked", rule: "email_date" });
  });

  it("keeps a fixable problem pending with the verdict attached", async () => {
    const r = await createProposal(db.pool, { userId: "user-1", requestId: "r", email: email(), result: result({ billingCycle: null, currency: null }), today });
    expect(r.status === "created" && r.proposal.status).toBe("pending");
    expect(r.status === "created" && r.proposal.guardrailVerdict?.blockedBy).toEqual(["currency", "cycle"]);
  });
});

describe("decideProposal", () => {
  async function pending(userId = "user-1", analysis: Partial<AnalysisResult["analysis"]> = {}, e: Partial<SourceEmail> = {}) {
    const r = await createProposal(db.pool, { userId, requestId: "r", email: email({ subject: `Receipt ${++counter}`, ...e }), result: result({ serviceName: `Service ${counter}`, ...analysis }), today });
    if (r.status !== "created") throw new Error("expected proposal");
    return r.proposal;
  }

  it("approve: writes the subscription, the approval and three audit rows in one go", async () => {
    const p = await pending();
    const d = await decideProposal(db.pool, ctx(), p.id, { decision: "approve", reason: "Matches my bank statement" });
    expect(d.status).toBe("approved");
    if (d.status !== "approved") return;
    expect(d.subscription).toMatchObject({ name: p.proposed.name, amount: 15.49, currency: "USD", billingCycle: "monthly", source: "email", proposalId: p.id, sourceEmailSubject: p.emailSubject });
    expect(d.proposal.status).toBe("approved");
    expect(d.proposal.decision).toMatchObject({ decision: "approve", reason: "Matches my bank statement", subscriptionId: d.subscription.id });
    const actions = (await auditRows(p.id)).map((a) => a.action);
    expect(actions).toEqual(["proposal.created", "guardrail.passed", "guardrail.passed", "approval.approve"]);
    expect((await auditRows(d.subscription.id)).map((a) => a.action)).toEqual(["subscription.created"]);
  });

  it("edit: the final payload, not the model's, is what gets written", async () => {
    const p = await pending();
    const d = await decideProposal(db.pool, ctx(), p.id, { decision: "edit", reason: "Model read the pre-tax amount", edits: { amount: 16.99, name: "Netflix Standard" } });
    expect(d.status).toBe("approved");
    if (d.status !== "approved") return;
    expect(d.subscription).toMatchObject({ amount: 16.99, name: "Netflix Standard" });
    expect(d.proposal.decision).toMatchObject({ decision: "edit", finalPayload: expect.objectContaining({ amount: 16.99 }) });
    const edit = (await auditRows(p.id)).find((a) => a.action === "approval.edit");
    expect(edit).toBeTruthy();
  });

  it("edit without changes is a bad request", async () => {
    const p = await pending();
    await expect(decideProposal(db.pool, ctx(), p.id, { decision: "edit", reason: "nothing", edits: {} })).rejects.toBeInstanceOf(HttpError);
  });

  it("reject: no subscription, decision recorded with the reason", async () => {
    const p = await pending();
    const before = (await listSubscriptions(db.pool, "user-1")).length;
    const d = await decideProposal(db.pool, ctx(), p.id, { decision: "reject", reason: "One-time purchase, not a subscription" });
    expect(d.status).toBe("rejected");
    expect((await listSubscriptions(db.pool, "user-1")).length).toBe(before);
    expect(d.status === "rejected" && d.proposal.decision?.reason).toBe("One-time purchase, not a subscription");
    expect((await auditRows(p.id)).map((a) => a.action)).toContain("approval.reject");
  });

  it("a blocked proposal can be rejected but not approved", async () => {
    const p = await pending("user-1", {}, { date: "2025-01-01" });
    expect(p.status).toBe("blocked");
    const d = await decideProposal(db.pool, ctx(), p.id, { decision: "approve", reason: "Looks fine to me" });
    expect(d.status).toBe("blocked");
    expect(d.status === "blocked" && d.verdict.blockedBy).toEqual(["pending", "email_date"]);
    const rej = await decideProposal(db.pool, ctx(), p.id, { decision: "reject", reason: "Too old" });
    expect(rej.status).toBe("rejected");
  });

  it("an out-of-policy amount is refused, logged with the rule, and fixable by an edit", async () => {
    const p = await pending("user-1", { amount: 25_000 });
    const d = await decideProposal(db.pool, ctx(), p.id, { decision: "approve", reason: "Approving as is" });
    expect(d.status).toBe("blocked");
    if (d.status !== "blocked") return;
    expect(d.verdict.blockedBy).toEqual(["amount"]);
    expect(d.proposal?.status).toBe("pending");
    const blockedRows = (await auditRows(p.id)).filter((a) => a.action === "guardrail.blocked");
    expect(blockedRows.map((a) => [a.actor_type, a.rule, a.details.stage])).toEqual([["system", "amount", "creation"], ["user", "amount", "decision"]]);
    const fixed = await decideProposal(db.pool, ctx(), p.id, { decision: "edit", reason: "Amount was in cents", edits: { amount: 25 } });
    expect(fixed.status).toBe("approved");
  });

  it("a duplicate of an existing active subscription is refused", async () => {
    await createSubscription(db.pool, ctx("user-3"), { name: "Spotify", amount: 9.99, currency: "USD", billingCycle: "monthly", category: "music", nextPaymentDate: daysFromNow(10), color: "#000", icon: "music", status: "active", notes: null });
    const p = await pending("user-3", { serviceName: "SPOTIFY" });
    expect(p.status).toBe("blocked");
    expect(p.guardrailVerdict?.blockedBy).toEqual(["duplicate"]);
  });

  it("the wrong user is refused by the owner rule and learns nothing", async () => {
    const p = await pending("user-1");
    const d = await decideProposal(db.pool, ctx("user-2"), p.id, { decision: "approve", reason: "Mine now" });
    expect(d.status).toBe("blocked");
    if (d.status !== "blocked") return;
    expect(d.verdict.blockedBy).toEqual(["owner"]);
    expect(d.proposal).toBeNull();
    const row = (await auditRows(p.id)).find((a) => a.action === "guardrail.blocked");
    expect(row).toMatchObject({ rule: "owner" });
    expect(row.details.verdict.blockedBy).toEqual(["owner"]);
    expect((await listProposals(db.pool, "user-1", ["pending"])).some((x) => x.id === p.id)).toBe(true);
  });

  it("an unknown proposal is a 404", async () => {
    await expect(decideProposal(db.pool, ctx(), "00000000-0000-0000-0000-000000000000", { decision: "approve", reason: "test" })).rejects.toMatchObject({ status: 404 });
  });

  it("race: ten concurrent approvals produce exactly one subscription", async () => {
    const p = await pending("user-4");
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      decideProposal(db.pool, { userId: "user-4", requestId: `race-${i}`, today }, p.id, { decision: i % 2 ? "approve" : "edit", reason: `attempt ${i}`, edits: { amount: 10 + i } })));
    const approved = results.filter((r) => r.status === "approved");
    const blocked = results.filter((r) => r.status === "blocked");
    expect(approved).toHaveLength(1);
    expect(blocked).toHaveLength(9);
    for (const b of blocked) expect(b.status === "blocked" && b.verdict.blockedBy[0]).toBe("pending");
    const subs = await db.pool.query("select count(*)::int as n from subscriptions where proposal_id = $1", [p.id]);
    expect(subs.rows[0].n).toBe(1);
    const approvals = await db.pool.query("select count(*)::int as n from approvals where proposal_id = $1", [p.id]);
    expect(approvals.rows[0].n).toBe(1);
    const audit = await db.pool.query("select action, count(*)::int as n from audit_log where entity_id = $1 group by action order by action", [p.id]);
    expect(Object.fromEntries(audit.rows.map((r) => [r.action, r.n]))).toMatchObject({ "guardrail.blocked": 9, "guardrail.passed": 2 });
  });
});

describe("manual subscription writes go through the same guardrails", () => {
  it("creates with audit rows, blocks a duplicate and logs the rule", async () => {
    const c = ctx("user-5");
    const input = { name: "iCloud+", amount: 2.99, currency: "USD", billingCycle: "monthly" as const, category: "cloud", nextPaymentDate: daysFromNow(10), color: "#000", icon: "cloud", status: "active" as const, notes: null };
    const first = await createSubscription(db.pool, c, input);
    expect(first.ok).toBe(true);
    const second = await createSubscription(db.pool, ctx("user-5"), input);
    expect(second.ok).toBe(false);
    expect(!second.ok && second.verdict.blockedBy).toEqual(["duplicate"]);
    const { rows } = await db.pool.query("select action, rule from audit_log where actor_id = 'user-5' order by id");
    expect(rows.map((r) => `${r.action}${r.rule ? ":" + r.rule : ""}`)).toEqual(["guardrail.passed", "subscription.created", "guardrail.blocked:duplicate"]);
  });
});
