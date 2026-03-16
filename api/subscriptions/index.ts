import type { VercelRequest, VercelResponse } from "@vercel/node";
import { connectDB } from "../_lib/db";
import { Subscription } from "../_lib/models";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    await connectDB();

    if (req.method === "GET") {
      const subs = await Subscription.find().sort({ _id: 1 });
      return res.json(subs.map((s) => s.toJSON()));
    }

    if (req.method === "POST") {
      const { name, amount, currency, billingCycle, category, nextPaymentDate, color, icon, status, notes, source } = req.body;
      if (!name || amount == null || !billingCycle || !category || !nextPaymentDate) {
        return res.status(400).json({ message: "Missing required fields" });
      }
      const sub = await Subscription.create({
        name, amount, currency: currency || "USD", billingCycle, category,
        nextPaymentDate, color: color || "#01696F", icon: icon || "credit-card",
        status: status || "active", notes: notes || null, source: source || "manual",
      });
      return res.status(201).json(sub.toJSON());
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ message: "Method not allowed" });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
