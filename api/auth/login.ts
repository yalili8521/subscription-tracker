import type { VercelRequest, VercelResponse } from "@vercel/node";
import { OAuth2Client } from "google-auth-library";
import { createSessionToken } from "../lib/auth";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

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
    const maxAge = 30 * 24 * 60 * 60; // 30 days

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
