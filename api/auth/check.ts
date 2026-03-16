import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAuth } from "../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "Method not allowed" });
  }

  const user = verifyAuth(req);
  if (user) {
    return res.json({
      authenticated: true,
      user: { email: user.email, name: user.name, picture: user.picture },
    });
  }

  return res.status(401).json({ authenticated: false });
}
