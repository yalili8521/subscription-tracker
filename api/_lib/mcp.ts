// The MCP server an agent talks to. Five read tools and one tool that adds a proposal to the human review queue.
// Nothing here can approve, edit, reject or delete: the decision stays with a person in the app.
import crypto from "crypto";
import type pg from "pg";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { HttpError } from "./db.js";
import { BILLING_CYCLES, EMPTY_ANALYSIS } from "./analysis.js";
import { redactText } from "./redact.js";
import { createProposal, getProposal, listProposals, type Proposal } from "./proposals.js";
import { getSubscription, listSubscriptions } from "./subscriptions.js";
import type { Scope, TokenPrincipal } from "./tokens.js";
import { withSpan } from "./telemetry.js";

export const SERVER_INFO = { name: "subscription-tracker", version: "0.1.0" };
export const AGENT_PROMPT_VERSION = "mcp-v1";
export const TOOL_NAMES = ["list_proposals", "get_proposal", "list_subscriptions", "spending_summary", "get_audit_trail", "propose_subscription"] as const;

export const INSTRUCTIONS = [
  "Read access to the token owner's subscriptions, import proposals and audit trail, plus propose_subscription.",
  "propose_subscription does not create a subscription. It adds a proposal to the owner's review queue, where a person approves, edits or rejects it.",
  "No tool on this server can approve, edit, reject or delete anything. Never tell the user that a subscription was added; say it is waiting for their review.",
].join(" ");

export interface McpContext {
  pool: pg.Pool;
  principal: TokenPrincipal;
  requestId: string;
  /** Where a person reviews proposals, included in propose_subscription's answer. */
  reviewUrl?: string;
  /**
   * What the client called itself outside the MCP handshake (the HTTP User-Agent). The endpoint is stateless, so the
   * clientInfo from initialize is not available on later requests; this is the fallback label for "proposed by".
   */
  clientLabel?: string;
  today?: Date;
}

const STATUSES = ["pending", "approved", "rejected", "blocked"] as const;
const MONTHS_PER_CYCLE: Record<string, number> = { weekly: 12 / 52, monthly: 1, quarterly: 3, yearly: 12 };

