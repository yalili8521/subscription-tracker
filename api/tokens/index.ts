// Access tokens for agents. Managed only from a signed-in browser session: a token cannot create or revoke tokens.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAuth, requestId } from "../_lib/auth.js";
import { getPool, HttpError } from "../_lib/db.js";
import { assertUuid } from "../_lib/subscriptions.js";
import { createToken, createTokenSchema, listTokens, revokeToken } from "../_lib/tokens.js";
import { traced } from "../_lib/telemetry.js";

async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const ctx = { userId: user.googleId, requestId: requestId(req, res) };

  try {
    const pool = getPool();

    if (req.method === "GET") return res.json(await listTokens(pool, ctx.userId));

    // POST /api/tokens  body: { name, scopes }. The token is in the response once and never again.
    if (req.method === "POST") {
      const parsed = createTokenSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
      const { token, record } = await createToken(pool, ctx, parsed.data);
      return res.status(201).json({ token, record });
    }

    // DELETE /api/tokens?id=...  revokes (permanent)
    if (req.method === "DELETE") {
      const ok = await revokeToken(pool, ctx, assertUuid(req.query.id));
      if (!ok) return res.status(404).json({ message: "Not found" });
      return res.json({ success: true });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ message: "Method not allowed" });
  } catch (err: any) {
    if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default traced("tokens", handler);
