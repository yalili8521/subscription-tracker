import type { VercelRequest, VercelResponse } from "@vercel/node";

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    const { connectDB } = await import("./_lib/db");
    const { Subscription } = await import("./_lib/models");
    await connectDB();
    const count = await Subscription.countDocuments();
    return res.json({ status: "ok", count, nodeVersion: process.version });
  } catch (err: any) {
    return res.status(500).json({ status: "error", error: err.message, stack: err.stack, nodeVersion: process.version });
  }
}
