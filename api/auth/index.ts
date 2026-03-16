import type { VercelRequest, VercelResponse } from "@vercel/node";
import { OAuth2Client } from "google-auth-library";
import crypto from "crypto";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const TOKEN_SECRET = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!TOKEN_SECRET) throw new Error("SESSION_SECRET environment variable is required");

interface AuthUser { googleId: string; email: string; name: string; picture: string; }

function createSessionToken(user: AuthUser): string {
  const payload = JSON.stringify({ googleId: user.googleId, email: user.email, name: user.name, picture: user.picture, ts: Date.now() });
  const hmac = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
  return Buffer.from(payload).toString("base64") + "." + hmac;
}

function verifyAuth(req: VercelRequest): AuthUser | null {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/auth_token=([^;]+)/);
  if (!match) return null;
  const token = match[1];
  const dotIndex = token.lastIndexOf(".");
  if (dotIndex === -1) return null;
  const payload = token.substring(0, dotIndex);
  const signature = token.substring(dotIndex + 1);
  let decoded: string;
  try { decoded = Buffer.from(payload, "base64").toString(); } catch { return null; }
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(decoded).digest("hex");
  try { if (!crypto.timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) return null; } catch { return null; }
  try {
    const data = JSON.parse(decoded);
    if (Date.now() - data.ts > 30 * 24 * 60 * 60 * 1000) return null;
    if (!data.googleId) return null;
    return { googleId: data.googleId, email: data.email || "", name: data.name || "", picture: data.picture || "" };
  } catch { return null; }
}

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
