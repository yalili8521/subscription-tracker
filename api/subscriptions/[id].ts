import type { VercelRequest, VercelResponse } from "@vercel/node";
import { connectDB } from "../_lib/db";
import { Subscription } from "../_lib/models";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  await connectDB();

  const { id } = req.query;
  if (typeof id !== "string") return res.status(400).json({ message: "Invalid ID" });

  if (req.method === "GET") {
    const sub = await Subscription.findById(id);
    if (!sub) return res.status(404).json({ message: "Not found" });
    return res.json(sub.toJSON());
  }

  if (req.method === "PATCH") {
    const sub = await Subscription.findByIdAndUpdate(id, req.body, { new: true });
    if (!sub) return res.status(404).json({ message: "Not found" });
    return res.json(sub.toJSON());
  }

  if (req.method === "DELETE") {
    const sub = await Subscription.findByIdAndDelete(id);
    if (!sub) return res.status(404).json({ message: "Not found" });
    return res.json({ success: true });
  }

  res.setHeader("Allow", "GET, PATCH, DELETE");
  return res.status(405).json({ message: "Method not allowed" });
}
