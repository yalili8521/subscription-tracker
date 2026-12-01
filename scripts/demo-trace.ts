// Runs the approval flow end to end against a throwaway Postgres with the spans kept in memory, then writes
// docs/trace-sample.json (every span) and docs/trace-sample.md (one waterfall per request plus the failure split).
// The model call is a stub (OPENAI_MODEL=demo-stub) so the sample needs no API key and is reproducible.
//
//   npx tsx scripts/demo-trace.ts
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";

process.env.SESSION_SECRET ||= "demo-session-secret";
process.env.OPENAI_API_KEY = "demo";
process.env.OPENAI_MODEL = "demo-stub";
process.env.AI_PROVIDER = "openai";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = path.join(ROOT, "docs");

const STUB_ANSWERS: Record<string, string> = {
  Netflix: '{"isSubscription": true, "serviceName": "Netflix", "amount": 15.49, "currency": "USD", "billingCycle": "monthly", "confidence": 0.93}',
  Spotify: '{"isSubscription": true, "serviceName": "Spotify Premium", "amount": 11.99, "currency": "USD", "billingCycle": "monthly", "confidence": 0.88}',
  Shipping: '{"isSubscription": true, "serviceName": "Acme Store", "amount": 42.00, "currency": "USD", "billingCycle": "monthly", "confidence": 0.41}',
};

