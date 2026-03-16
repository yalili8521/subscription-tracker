import type { VercelRequest } from "@vercel/node";
import crypto from "crypto";

const TOKEN_SECRET = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!TOKEN_SECRET) throw new Error("SESSION_SECRET environment variable is required");

export interface AuthUser {
  googleId: string;
  email: string;
  name: string;
  picture: string;
}

export function createSessionToken(user: AuthUser): string {
  const payload = JSON.stringify({
    googleId: user.googleId,
    email: user.email,
    name: user.name,
    picture: user.picture,
    ts: Date.now(),
  });
  const hmac = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
  return Buffer.from(payload).toString("base64") + "." + hmac;
}

export function verifyAuth(req: VercelRequest): AuthUser | null {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/auth_token=([^;]+)/);
  if (!match) return null;

  const token = match[1];
  const dotIndex = token.lastIndexOf(".");
  if (dotIndex === -1) return null;

  const payload = token.substring(0, dotIndex);
  const signature = token.substring(dotIndex + 1);

  let decoded: string;
  try {
    decoded = Buffer.from(payload, "base64").toString();
  } catch {
    return null;
  }

  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(decoded).digest("hex");
  try { if (!crypto.timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) return null; } catch { return null; }

  try {
    const data = JSON.parse(decoded);
    // Check 30-day expiry
    if (Date.now() - data.ts > 30 * 24 * 60 * 60 * 1000) return null;
    // Must have googleId
    if (!data.googleId) return null;
    return {
      googleId: data.googleId,
      email: data.email || "",
      name: data.name || "",
      picture: data.picture || "",
    };
  } catch {
    return null;
  }
}
