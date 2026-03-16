import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "crypto";

const APP_PASSWORD = process.env.APP_PASSWORD || "";
const TOKEN_SECRET = process.env.APP_PASSWORD || "fallback-secret";

function createToken(): string {
  const payload = JSON.stringify({ ts: Date.now() });
  const hmac = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
  return Buffer.from(payload).toString("base64") + "." + hmac;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  if (!APP_PASSWORD) {
    return res.status(500).json({ message: "APP_PASSWORD not configured" });
  }

  const { password } = req.body || {};

  if (!password || password !== APP_PASSWORD) {
    return res.status(401).json({ message: "Invalid password" });
  }

  const token = createToken();
  const maxAge = 30 * 24 * 60 * 60; // 30 days

  res.setHeader(
    "Set-Cookie",
    `auth_token=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}; Secure`
  );

  return res.json({ success: true });
}
