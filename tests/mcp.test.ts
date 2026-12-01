// The MCP server: what an agent holding a token can see and do, and what it cannot.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { createTestDb, type TestDb } from "./helpers/db";
import { captureSpansInMemory } from "../api/_lib/telemetry";
import { createSessionToken } from "../api/_lib/auth";
import { buildMcpServer, INSTRUCTIONS, TOOL_NAMES } from "../api/_lib/mcp";
import { createToken, listTokens, revokeToken, type Scope, type TokenPrincipal } from "../api/_lib/tokens";
import { createProposal, decideProposal, getProposal } from "../api/_lib/proposals";
import { createSubscription, listSubscriptions } from "../api/_lib/subscriptions";
import mcpHandler from "../api/mcp/index";

let db: TestDb;
let exporter: InMemorySpanExporter;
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

let n = 0;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function principalFor(userId: string, scopes: Scope[] = ["read", "propose"], name = "test agent"): Promise<TokenPrincipal & { token: string }> {
  const { token, record } = await createToken(db.pool, { userId, requestId: `tok-${++n}` }, { name, scopes });
  return { tokenId: record.id, userId, name, scopes: record.scopes, token };
}

async function connect(principal: TokenPrincipal) {
  const server = buildMcpServer({ pool: db.pool, principal, requestId: `mcp-${++n}`, reviewUrl: "https://app.example/#/review" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError === true, data: result.structuredContent as any, text: (result.content as any[])[0].text as string };
}

async function seedSubscription(userId: string, name: string, amount: number, cycle: "weekly" | "monthly" | "yearly", extra: Record<string, unknown> = {}) {
  const r = await createSubscription(db.pool, { userId, requestId: `seed-${++n}` }, {
    name, amount, currency: "USD", billingCycle: cycle, category: "software", nextPaymentDate: day(3), color: "#000", icon: "x", status: "active", notes: null, ...extra,
  } as any);
  if (!r.ok) throw new Error(`seed blocked: ${r.verdict.blockedBy}`);
  return r.value;
}

async function seedEmailProposal(userId: string, name: string) {
  const r = await createProposal(db.pool, {
    userId, requestId: `seed-${++n}`,
    email: { gmailMessageId: `m-${++n}`, gmailThreadId: null, rfcMessageId: null, gmailAccount: "a@b.c", subject: `Receipt ${n}`, sender: "billing@service.example", date: day(-8) },
    result: { analysis: { isSubscription: true, serviceName: name, amount: 9.99, currency: "USD", billingCycle: "monthly", confidence: 0.8 }, model: "m", promptVersion: "v2", rawOutput: "{}", error: null, snippet: ["Subject: receipt"] },
  });
  if (r.status !== "created") throw new Error("seed failed");
  return r.proposal;
}

const PROPOSAL = { name: "Fastmail", amount: 5, currency: "usd", billingCycle: "monthly", evidence: "The user said they pay Fastmail 5 dollars a month for mail hosting." };

describe("tool surface", () => {
  it("exposes exactly six tools, and none of them can decide, edit or delete", async () => {
    const client = await connect(await principalFor("surface"));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    for (const t of tools) expect(t.name).not.toMatch(/approve|decide|reject|delete|remove|update|edit|revoke|token/i);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name)).toEqual(["propose_subscription"]);
    expect(tools.every((t) => t.annotations?.destructiveHint === false)).toBe(true);
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS).toMatch(/cannot|No tool/);
  });
});

describe("read tools", () => {
  it("show only the token owner's data", async () => {
    const mine = await seedEmailProposal("reader-a", "Mine");
    const theirs = await seedEmailProposal("reader-b", "Theirs");
    await seedSubscription("reader-a", "A sub", 4, "monthly");
    const theirSub = await seedSubscription("reader-b", "B sub", 4, "monthly");
    const client = await connect(await principalFor("reader-a", ["read"]));

    const list = await tool(client, "list_proposals");
    expect(list.data.proposals.map((p: any) => p.id)).toEqual([mine.id]);
    expect((await tool(client, "list_proposals", { status: ["approved"] })).data.total).toBe(0);
    expect((await tool(client, "list_subscriptions")).data.subscriptions.map((s: any) => s.name)).toEqual(["A sub"]);

    const got = await tool(client, "get_proposal", { id: mine.id });
    expect(got.data).toMatchObject({ id: mine.id, status: "pending", origin: "gmail", name: "Mine", evidence: ["Subject: receipt"], decision: null });
    for (const [name, args] of [["get_proposal", { id: theirs.id }], ["get_audit_trail", { entityType: "proposal", id: theirs.id }], ["get_audit_trail", { entityType: "subscription", id: theirSub.id }]] as const) {
      const denied = await tool(client, name, args);
      expect(denied.isError).toBe(true);
      expect(denied.data.error).toMatch(/not found/);
    }
  });

  it("spending_summary converts each cycle to monthly and yearly, per currency, active only", async () => {
    await seedSubscription("spender", "Monthly", 10, "monthly");
    await seedSubscription("spender", "Yearly", 120, "yearly", { nextPaymentDate: day(200) });
    await seedSubscription("spender", "Weekly", 3, "weekly", { currency: "EUR" });
    await seedSubscription("spender", "Paused", 99, "monthly", { status: "paused" });
    const { data } = await tool(await connect(await principalFor("spender", ["read"])), "spending_summary");
    expect(data).toEqual({ activeSubscriptions: 3, byCurrency: { USD: { monthly: 20, yearly: 240, subscriptions: 2 }, EUR: { monthly: 13, yearly: 156, subscriptions: 1 } } });
  });
});

