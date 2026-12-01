// Traces: every HTTP request, model call, guardrail verdict, decision, transaction and audit write is a span,
// and the request id on the root span is the same id written on the audit rows.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { InMemorySpanExporter, ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { createTestDb, type TestDb } from "./helpers/db";
import { captureSpansInMemory, hashUserId } from "../api/_lib/telemetry";
import { createSessionToken } from "../api/_lib/auth";
import { createProposal, decideProposal, type SourceEmail } from "../api/_lib/proposals";
import { analyzeEmail } from "../api/_lib/analysis";
import proposalsHandler from "../api/proposals/index";

let db: TestDb;
let exporter: InMemorySpanExporter;
const today = new Date("2026-11-28T12:00:00Z");
const realFetch = globalThis.fetch;

beforeAll(async () => {
  exporter = await captureSpansInMemory();
  db = await createTestDb();
  process.env.DATABASE_URL = db.url;
});
afterAll(async () => {
  await globalThis.__pgPool?.end();
  globalThis.__pgPool = undefined;
  await db.close();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  exporter.reset();
});

let counter = 0;
function email(): SourceEmail {
  counter += 1;
  return { gmailMessageId: `msg-${counter}`, gmailThreadId: null, rfcMessageId: null, gmailAccount: "me@example.com", subject: `Receipt #${counter}`, sender: "Service <billing@service.example>", date: "2026-11-20" };
}
async function seed(userId = "user-1", name = `Svc ${++counter}`) {
  const r = await createProposal(db.pool, {
    userId, requestId: `seed-${counter}`, email: email(), today,
    result: { analysis: { isSubscription: true, serviceName: name, amount: 9.99, currency: "USD", billingCycle: "monthly", confidence: 0.9 }, model: "test-model", promptVersion: "v2", rawOutput: "{}", error: null, snippet: ["Subject: x"] },
  });
  if (r.status !== "created") throw new Error("seed failed");
  return r.proposal;
}

interface Res { status: number; body: any; headers: Record<string, string> }
async function call(opts: { method: string; query?: Record<string, string>; body?: unknown; userId?: string }): Promise<Res> {
  const out: Res = { status: 200, body: undefined, headers: {} };
  const userId = opts.userId ?? "user-1";
  const req = { method: opts.method, query: opts.query ?? {}, body: opts.body, headers: { cookie: `auth_token=${createSessionToken({ googleId: userId, email: `${userId}@example.com`, name: userId, picture: "" })}` } } as unknown as VercelRequest;
  const res = {
    status(code: number) { out.status = code; return res; },
    json(body: unknown) { out.body = body; return res; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; return res; },
  } as unknown as VercelResponse;
  await proposalsHandler(req, res);
  return out;
}

const spans = () => exporter.getFinishedSpans();
const byName = (name: string, list: ReadableSpan[] = spans()) => list.filter((s) => s.name === name);
const one = (name: string, list: ReadableSpan[] = spans()) => {
  const found = byName(name, list);
  expect(found, `exactly one span named ${name}`).toHaveLength(1);
  return found[0];
};
const parentOf = (s: ReadableSpan, list: ReadableSpan[] = spans()) => list.find((p) => p.spanContext().spanId === s.parentSpanContext?.spanId);
const inTrace = (root: ReadableSpan) => spans().filter((s) => s.spanContext().traceId === root.spanContext().traceId);