async function main() {
  const { default: startDb } = await import("../tests/setup/global");
  const stopDb = await startDb();
  const { createTestDb } = await import("../tests/helpers/db");
  const { captureSpansInMemory, traced } = await import("../api/_lib/telemetry");
  const exporter = await captureSpansInMemory();
  const db = await createTestDb();
  process.env.DATABASE_URL = db.url;

  const { createSessionToken, requestId } = await import("../api/_lib/auth");
  const { analyzeEmail } = await import("../api/_lib/analysis");
  const { createProposal } = await import("../api/_lib/proposals");
  const { default: proposalsHandler } = await import("../api/proposals/index");

  // Stub the model provider: answer by service name found in the prompt, with a usage block like OpenAI's.
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content as string;
    const emailBlock = prompt.slice(prompt.indexOf("<email>"), prompt.indexOf("</email>")); // the guidelines mention Netflix too
    const key = Object.keys(STUB_ANSWERS).find((k) => emailBlock.includes(k)) ?? "Shipping";
    await new Promise((r) => setTimeout(r, 40));
    return new Response(JSON.stringify({ model: "demo-stub", usage: { prompt_tokens: 210, completion_tokens: 38 }, choices: [{ message: { content: STUB_ANSWERS[key] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const userId = "demo-user";
  const cookie = `auth_token=${createSessionToken({ googleId: userId, email: "demo@example.com", name: "Demo", picture: "" })}`;
  const today = new Date();

  async function call(handler: (req: VercelRequest, res: VercelResponse) => unknown, method: string, query: Record<string, string>, body?: unknown) {
    const out = { status: 200, body: undefined as any };
    const req = { method, query, body, headers: { cookie } } as unknown as VercelRequest;
    const res = { status(c: number) { out.status = c; return res; }, json(b: unknown) { out.body = b; return res; }, setHeader() { return res; } } as unknown as VercelResponse;
    await handler(req, res);
    return out;
  }

  // Request 1: a scan, minus the Gmail API calls (three emails already fetched), through the same wrapper the real function uses.
  const emails = [
    { subject: "Your Netflix receipt", sender: "Netflix <info@account.netflix.com>", body: "Total: $15.49\nBilled monthly\nNext billing date: 2026-12-20" },
    { subject: "Spotify Premium payment confirmation", sender: "Spotify <no-reply@spotify.com>", body: "Amount charged: $11.99\nYour monthly subscription has renewed" },
    { subject: "Your order has shipped", sender: "Acme Store <orders@acme.example>", body: "Order total: $42.00\nTracking number 1Z999" },
  ];
  const ids: string[] = [];
  const scan = traced("gmail", async (req, res) => {
    const reqId = requestId(req, res);
    for (let i = 0; i < emails.length; i++) {
      const e = emails[i];
      const result = await analyzeEmail({ subject: e.subject, sender: e.sender, bodyText: e.body });
      const r = await createProposal(db.pool, { userId, requestId: reqId, today, result, email: { gmailMessageId: `demo-${i}`, gmailThreadId: null, rfcMessageId: null, gmailAccount: "demo@example.com", subject: e.subject, sender: e.sender, date: isoDay(daysAgo(today, 8 + i)) } });
      if (r.status === "created") ids.push(r.proposal.id);
    }
    res.json({ proposed: ids.length });
  });
  await call(scan, "POST", { action: "scan" });

  // Request 2: approve Netflix. Request 3: edit Spotify to an out-of-policy amount (blocked). Request 4: reject the shipping email.
  const approve = await call(proposalsHandler, "POST", { action: "decide", id: ids[0] }, { decision: "approve", reason: "Matches the charge on my card statement" });
  const blocked = await call(proposalsHandler, "POST", { action: "decide", id: ids[1] }, { decision: "edit", reason: "Typo test: absurd amount", edits: { amount: 99_999 } });
  const rejected = await call(proposalsHandler, "POST", { action: "decide", id: ids[2] }, { decision: "reject", reason: "One-time order, not a subscription" });
  if (approve.status !== 200 || blocked.status !== 409 || rejected.status !== 200) throw new Error(`unexpected statuses ${approve.status} ${blocked.status} ${rejected.status}`);

  await globalThis.__otelProvider?.forceFlush();
  const spans = exporter.getFinishedSpans().slice().sort((a, b) => hr(a.startTime) - hr(b.startTime));
  fs.writeFileSync(path.join(DOCS, "trace-sample.json"), JSON.stringify(spans.map(toJson), null, 2) + "\n");
  fs.writeFileSync(path.join(DOCS, "trace-sample.md"), renderMarkdown(spans));
  console.log(`${spans.length} spans in ${new Set(spans.map((s) => s.spanContext().traceId)).size} traces written to docs/trace-sample.json and docs/trace-sample.md`);

  await globalThis.__pgPool?.end();
  await db.close();
  await stopDb();
}

const hr = (t: [number, number]) => t[0] * 1000 + t[1] / 1e6;
const daysAgo = (d: Date, n: number) => new Date(d.getTime() - n * 86_400_000);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function toJson(s: ReadableSpan) {
  return {
    traceId: s.spanContext().traceId,
    spanId: s.spanContext().spanId,
    parentSpanId: s.parentSpanContext?.spanId ?? null,
    name: s.name,
    kind: ["INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER"][s.kind],
    startTime: new Date(hr(s.startTime)).toISOString(),
    durationMs: Math.round(hr(s.duration) * 100) / 100,
    status: s.status.code === 2 ? "ERROR" : s.status.code === 1 ? "OK" : "UNSET",
    attributes: s.attributes,
    events: s.events.map((e) => ({ name: e.name, message: e.attributes?.["exception.message"] ?? null })),
  };
}

const SHOWN = ["http.response.status_code", "app.action", "app.proposal.outcome", "app.proposal.status", "app.decision", "app.guardrail.ok", "app.guardrail.blocked_by", "app.failure.source", "app.audit.action", "app.audit.rule", "app.tx.outcome", "gen_ai.response.model", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "app.analysis.confidence", "app.model.fallback_used"];

function renderMarkdown(spans: ReadableSpan[]): string {
  const out: string[] = ["# Sample traces", "", "Generated by `npx tsx scripts/demo-trace.ts` against an embedded PostgreSQL with the model provider stubbed (`demo-stub`, fixed answers, 40 ms latency). The scan request starts from three already fetched emails, so the `tool.gmail.list` and `tool.gmail.get` spans of a real scan are absent. Times are relative to the root span of each request.", ""];
  const traces = new Map<string, ReadableSpan[]>();
  for (const s of spans) traces.set(s.spanContext().traceId, [...(traces.get(s.spanContext().traceId) ?? []), s]);
  for (const list of Array.from(traces.values())) {
    const root = list.find((s) => !s.parentSpanContext) ?? list[0];
    const t0 = hr(root.startTime);
    const status = root.attributes["http.response.status_code"];
    out.push(`## ${root.name}${status !== undefined ? ` → ${status}` : ""}`, "", `${list.length} spans, ${Math.round(hr(root.duration))} ms. Request id \`${root.attributes["app.request_id"] ?? ""}\`.`, "", "| Span | Start (ms) | Duration (ms) | Attributes |", "|---|---:|---:|---|");
    const children = (p: ReadableSpan) => list.filter((s) => s.parentSpanContext?.spanId === p.spanContext().spanId).sort((a, b) => hr(a.startTime) - hr(b.startTime));
    const walk = (s: ReadableSpan, depth: number) => {
      const attrs = SHOWN.filter((k) => s.attributes[k] !== undefined).map((k) => `${k.replace(/^app\./, "")}=${JSON.stringify(s.attributes[k])}`).join(", ");
      const mark = s.status.code === 2 ? " ✗" : "";
      out.push(`| ${"&nbsp;&nbsp;".repeat(depth)}${s.name}${mark} | ${(hr(s.startTime) - t0).toFixed(1)} | ${hr(s.duration).toFixed(1)} | ${attrs} |`);
      for (const c of children(s)) walk(c, depth + 1);
    };
    walk(root, 0);
    out.push("");
  }
  const sources = new Map<string, number>();
  for (const s of spans) { const src = s.attributes["app.failure.source"]; if (typeof src === "string") sources.set(src, (sources.get(src) ?? 0) + 1); }
  out.push("## Failure sources in this sample", "", "Spans carrying `app.failure.source`, counted by value:", "", "| Source | Spans | Meaning |", "|---|---:|---|");
  const meaning: Record<string, string> = { model: "the provider call failed or its output did not parse", tool: "a Gmail API or database call failed", guardrail: "a deterministic rule blocked the write", human: "the reviewer rejected the model's proposal" };
  for (const k of ["model", "tool", "guardrail", "human"]) out.push(`| ${k} | ${sources.get(k) ?? 0} | ${meaning[k]} |`);
  out.push("");
  return out.join("\n");
}

main().catch((err) => { console.error(err); process.exit(1); });
