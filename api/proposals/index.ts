import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAuth, requestId } from "../_lib/auth.js";
import { getPool, HttpError } from "../_lib/db.js";
import { assertUuid } from "../_lib/subscriptions.js";
import { decideProposal, decisionSchema, getProposal, listProposals, type Proposal } from "../_lib/proposals.js";
import { traced } from "../_lib/telemetry.js";

const STATUSES: Proposal["status"][] = ["pending", "approved", "rejected", "blocked"];

async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const ctx = { userId: user.googleId, requestId: requestId(req, res) };
  const action = req.query.action as string | undefined;

  try {
    const pool = getPool();

    // GET /api/proposals?status=pending,blocked
    if (!action && req.method === "GET") {
      const id = req.query.id as string | undefined;
      if (id) {
        const p = await getProposal(pool, ctx.userId, assertUuid(id));
        return p ? res.json(p) : res.status(404).json({ message: "Not found" });
      }
      const raw = typeof req.query.status === "string" ? req.query.status.split(",") : [];
      const statuses = raw.filter((s): s is Proposal["status"] => (STATUSES as string[]).includes(s));
      return res.json(await listProposals(pool, ctx.userId, statuses.length ? statuses : undefined));
    }

    // POST /api/proposals?action=decide&id=...  body: { decision, reason, edits? }
    if (action === "decide" && req.method === "POST") {
      const id = assertUuid(req.query.id);
      const parsed = decisionSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
      const result = await decideProposal(pool, ctx, id, parsed.data);
      if (result.status === "blocked") {
        const status = result.verdict.blockedBy[0] === "owner" ? 403 : 409;
        return res.status(status).json({ status: "blocked", message: `Blocked by rule ${result.verdict.blockedBy.join(", ")}`, verdict: result.verdict, proposal: result.proposal });
      }
      return res.json(result);
    }

    return res.status(400).json({ message: "Invalid request" });
  } catch (err: any) {
    if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default traced("proposals", handler);
