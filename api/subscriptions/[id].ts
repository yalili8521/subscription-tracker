import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";

const MONGODB_URI = process.env.MONGODB_URI || "";
let cached = (global as any).mongoose;
if (!cached) cached = (global as any).mongoose = { conn: null, promise: null };
async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}

const subscriptionSchema = new Schema(
  {
    name: { type: String, required: true }, amount: { type: Number, required: true },
    currency: { type: String, default: "USD" }, billingCycle: { type: String, required: true },
    category: { type: String, required: true }, nextPaymentDate: { type: String, required: true },
    color: { type: String, default: "#01696F" }, icon: { type: String, default: "credit-card" },
    status: { type: String, default: "active" }, notes: { type: String, default: null },
    source: { type: String, default: "manual" },
  },
  { timestamps: false, toJSON: { virtuals: true, transform: (_doc: any, ret: Record<string, any>) => { ret.id = ret._id.toString(); delete ret._id; delete ret.__v; return ret; } } }
);
const Subscription = mongoose.models.Subscription || mongoose.model("Subscription", subscriptionSchema);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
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
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
