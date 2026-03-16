import type { VercelRequest } from "@vercel/node";
import crypto from "crypto";

const TOKEN_SECRET = process.env.APP_PASSWORD || "fallback-secret";

export function verifyAuth(req: VercelRequest): boolean {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/auth_token=([^;]+)/);
  if (!match) return false;

  const token = match[1];
  const dotIndex = token.lastIndexOf(".");
  if (dotIndex === -1) return false;

  const payload = token.substring(0, dotIndex);
  const signature = token.substring(dotIndex + 1);

  const expected = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(Buffer.from(payload, "base64").toString())
    .digest("hex");
  if (signature !== expected) return false;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64").toString());
    if (Date.now() - data.ts > 30 * 24 * 60 * 60 * 1000) return false;
  } catch {
    return false;
  }

  return true;
}
