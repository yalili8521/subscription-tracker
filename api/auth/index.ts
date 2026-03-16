import type { VercelRequest, VercelResponse } from "@vercel/node";
import { OAuth2Client } from "google-auth-library";
import { verifyAuth, createSessionToken } from "../lib/auth";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const action = req.query.action as string | undefined;

  // POST /api/auth?action=login
  if (action === "login" && req.method === "POST") {
    const { credential } = req.body || {};
    if (!credential) {
      return res.status(400).json({ message: "Missing credential" });
    }

    try {
      const client = new OAuth2Client(GOOGLE_CLIENT_ID);
      const ticket = await client.verifyIdToken({
        idToken: credential,
        audience: GOOGLE_CLIENT_ID,
      });

      const payload = ticket.getPayload();
      if (!payload || !payload.sub) {
        return res.status(401).json({ message: "Invalid token" });
      }

      const user = {
        googleId: payload.sub,
        email: payload.email || "",
        name: payload.name || "",
        picture: payload.picture || "",
      };

      const token = createSessionToken(user);
      const maxAge = 30 * 24 * 60 * 60;

      res.setHeader(
        "Set-Cookie",
        `auth_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}; Secure`
      );

      return res.json({ success: true, user: { email: user.email, name: user.name, picture: user.picture } });
    } catch (err: any) {
      console.error("Login error:", err.message);
      return res.status(401).json({ message: "Authentication failed" });
    }
  }

  // GET /api/auth?action=check
  if (action === "check" && req.method === "GET") {
    const user = verifyAuth(req);
    if (user) {
      return res.json({
        authenticated: true,
        user: { email: user.email, name: user.name, picture: user.picture },
      });
    }
    return res.status(401).json({ authenticated: false });
  }

  // POST /api/auth?action=logout
  if (action === "logout" && req.method === "POST") {
    res.setHeader(
      "Set-Cookie",
      "auth_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"
    );
    return res.json({ success: true });
  }

  return res.status(400).json({ message: "Invalid action. Use ?action=login|check|logout" });
}
