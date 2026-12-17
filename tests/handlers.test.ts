// HTTP-level tests for the proposals and subscriptions functions: auth, status codes, blocked responses.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createTestDb, type TestDb } from "./helpers/db";
import { createSessionToken } from "../api/_lib/auth";
import { createProposal } from "../api/_lib/proposals";
import proposalsHandler from "../api/proposals/index";
import subscriptionsHandler from "../api/subscriptions/index";

let db: TestDb;
// Manual subscription writes are checked against the real clock (createSubscription passes no `today`),
// so their next payment dates have to stay in the near future whenever the suite runs.
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
beforeAll(async () => {
  db = await createTestDb();
  process.env.DATABASE_URL = db.url;
});
afterAll(async () => {
  await globalThis.__pgPool?.end();
  globalThis.__pgPool = undefined;
  await db.close();
});

function cookieFor(userId: string) {
  return `auth_token=${createSessionToken({ googleId: userId, email: `${userId}@example.com`, name: userId, picture: "" })}`;
}

interface Res { status: number; body: any; headers: Record<string, string> }

async function call(handler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>, opts: { method: string; query?: Record<string, string>; body?: unknown; userId?: string | null }): Promise<Res> {
  const out: Res = { status: 200, body: undefined, headers: {} };
  const req = {
    method: opts.method, query: opts.query ?? {}, body: opts.body,
    headers: { cookie: opts.userId === null ? "" : cookieFor(opts.userId ?? "user-1") },
  } as unknown as VercelRequest;
  const res = {
    status(code: number) { out.status = code; return res; },
    json(body: unknown) { out.body = body; return res; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; return res; },
  } as unknown as VercelResponse;
  await handler(req, res);
  return out;
}

async function seedProposal(userId = "user-1") {
  const n = Math.random().toString(36).slice(2, 8);
  const r = await createProposal(db.pool, {
    userId, requestId: "seed",
    email: { gmailMessageId: `m-${n}`, gmailThreadId: null, rfcMessageId: null, gmailAccount: "a@b.c", subject: `Receipt ${n}`, sender: "x@service.com", date: "2026-11-20" },
    result: { analysis: { isSubscription: true, serviceName: `Svc ${n}`, amount: 9.99, currency: "USD", billingCycle: "monthly", confidence: 0.8 }, model: "m", promptVersion: "v2", rawOutput: "{}", error: null, snippet: ["Subject: x"] },
    today: new Date("2026-11-28T00:00:00Z"),
  });
  if (r.status !== "created") throw new Error("seed failed");
  return r.proposal;
}

describe("api/proposals", () => {
  it("requires a signed session cookie", async () => {
    expect((await call(proposalsHandler, { method: "GET", userId: null })).status).toBe(401);
  });

  it("lists only the caller's proposals and sets a request id", async () => {
    const mine = await seedProposal("user-1");
    await seedProposal("user-9");
    const r = await call(proposalsHandler, { method: "GET", query: { status: "pending" } });
    expect(r.status).toBe(200);
    expect(r.body.map((p: any) => p.id)).toContain(mine.id);
    expect(r.body.every((p: any) => p.userId === "user-1")).toBe(true);
    expect(r.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects a decision without a reason with 400", async () => {
    const p = await seedProposal();
    const r = await call(proposalsHandler, { method: "POST", query: { action: "decide", id: p.id }, body: { decision: "approve", reason: "" } });
    expect(r.status).toBe(400);
    expect(r.body.errors.reason[0]).toMatch(/reason/i);
  });

  it("approves with 200 and returns the subscription", async () => {
    const p = await seedProposal();
    const r = await call(proposalsHandler, { method: "POST", query: { action: "decide", id: p.id }, body: { decision: "approve", reason: "Checked against my card statement" } });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("approved");
    expect(r.body.subscription.proposalId).toBe(p.id);
  });

  it("answers 409 with the verdict when a rule blocks, and 403 for another user's proposal", async () => {
    const p = await seedProposal();
    const dup = await call(proposalsHandler, { method: "POST", query: { action: "decide", id: p.id }, body: { decision: "edit", reason: "Trying an absurd amount", edits: { amount: 99_999 } } });
    expect(dup.status).toBe(409);
    expect(dup.body.verdict.blockedBy).toEqual(["amount"]);
    const other = await call(proposalsHandler, { method: "POST", query: { action: "decide", id: p.id }, body: { decision: "approve", reason: "Not my proposal" }, userId: "user-2" });
    expect(other.status).toBe(403);
    expect(other.body.proposal).toBeNull();
  });

  it("rejects malformed ids and unknown routes", async () => {
    expect((await call(proposalsHandler, { method: "POST", query: { action: "decide", id: "abc" }, body: { decision: "reject", reason: "test" } })).status).toBe(400);
    expect((await call(proposalsHandler, { method: "POST", query: { action: "import" } })).status).toBe(400);
  });
});

describe("api/subscriptions", () => {
  it("creates manually with 201 and blocks a duplicate with 409", async () => {
    const body = { name: "Manual Sub", amount: 4.5, currency: "USD", billingCycle: "monthly", category: "software", nextPaymentDate: daysFromNow(10) };
    const first = await call(subscriptionsHandler, { method: "POST", body, userId: "user-7" });
    expect(first.status).toBe(201);
    expect(first.body.source).toBe("manual");
    const second = await call(subscriptionsHandler, { method: "POST", body, userId: "user-7" });
    expect(second.status).toBe(409);
    expect(second.body.verdict.blockedBy).toEqual(["duplicate"]);
  });

  it("does not expose another user's subscription", async () => {
    const created = await call(subscriptionsHandler, { method: "POST", body: { name: "Private", amount: 1, currency: "USD", billingCycle: "yearly", category: "x", nextPaymentDate: daysFromNow(30) }, userId: "user-8" });
    expect(created.status).toBe(201);
    const peek = await call(subscriptionsHandler, { method: "GET", query: { id: created.body.id }, userId: "user-1" });
    expect(peek.status).toBe(404);
  });
});