describe("propose_subscription", () => {
  it("adds a pending proposal for a person to review and writes no subscription", async () => {
    const principal = await principalFor("proposer");
    const client = await connect(principal);
    const { isError, data } = await tool(client, "propose_subscription", { ...PROPOSAL, evidence: "Seen in a statement sent to jane.doe@example.com: Fastmail 5.00 monthly." });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ result: "pending_review", written: false, status: "pending", guardrails: { ok: true, failed: [] } });
    expect(data.next).toContain("https://app.example/#/review");
    expect(await listSubscriptions(db.pool, "proposer")).toHaveLength(0);

    const p = (await getProposal(db.pool, "proposer", data.proposalId))!;
    expect(p).toMatchObject({ origin: "agent", status: "pending", model: "test-client/1.0.0", promptVersion: "mcp-v1", emailSender: "agent:test agent" });
    expect(p.proposed).toMatchObject({ name: "Fastmail", amount: 5, currency: "USD", billingCycle: "monthly", nextPaymentDate: day(0) });
    expect(p.redactedSnippet.join(" ")).not.toContain("jane.doe@example.com");

    const audit = await db.pool.query("select action, actor_type, actor_id from audit_log where entity_id = $1 order by id", [p.id]);
    expect(audit.rows).toEqual([
      { action: "proposal.created", actor_type: "agent", actor_id: principal.tokenId },
      { action: "guardrail.passed", actor_type: "system", actor_id: "guardrails" },
    ]);
  });

  it("an out-of-policy amount is reported truthfully and cannot be approved as is", async () => {
    const client = await connect(await principalFor("overspender"));
    const { data } = await tool(client, "propose_subscription", { ...PROPOSAL, name: "Yacht club", amount: 99_999 });
    expect(data).toMatchObject({ result: "pending_review", written: false, guardrails: { ok: false } });
    expect(data.guardrails.failed.map((f: any) => f.rule)).toEqual(["amount"]);
    const decision = await decideProposal(db.pool, { userId: "overspender", requestId: "human-1" }, data.proposalId, { decision: "approve", reason: "let us see" });
    expect(decision.status).toBe("blocked");
    expect(await listSubscriptions(db.pool, "overspender")).toHaveLength(0);
  });

  it("a duplicate of an active subscription is blocked at once", async () => {
    await seedSubscription("duper", "Fastmail", 5, "monthly");
    const { data } = await tool(await connect(await principalFor("duper")), "propose_subscription", PROPOSAL);
    expect(data).toMatchObject({ result: "blocked", written: false, status: "blocked" });
    expect(data.guardrails.failed.map((f: any) => f.rule)).toEqual(["duplicate"]);
    expect(data.next).toMatch(/Blocked by policy \(duplicate\)/);
  });

  it("the same idempotency key never creates a second proposal", async () => {
    const client = await connect(await principalFor("retrier"));
    const first = await tool(client, "propose_subscription", { ...PROPOSAL, idempotencyKey: "retry-key-0001" });
    const second = await tool(client, "propose_subscription", { ...PROPOSAL, amount: 6, idempotencyKey: "retry-key-0001" });
    expect(second.data).toMatchObject({ result: "already_proposed", written: false, proposalId: first.data.proposalId, status: "pending" });
    const again = await tool(client, "propose_subscription", PROPOSAL); // no key: identical arguments are the key
    const repeat = await tool(client, "propose_subscription", PROPOSAL);
    expect(repeat.data.proposalId).toBe(again.data.proposalId);
    expect((await db.pool.query("select count(*)::int as n from proposals where user_id = 'retrier'")).rows[0].n).toBe(2);
  });

  it("a read-only token is refused and nothing is written", async () => {
    exporter.reset();
    const client = await connect(await principalFor("readonly", ["read"]));
    const { isError, data } = await tool(client, "propose_subscription", PROPOSAL);
    expect(isError).toBe(true);
    expect(data).toEqual({ error: 'This token does not have the "propose" scope.', requiredScope: "propose" });
    expect((await db.pool.query("select count(*)::int as n from proposals where user_id = 'readonly'")).rows[0].n).toBe(0);
    const span = exporter.getFinishedSpans().find((s) => s.name === "mcp.tool")!;
    expect(span.attributes).toMatchObject({ "app.mcp.tool": "propose_subscription", "app.mcp.scope": "propose", "app.mcp.denied": true });
  });

  it("invalid arguments are rejected by the schema before anything runs", async () => {
    const client = await connect(await principalFor("sloppy"));
    const bad = await client.callTool({ name: "propose_subscription", arguments: { ...PROPOSAL, billingCycle: "lifetime", evidence: "short" } });
    expect(bad.isError).toBe(true);
    expect((await db.pool.query("select count(*)::int as n from proposals where user_id = 'sloppy'")).rows[0].n).toBe(0);
  });
});

