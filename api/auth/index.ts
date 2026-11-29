import type { VercelRequest, VercelResponse } from "@vercel/node";
import { OAuth2Client } from "google-auth-library";
import { createSessionToken, verifyAuth } from "../_lib/auth.js";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const action = req.query.action as string | undefined;

  // POST /api/auth?action=login
  if (action === "login" && req.method === "POST") {
    const { credential } = req.body || {};
    if (!credential) return res.status(400).json({ message: "Missing credential" });
    try {
      const client = new OAuth2Client(GOOGLE_CLIENT_ID);
      const ticket = await client.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
      const p = ticket.getPayload();
      if (!p || !p.sub) return res.status(401).json({ message: "Invalid token" });
      const user = { googleId: p.sub, email: p.email || "", name: p.name || "", picture: p.picture || "" };
      const token = createSessionToken(user);
      res.setHeader("Set-Cookie", `auth_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}; Secure`);
      return res.json({ success: true, user: { email: user.email, name: user.name, picture: user.picture } });
    } catch (err: any) {
      console.error("Login error:", err.message);
      return res.status(401).json({ message: "Authentication failed" });
    }
  }

  // GET /api/auth?action=check
  if (action === "check" && req.method === "GET") {
    const user = verifyAuth(req);
    if (user) return res.json({ authenticated: true, user: { email: user.email, name: user.name, picture: user.picture } });
    return res.status(401).json({ authenticated: false });
  }

  // POST /api/auth?action=logout
  if (action === "logout" && req.method === "POST") {
    res.setHeader("Set-Cookie", "auth_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure");
    return res.json({ success: true });
  }

  return res.status(400).json({ message: "Invalid action" });
}
