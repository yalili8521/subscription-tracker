import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAuth, requestId } from "../_lib/auth.js";
import { getPool, HttpError } from "../_lib/db.js";
import { traced } from "../_lib/telemetry.js";
import {
  assertUuid, createSubscription, createSubscriptionSchema, deleteAllSubscriptions, deleteSubscription,
  getSubscription, listSubscriptions, updateSubscription, updateSubscriptionSchema,
} from "../_lib/subscriptions.js";

async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const ctx = { userId: user.googleId, requestId: requestId(req, res) };

  try {
    const pool = getPool();
    const id = req.query.id as string | undefined;

    if (id) {
      assertUuid(id);
      if (req.method === "GET") {
        const sub = await getSubscription(pool, ctx.userId, id);
        if (!sub) return res.status(404).json({ message: "Not found" });
        return res.json(sub);
      }
      if (req.method === "PATCH") {
        const parsed = updateSubscriptionSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
        const patch = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
        if (Object.keys(patch).length === 0) return res.status(400).json({ message: "No valid fields to update" });
        const result = await updateSubscription(pool, ctx, id, patch);
        if (!result.ok) return res.status(409).json({ message: `Blocked by rule ${result.verdict.blockedBy.join(", ")}`, verdict: result.verdict });
        if (!result.value) return res.status(404).json({ message: "Not found" });
        return res.json(result.value);
      }
      if (req.method === "DELETE") {
        const ok = await deleteSubscription(pool, ctx, id);
        if (!ok) return res.status(404).json({ message: "Not found" });
        return res.json({ success: true });
      }
      res.setHeader("Allow", "GET, PATCH, DELETE");
      return res.status(405).json({ message: "Method not allowed" });
    }

    if (req.method === "GET") return res.json(await listSubscriptions(pool, ctx.userId));

    if (req.method === "POST") {
      const parsed = createSubscriptionSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
      const result = await createSubscription(pool, ctx, parsed.data);
      if (!result.ok) return res.status(409).json({ message: `Blocked by rule ${result.verdict.blockedBy.join(", ")}`, verdict: result.verdict });
      return res.status(201).json(result.value);
    }

    // DELETE /api/subscriptions (no id): delete all for this user
    if (req.method === "DELETE") {
      if (req.body?.confirm !== "delete-all") return res.status(400).json({ message: "Must include {confirm: 'delete-all'} in body" });
      const deleted = await deleteAllSubscriptions(pool, ctx);
      return res.json({ success: true, deleted });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ message: "Method not allowed" });
  } catch (err: any) {
    if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default traced("subscriptions", handler);
