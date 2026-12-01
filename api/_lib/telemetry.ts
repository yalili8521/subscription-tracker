// OpenTelemetry for the serverless functions. One span per HTTP request, model call, guardrail verdict, proposal
// decision, database transaction and audit write. Spans are always created (so tests and the demo script can read
// them in memory) but nothing leaves the process unless OTEL_EXPORTER_OTLP_ENDPOINT is set.
import crypto from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { context, trace, SpanKind, SpanStatusCode, type Attributes, type Span } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import {
  BatchSpanProcessor, ConsoleSpanExporter, InMemorySpanExporter, SimpleSpanProcessor, type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

export const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "subscription-tracker";

/** Where a failed request went wrong. Set on the span that observed it; the audit log records the same split. */
export type FailureSource = "model" | "tool" | "guardrail" | "human";

declare global {
  // eslint-disable-next-line no-var
  var __otelProvider: NodeTracerProvider | undefined;
}

const tracer = trace.getTracer(SERVICE_NAME);

function processorsFromEnv(): SpanProcessor[] {
  const processors: SpanProcessor[] = [];
  // OTLP over HTTP. The exporter reads OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS itself.
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) processors.push(new BatchSpanProcessor(new OTLPTraceExporter()));
  // Local debugging: print finished spans to stdout.
  if (process.env.OTEL_TRACES_EXPORTER === "console") processors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
  return processors;
}

/** Registers the tracer provider once per warm instance. Idempotent. */
export function ensureProvider(processors?: SpanProcessor[]): NodeTracerProvider {
  if (!globalThis.__otelProvider) {
    const provider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: SERVICE_NAME,
        [ATTR_SERVICE_VERSION]: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev",
        "deployment.environment.name": process.env.VERCEL_ENV ?? "local",
      }),
      spanProcessors: processors ?? processorsFromEnv(),
    });
    provider.register();
    globalThis.__otelProvider = provider;
  }
  return globalThis.__otelProvider;
}

/** Tests and the demo script: replace the provider with one that keeps every finished span in memory. */
export async function captureSpansInMemory(): Promise<InMemorySpanExporter> {
  if (globalThis.__otelProvider) {
    await globalThis.__otelProvider.shutdown();
    globalThis.__otelProvider = undefined;
    trace.disable();
    context.disable();
  }
  const exporter = new InMemorySpanExporter();
  ensureProvider([new SimpleSpanProcessor(exporter)]);
  return exporter;
}

export function recordError(span: Span, err: unknown, source?: FailureSource): void {
  const e = err instanceof Error ? err : new Error(String(err));
  span.recordException(e);
  span.setStatus({ code: SpanStatusCode.ERROR, message: e.message });
  if (source) span.setAttribute("app.failure.source", source);
}

/** Runs fn inside a new active span. Exceptions are recorded on the span and rethrown. */
export function withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T>, kind: SpanKind = SpanKind.INTERNAL): Promise<T> {
  return tracer.startActiveSpan(name, { kind, attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      recordError(span, err);
      throw err;
    } finally {
      span.end();
    }
  });
}

/** Same as withSpan for synchronous code (the guardrails are pure functions). */
export function withSyncSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => T): T {
  return tracer.startActiveSpan(name, { kind: SpanKind.INTERNAL, attributes }, (span) => {
    try {
      return fn(span);
    } catch (err) {
      recordError(span, err);
      throw err;
    } finally {
      span.end();
    }
  });
}

/** The request id is also the audit_log.request_id, so one id joins a trace to its audit rows. */
export function setRequestId(id: string): void {
  trace.getActiveSpan()?.setAttribute("app.request_id", id);
}

/** Traces leave the server; the audit log does not. User ids go out hashed. */
export function hashUserId(userId: string): string {
  return crypto.createHash("sha256").update(userId).digest("hex").slice(0, 16);
}

/** Adds attributes to whatever span is active (used for request summaries such as scan counts). */
export function annotate(attributes: Attributes): void {
  trace.getActiveSpan()?.setAttributes(attributes);
}

export function setUser(userId: string): void {
  trace.getActiveSpan()?.setAttribute("enduser.id.hash", hashUserId(userId));
}

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<unknown>;

/**
 * Wraps a Vercel function in a SERVER span named after the route and action, records the response status, and
 * flushes the exporter before the function returns (a serverless instance may be frozen right after).
 */
export function traced(route: string, handler: Handler): Handler {
  return async (req, res) => {
    const provider = ensureProvider();
    const action = typeof req.query?.action === "string" ? req.query.action : undefined;
    const method = req.method ?? "GET";
    const attributes: Attributes = { "http.request.method": method, "url.path": `/api/${route}` };
    if (action) attributes["app.action"] = action;

    // Capture the status code through res.status() so it works for the real response and for test doubles.
    let statusCode: number | undefined;
    const originalStatus = res.status.bind(res);
    res.status = ((code: number) => { statusCode = code; return originalStatus(code); }) as VercelResponse["status"];

    try {
      await tracer.startActiveSpan(`${method} /api/${route}${action ? `?action=${action}` : ""}`, { kind: SpanKind.SERVER, attributes }, async (span) => {
        try {
          await handler(req, res);
          const status = statusCode ?? (typeof res.statusCode === "number" ? res.statusCode : 200);
          span.setAttribute("http.response.status_code", status);
          if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        } catch (err) {
          recordError(span, err);
          throw err;
        } finally {
          span.end();
        }
      });
    } finally {
      await provider.forceFlush().catch(() => {});
    }
  };
}
