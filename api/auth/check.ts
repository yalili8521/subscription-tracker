import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAuth } from "../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "Method not allowed" });
  }

  if (verifyAuth(req)) {
    return res.json({ authenticated: true });
  }

  return res.status(401).json({ authenticated: false });
}