describe("spans on the write path", () => {
  it("creating a proposal nests the guardrail verdict, the transaction and both audit rows under proposal.create", async () => {
    await seed();
    const create = one("proposal.create");
    expect(create.attributes).toMatchObject({ "app.proposal.outcome": "created", "app.proposal.status": "pending", "gen_ai.response.model": "test-model", "app.prompt_version": "v2" });

    const guard = one("guardrail.evaluate");
    expect(parentOf(guard)?.name).toBe("proposal.create");
    expect(guard.attributes["app.guardrail.ok"]).toBe(true);
    expect(guard.attributes["app.guardrail.rules"]).toEqual(["owner", "duplicate", "amount", "currency", "cycle", "email_date"]);

    const tx = one("db.transaction");
    expect(parentOf(tx)?.name).toBe("proposal.create");
    expect(tx.attributes["app.tx.outcome"]).toBe("commit");

    const audits = byName("audit.write");
    expect(audits.map((a) => a.attributes["app.audit.action"]).sort()).toEqual(["guardrail.passed", "proposal.created"]);
    for (const a of audits) expect(parentOf(a)?.name).toBe("db.transaction");
  });

  it("an approval through the HTTP function is one trace: SERVER span, status 200, request id shared with the audit rows, hashed user", async () => {
    const p = await seed();
    exporter.reset();
    const r = await call({ method: "POST", query: { action: "decide", id: p.id }, body: { decision: "approve", reason: "Matches my card statement" } });
    expect(r.status).toBe(200);

    const root = one("POST /api/proposals?action=decide");
    expect(root.kind).toBe(SpanKind.SERVER);
    expect(root.parentSpanContext).toBeUndefined();
    expect(root.attributes).toMatchObject({ "http.request.method": "POST", "url.path": "/api/proposals", "app.action": "decide", "http.response.status_code": 200, "app.request_id": r.headers["x-request-id"] });
    expect(root.attributes["enduser.id.hash"]).toBe(hashUserId("user-1"));
    expect(root.attributes["enduser.id.hash"]).not.toBe("user-1");

    const trace = inTrace(root);
    expect(trace.length).toBe(spans().length); // everything from this request is in one trace
    const decide = one("proposal.decide", trace);
    expect(decide.attributes).toMatchObject({ "app.decision": "approve", "app.proposal.outcome": "approved", "app.proposal.id": p.id });
    expect(byName("audit.write", trace).map((a) => a.attributes["app.audit.action"])).toEqual(["guardrail.passed", "approval.approve", "subscription.created"]);

    const { rows } = await db.pool.query("select distinct request_id from audit_log where entity_id in ($1, $2)", [p.id, r.body.subscription.id]);
    expect(rows.map((x) => x.request_id)).toContain(root.attributes["app.request_id"]);
  });

  it("a blocked decision names the rule and the failure source on both the guardrail span and the decision span", async () => {
    const p = await seed();
    exporter.reset();
    const r = await call({ method: "POST", query: { action: "decide", id: p.id }, body: { decision: "edit", reason: "Trying an absurd amount", edits: { amount: 99_999 } } });
    expect(r.status).toBe(409);

    expect(one("POST /api/proposals?action=decide").attributes["http.response.status_code"]).toBe(409);
    const decide = one("proposal.decide");
    expect(decide.attributes).toMatchObject({ "app.proposal.outcome": "blocked", "app.guardrail.blocked_by": ["amount"], "app.failure.source": "guardrail" });
    const guard = one("guardrail.evaluate");
    expect(guard.attributes).toMatchObject({ "app.guardrail.ok": false, "app.guardrail.blocked_by": ["amount"], "app.failure.source": "guardrail" });
    expect(byName("audit.write").map((a) => [a.attributes["app.audit.action"], a.attributes["app.audit.rule"]])).toEqual([["guardrail.blocked", "amount"]]);
  });

  it("a rejection is recorded as a human failure source", async () => {
    const p = await seed();
    exporter.reset();
    const r = await decideProposal(db.pool, { userId: "user-1", requestId: "req-reject", today }, p.id, { decision: "reject", reason: "Not a subscription, one-time purchase" });
    expect(r.status).toBe("rejected");
    expect(one("proposal.decide").attributes).toMatchObject({ "app.decision": "reject", "app.proposal.outcome": "rejected", "app.failure.source": "human" });
  });
});

describe("spans on the model call", () => {
  it("records provider, models, token usage and status on gen_ai.chat under model.analyze_email", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    process.env.AI_PROVIDER = "openai";
    globalThis.fetch = (async () => new Response(JSON.stringify({
      model: "stub-model-2026", usage: { prompt_tokens: 120, completion_tokens: 30 },
      choices: [{ message: { content: '{"isSubscription": true, "serviceName": "Netflix", "amount": 15.49, "currency": "USD", "billingCycle": "monthly", "confidence": 0.9}' } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

    const result = await analyzeEmail({ subject: "Your Netflix receipt", sender: "Netflix <info@account.netflix.com>", bodyText: "Total: $15.49 billed monthly to card ending 4242" });
    expect(result.error).toBeNull();

    const chat = one("gen_ai.chat");
    expect(chat.attributes).toMatchObject({ "gen_ai.system": "openai", "gen_ai.operation.name": "chat", "gen_ai.response.model": "stub-model-2026", "gen_ai.usage.input_tokens": 120, "gen_ai.usage.output_tokens": 30, "http.response.status_code": 200, "app.prompt_version": "v2" });
    expect(chat.status.code).not.toBe(SpanStatusCode.ERROR);
    const analyze = one("model.analyze_email");
    expect(parentOf(chat)?.name).toBe("model.analyze_email");
    expect(analyze.attributes).toMatchObject({ "app.model.fallback_used": false, "app.analysis.is_subscription": true, "app.analysis.confidence": 0.9, "app.provider.preferred": "openai" });
  });

  it("marks a failed model call as a model failure without exposing the prompt", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.AI_PROVIDER;
    const result = await analyzeEmail({ subject: "Receipt", sender: "x@service.example", bodyText: "Total $3.00" });
    expect(result.error).toBe("no_anthropic_key; fallback: no_openai_key");

    const analyze = one("model.analyze_email");
    expect(analyze.status.code).toBe(SpanStatusCode.ERROR);
    expect(analyze.attributes["app.failure.source"]).toBe("model");
    expect(byName("gen_ai.chat")).toHaveLength(0);
    const values = Object.values(analyze.attributes).map(String).join(" ");
    expect(values).not.toContain("Total $3.00");
    expect(values).not.toContain("@");
  });
});

describe("what spans never carry", () => {
  it("no attribute holds a raw user id, an email address or a prompt line", async () => {
    const p = await seed("user-private");
    await call({ method: "POST", query: { action: "decide", id: p.id }, body: { decision: "approve", reason: "ok by me" }, userId: "user-private" });
    const values = spans().flatMap((s) => Object.values(s.attributes).map(String));
    expect(values.length).toBeGreaterThan(20);
    for (const v of values) {
      expect(v).not.toBe("user-private");
      expect(v).not.toContain("@");
      expect(v).not.toContain("Subject:");
    }
  });
});
