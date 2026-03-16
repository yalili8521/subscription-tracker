import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";
import { verifyAuth } from "../lib/auth";

const MONGODB_URI = process.env.MONGODB_URI || "";
let cached = (global as any).mongoose;
if (!cached) cached = (global as any).mongoose = { conn: null, promise: null };
async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}

const toJsonOpts = { timestamps: false as const, toJSON: { virtuals: true, transform: (_doc: any, ret: Record<string, any>) => { ret.id = ret._id.toString(); delete ret._id; delete ret.__v; return ret; } } };

const Subscription = mongoose.models.Subscription || mongoose.model("Subscription", new Schema(
  { userId: { type: String, required: true, index: true }, name: { type: String, required: true }, amount: { type: Number, required: true }, currency: { type: String, default: "USD" }, billingCycle: { type: String, required: true }, category: { type: String, required: true }, nextPaymentDate: { type: String, required: true }, color: { type: String, default: "#01696F" }, icon: { type: String, default: "credit-card" }, status: { type: String, default: "active" }, notes: { type: String, default: null }, source: { type: String, default: "manual" } },
  toJsonOpts
));

const ParsedEmail = mongoose.models.ParsedEmail || mongoose.model("ParsedEmail", new Schema(
  { userId: { type: String, required: true, index: true }, gmailMessageId: { type: String, default: null }, subject: { type: String, required: true }, sender: { type: String, required: true }, date: { type: String, required: true }, detectedService: { type: String, default: null }, detectedAmount: { type: Number, default: null }, detectedCycle: { type: String, default: null }, imported: { type: Number, default: 0 } },
  toJsonOpts
));

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const userId = user.googleId;

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    await connectDB();

    const { id } = req.query;
    if (typeof id !== "string") return res.status(400).json({ message: "Missing id query parameter" });

    const email = await ParsedEmail.findOne({ _id: id, userId });
    if (!email) return res.status(404).json({ message: "Email not found" });

    const nextDate = new Date(new Date(email.date).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

    const sub = await Subscription.create({
      userId,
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

    await ParsedEmail.findOneAndUpdate({ _id: id, userId }, { imported: 1 });
    return res.status(201).json(sub.toJSON());
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