describe("the human still decides", () => {
  it("an agent proposal becomes a subscription only through a person's approval, and the trail shows both actors", async () => {
    const principal = await principalFor("owner");
    const client = await connect(principal);
    const { data } = await tool(client, "propose_subscription", PROPOSAL);
    const decided = await decideProposal(db.pool, { userId: "owner", requestId: "human-approve" }, data.proposalId, { decision: "approve", reason: "Yes, I pay for this" });
    expect(decided.status).toBe("approved");
    if (decided.status !== "approved") return;
    expect(decided.subscription).toMatchObject({ name: "Fastmail", source: "agent", sourceEmailUrl: null, proposalId: data.proposalId });

    const trail = await tool(client, "get_audit_trail", { entityType: "proposal", id: data.proposalId });
    expect(trail.data.events.map((e: any) => [e.action, e.actorType])).toEqual([
      ["proposal.created", "agent"], ["guardrail.passed", "system"], ["guardrail.passed", "system"], ["approval.approve", "user"],
    ]);
    const after = await tool(client, "get_proposal", { id: data.proposalId });
    expect(after.data.decision).toMatchObject({ decision: "approve", reason: "Yes, I pay for this", subscriptionId: decided.subscription.id });
  });
});

describe("POST /api/mcp over HTTP", () => {
  let server: http.Server;
  let url: URL;

  beforeAll(async () => {
    // The same shape Vercel gives a function: the body is already parsed, res has status() and json().
    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString("utf8");
      const vreq = Object.assign(req, { query: {}, body: text ? JSON.parse(text) : undefined }) as unknown as VercelRequest;
      const vres = Object.assign(res, {
        status(code: number) { res.statusCode = code; return vres; },
        json(body: unknown) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); return vres; },
      }) as unknown as VercelResponse;
      await mcpHandler(vreq, vres);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`);
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); });

  const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "raw", version: "0" } } };
  const post = (headers: Record<string, string>) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(initialize) });

  it("answers 401 with a Bearer challenge without a valid token; a session cookie is not enough", async () => {
    const none = await post({});
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect((await none.json()).error.message).toMatch(/access token/);
    expect((await post({ Authorization: "Bearer stk_not-a-real-token" })).status).toBe(401);
    const cookie = `auth_token=${createSessionToken({ googleId: "http-user", email: "h@example.com", name: "h", picture: "" })}`;
    expect((await post({ Cookie: cookie })).status).toBe(401);
    const revoked = await principalFor("http-user");
    await revokeToken(db.pool, { userId: "http-user", requestId: "r" }, revoked.tokenId);
    expect((await post({ Authorization: `Bearer ${revoked.token}` })).status).toBe(401);
  });

  it("refuses GET: the server is stateless", async () => {
    const res = await fetch(url, { method: "GET" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("a real MCP client connects with a token, lists the tools and proposes; the token records its use", async () => {
    await seedSubscription("http-user", "Existing", 7, "monthly");
    const principal = await principalFor("http-user", ["read", "propose"], "laptop");
    const client = new Client({ name: "http-test-client", version: "2.0.0" });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${principal.token}`, "User-Agent": "http-test-client/2.0.0" } } }));
    expect(client.getServerVersion()).toMatchObject({ name: "subscription-tracker" });
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);

    expect((await tool(client, "list_subscriptions")).data.subscriptions.map((s: any) => s.name)).toEqual(["Existing"]);
    const proposed = await tool(client, "propose_subscription", { ...PROPOSAL, name: "Backblaze" });
    expect(proposed.data).toMatchObject({ result: "pending_review", written: false });
    expect(proposed.data.next).toContain(`http://127.0.0.1:${url.port}/#/review`);
    const p = (await getProposal(db.pool, "http-user", proposed.data.proposalId))!;
    // Stateless HTTP: the clientInfo from initialize is gone by the time a tool is called, so the label is the User-Agent.
    expect(p).toMatchObject({ origin: "agent", model: "http-test-client/2.0.0", emailSender: "agent:laptop" });
    await client.close();

    const record = (await listTokens(db.pool, "http-user")).find((t) => t.id === principal.tokenId)!;
    expect(record.lastUsedAt).not.toBeNull();
  });
});