function ok(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

function fail(error: string, extra: Record<string, unknown> = {}): CallToolResult {
  const data = { error, ...extra };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

function proposalSummary(p: Proposal) {
  return {
    id: p.id, status: p.status, origin: p.origin, name: p.proposed.name, amount: p.proposed.amount, currency: p.proposed.currency,
    billingCycle: p.proposed.billingCycle, nextPaymentDate: p.proposed.nextPaymentDate, confidence: p.confidence,
    blockedBy: p.guardrailVerdict?.blockedBy ?? [], createdAt: p.createdAt,
  };
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function buildMcpServer(ctx: McpContext): McpServer {
  const { pool, principal } = ctx;
  const userId = principal.userId;
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  /** Every tool runs in its own span and is refused up front when the token lacks the scope. */
  function run(name: string, scope: Scope, fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
    return withSpan("mcp.tool", { "app.mcp.tool": name, "app.mcp.token_id": principal.tokenId, "app.mcp.scope": scope }, async (span) => {
      if (!principal.scopes.includes(scope)) {
        span.setAttribute("app.mcp.denied", true);
        return fail(`This token does not have the "${scope}" scope.`, { requiredScope: scope });
      }
      try {
        const result = await fn();
        span.setAttribute("app.mcp.is_error", result.isError === true);
        return result;
      } catch (err) {
        if (err instanceof HttpError) return fail(err.message);
        throw err;
      }
    });
  }

  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool("list_proposals", {
    title: "List import proposals",
    description: "Proposals in the owner's review queue, newest first (at most 100). Each is something a model or an agent suggested; only approved ones became subscriptions.",
    inputSchema: { status: z.array(z.enum(STATUSES)).optional().describe("Filter by status. Omit for all.") },
    annotations: readOnly,
  }, ({ status }) => run("list_proposals", "read", async () => {
    const all = await listProposals(pool, userId, status?.length ? status : undefined);
    return ok({ total: all.length, proposals: all.slice(0, 100).map(proposalSummary) });
  }));

  server.registerTool("get_proposal", {
    title: "Get one proposal",
    description: "One proposal with its evidence (the redacted lines the model saw, or the agent's stated reason), the guardrail verdict and the human decision if there is one.",
    inputSchema: { id: z.string().uuid() },
    annotations: readOnly,
  }, ({ id }) => run("get_proposal", "read", async () => {
    const p = await getProposal(pool, userId, id);
    if (!p) return fail("Proposal not found");
    return ok({
      ...proposalSummary(p), evidence: p.redactedSnippet, proposedBy: p.model, promptVersion: p.promptVersion,
      guardrails: (p.guardrailVerdict?.results ?? []).map((r) => ({ rule: r.rule, ok: r.ok, detail: r.detail })),
      decision: p.decision ? { decision: p.decision.decision, reason: p.decision.reason, decidedAt: p.decision.createdAt, subscriptionId: p.decision.subscriptionId } : null,
    });
  }));

  server.registerTool("list_subscriptions", {
    title: "List subscriptions",
    description: "The owner's subscriptions. Every one of them was entered or approved by a person.",
    inputSchema: {},
    annotations: readOnly,
  }, () => run("list_subscriptions", "read", async () => {
    const subs = await listSubscriptions(pool, userId);
    return ok({
      total: subs.length,
      subscriptions: subs.map((s) => ({ id: s.id, name: s.name, amount: s.amount, currency: s.currency, billingCycle: s.billingCycle, nextPaymentDate: s.nextPaymentDate, status: s.status, category: s.category, source: s.source })),
    });
  }));

  server.registerTool("spending_summary", {
    title: "Spending summary",
    description: "Monthly and yearly cost of the active subscriptions, per currency (no conversion between currencies).",
    inputSchema: {},
    annotations: readOnly,
  }, () => run("spending_summary", "read", async () => {
    const active = (await listSubscriptions(pool, userId)).filter((s) => s.status === "active");
    const byCurrency: Record<string, { monthly: number; yearly: number; subscriptions: number }> = {};
    for (const s of active) {
      const monthly = s.amount / (MONTHS_PER_CYCLE[s.billingCycle] ?? 1);
      const c = (byCurrency[s.currency] ??= { monthly: 0, yearly: 0, subscriptions: 0 });
      c.monthly += monthly;
      c.yearly += monthly * 12;
      c.subscriptions += 1;
    }
    for (const c of Object.values(byCurrency)) {
      c.monthly = Math.round(c.monthly * 100) / 100;
      c.yearly = Math.round(c.yearly * 100) / 100;
    }
    return ok({ activeSubscriptions: active.length, byCurrency });
  }));

  server.registerTool("get_audit_trail", {
    title: "Audit trail of one proposal or subscription",
    description: "The append-only audit rows for one of the owner's proposals or subscriptions, oldest first: who or what acted, the action, and the guardrail rule when one fired.",
    inputSchema: { entityType: z.enum(["proposal", "subscription"]), id: z.string().uuid() },
    annotations: readOnly,
  }, ({ entityType, id }) => run("get_audit_trail", "read", async () => {
    const owned = entityType === "proposal" ? await getProposal(pool, userId, id) : await getSubscription(pool, userId, id);
    if (!owned) return fail(`${entityType === "proposal" ? "Proposal" : "Subscription"} not found`);
    const { rows } = await pool.query(
      `select at, action, actor_type, rule, request_id from audit_log where entity_type = $1 and entity_id = $2 order by id limit 200`,
      [entityType, id],
    );
    return ok({ entityType, id, events: rows.map((r) => ({ at: new Date(r.at).toISOString(), action: r.action, actorType: r.actor_type, rule: r.rule, requestId: r.request_id })) });
  }));

  server.registerTool("propose_subscription", {
    title: "Propose a subscription for human review",
    description: "Adds a proposal to the owner's review queue. It does NOT create a subscription: a person has to approve it in the app. The answer says whether the proposal is pending or was blocked by a policy rule, and always has written=false.",
    inputSchema: {
      name: z.string().trim().min(1).max(200).describe("Consumer-facing service name, for example \"Netflix\""),
      amount: z.number().describe("Charge per billing cycle"),
      currency: z.string().trim().length(3).describe("ISO 4217 code, for example USD"),
      billingCycle: z.enum(BILLING_CYCLES),
      nextPaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD. Defaults to today; the reviewer can correct it."),
      evidence: z.string().trim().min(10).max(1000).describe("Why you believe this subscription exists. Shown to the reviewer."),
      idempotencyKey: z.string().regex(/^[\w.:-]{8,100}$/).optional().describe("Repeat the same key to retry safely without creating a second proposal."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args) => run("propose_subscription", "propose", async () => {
    const today = ctx.today ?? new Date();
    const currency = args.currency.toUpperCase();
    const client = server.server.getClientVersion();
    const proposedBy = (client ? `${client.name}/${client.version}` : ctx.clientLabel || "mcp-client").slice(0, 80);
    const key = args.idempotencyKey ?? crypto.createHash("sha256").update(JSON.stringify([args.name, args.amount, currency, args.billingCycle, args.nextPaymentDate ?? null])).digest("hex").slice(0, 32);
    const email = {
      gmailMessageId: null, gmailThreadId: null, rfcMessageId: `mcp:${principal.tokenId}:${key}`, gmailAccount: null,
      subject: `Agent proposal: ${args.name}`, sender: `agent:${principal.name}`, date: isoDay(today),
    };
    const outcome = await createProposal(pool, {
      userId, requestId: ctx.requestId, email, today, agent: { tokenId: principal.tokenId }, nextPaymentDate: args.nextPaymentDate,
      result: {
        analysis: { ...EMPTY_ANALYSIS, isSubscription: true, serviceName: args.name, amount: args.amount, currency, billingCycle: args.billingCycle },
        model: proposedBy, promptVersion: AGENT_PROMPT_VERSION, error: null,
        rawOutput: JSON.stringify({ ...args, currency }),
        snippet: redactText(args.evidence).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 12),
      },
    });
    const next = `A person must approve, edit or reject this in the review queue${ctx.reviewUrl ? ` (${ctx.reviewUrl})` : ""}. This server cannot do that.`;
    if (outcome.status === "skipped") {
      const { rows } = await pool.query(`select id, status from proposals where user_id = $1 and rfc_message_id = $2`, [userId, email.rfcMessageId]);
      return ok({ result: "already_proposed", written: false, proposalId: rows[0]?.id ?? null, status: rows[0]?.status ?? null, next });
    }
    const p = outcome.proposal;
    const failed = (p.guardrailVerdict?.results ?? []).filter((r) => !r.ok).map((r) => ({ rule: r.rule, detail: r.detail }));
    return ok({
      result: p.status === "blocked" ? "blocked" : "pending_review", written: false, proposalId: p.id, status: p.status,
      guardrails: { ok: failed.length === 0, failed },
      next: p.status === "blocked" ? `Blocked by policy (${failed.map((f) => f.rule).join(", ")}). It stays in the queue as blocked; a person can still reject it.` : next,
    });
  }));

  return server;
}
