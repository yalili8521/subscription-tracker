import type { VercelRequest, VercelResponse } from "@vercel/node";
import { connectDB } from "./_lib/db";
import { Subscription } from "./_lib/models";

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    await connectDB();
    const count = await Subscription.countDocuments();
    return res.json({ status: "ok", count });
  } catch (err: any) {
    return res.status(500).json({ status: "error", error: err.message, stack: err.stack });
  }
}
