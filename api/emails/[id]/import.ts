import type { VercelRequest, VercelResponse } from "@vercel/node";
import { connectDB } from "../../_lib/db";
import { ParsedEmail, Subscription } from "../../_lib/models";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  await connectDB();

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  const { id } = req.query;
  if (typeof id !== "string") return res.status(400).json({ message: "Invalid ID" });

  const email = await ParsedEmail.findById(id);
  if (!email) return res.status(404).json({ message: "Email not found" });

  const nextDate = new Date(new Date(email.date).getTime() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];

  const sub = await Subscription.create({
    name: email.detectedService || "Unknown Service",
    amount: email.detectedAmount || 0,
    currency: "USD",
    billingCycle: email.detectedCycle || "monthly",
    category: "software",
    nextPaymentDate: nextDate,
    color: "#01696F",
    icon: "mail",
    status: "active",
    notes: `Imported from email: ${email.subject}`,
    source: "email",
  });

  await ParsedEmail.findByIdAndUpdate(id, { imported: 1 });
  return res.status(201).json(sub.toJSON());
}
