// Writes one immutable audit_log row. Call it inside the same transaction as the write it describes.
import type { Queryable } from "./db.js";
import { withSpan } from "./telemetry.js";

export type AuditAction =
  | "scan.started" | "scan.finished"
  | "proposal.created" | "proposal.skipped"
  | "guardrail.passed" | "guardrail.blocked"
  | "approval.approve" | "approval.edit" | "approval.reject"
  | "subscription.created" | "subscription.updated" | "subscription.deleted"
  | "token.created" | "token.revoked";

export interface AuditEntry {
  requestId: string;
  actorType: "user" | "model" | "system" | "agent";
  actorId: string;
  action: AuditAction;
  entityType: "proposal" | "approval" | "subscription" | "scan_run" | "api_token";
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  model?: string | null;
  promptVersion?: string | null;
  rule?: string | null;
  details?: unknown;
}

export async function writeAudit(q: Queryable, e: AuditEntry): Promise<number> {
  const attributes: Record<string, string> = { "app.audit.action": e.action, "app.audit.entity_type": e.entityType };
  if (e.rule) attributes["app.audit.rule"] = e.rule;
  return withSpan("audit.write", attributes, async () => {
    const { rows } = await q.query<{ id: string }>(
      `insert into audit_log (request_id, actor_type, actor_id, action, entity_type, entity_id, before, after, model, prompt_version, rule, details)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
      [
        e.requestId, e.actorType, e.actorId, e.action, e.entityType, e.entityId ?? null,
        e.before === undefined ? null : JSON.stringify(e.before),
        e.after === undefined ? null : JSON.stringify(e.after),
        e.model ?? null, e.promptVersion ?? null, e.rule ?? null,
        e.details === undefined ? null : JSON.stringify(e.details),
      ],
    );
    return Number(rows[0].id);
  });
}
