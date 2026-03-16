import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";
import crypto from "crypto";
import { z } from "zod";

const TOKEN_SECRET = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!TOKEN_SECRET) throw new Error("SESSION_SECRET environment variable is required");
interface AuthUser { googleId: string; email: string; name: string; picture: string; }
function verifyAuth(req: VercelRequest): AuthUser | null {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/auth_token=([^;]+)/);
  if (!match) return null;
  const token = match[1], dotIndex = token.lastIndexOf(".");
  if (dotIndex === -1) return null;
  const payload = token.substring(0, dotIndex), signature = token.substring(dotIndex + 1);
  let decoded: string;
  try { decoded = Buffer.from(payload, "base64").toString(); } catch { return null; }
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(decoded).digest("hex");
  try { if (!crypto.timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) return null; } catch { return null; }
  try {
    const data = JSON.parse(decoded);
    if (Date.now() - data.ts > 30 * 24 * 60 * 60 * 1000 || !data.googleId) return null;
    return { googleId: data.googleId, email: data.email || "", name: data.name || "", picture: data.picture || "" };
  } catch { return null; }
}

const MONGODB_URI = process.env.MONGODB_URI || "";

let cached = (global as any).mongoose;
if (!cached) cached = (global as any).mongoose = { conn: null, promise: null };

async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!cached.promise) {
    cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

const subscriptionSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "USD" },
    billingCycle: { type: String, required: true },
    category: { type: String, required: true },
    nextPaymentDate: { type: String, required: true },
    color: { type: String, default: "#01696F" },
    icon: { type: String, default: "credit-card" },
    status: { type: String, default: "active" },
    notes: { type: String, default: null },
    source: { type: String, default: "manual" },
    sourceEmailId: { type: String, default: null },
    sourceEmailUrl: { type: String, default: null },
    sourceEmailSubject: { type: String, default: null },
    sourceEmailSender: { type: String, default: null },
    sourceEmailDate: { type: String, default: null },
  },
  {
    timestamps: false,
    toJSON: {
      virtuals: true,
      transform: (_doc: any, ret: Record<string, any>) => {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

const Subscription = mongoose.models.Subscription || mongoose.model("Subscription", subscriptionSchema);

const createSubSchema = z.object({
  name: z.string().min(1).max(200),
  amount: z.number().min(0).max(999999),
  currency: z.string().max(5).default("USD"),
  billingCycle: z.enum(["monthly", "yearly", "weekly", "quarterly"]),
  category: z.string().min(1).max(50),
  nextPaymentDate: z.string().min(1).max(20),
  color: z.string().max(20).default("#01696F"),
  icon: z.string().max(50).default("credit-card"),
  status: z.enum(["active", "paused", "cancelled"]).default("active"),
  notes: z.string().max(1000).nullable().default(null),
  source: z.string().max(20).default("manual"),
});

const updateSubSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  amount: z.number().min(0).max(999999).optional(),
  currency: z.string().max(5).optional(),
  billingCycle: z.enum(["monthly", "yearly", "weekly", "quarterly"]).optional(),
  category: z.string().min(1).max(50).optional(),
  nextPaymentDate: z.string().min(1).max(20).optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
  status: z.enum(["active", "paused", "cancelled"]).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const parsedEmailSchema = new Schema({
  userId: { type: String, required: true, index: true },
  gmailMessageId: { type: String, default: null },
  subject: { type: String, required: true },
  sender: { type: String, required: true },
  date: { type: String, required: true },
  detectedService: { type: String, default: null },
  detectedAmount: { type: Number, default: null },
  detectedCycle: { type: String, default: null },
  detectedCurrency: { type: String, default: null },
  imported: { type: Number, default: 0 },
});
const ParsedEmail = mongoose.models.ParsedEmail || mongoose.model("ParsedEmail", parsedEmailSchema);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const userId = user.googleId;

  try {
    await connectDB();

    const id = req.query.id as string | undefined;

    // Single subscription operations (when ?id= is provided)
    if (id) {
      if (typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ message: "Invalid id" });
      if (req.method === "GET") {
        const sub = await Subscription.findOne({ _id: id, userId });
        if (!sub) return res.status(404).json({ message: "Not found" });
        return res.json(sub.toJSON());
      }
      if (req.method === "PATCH") {
        const parsed = updateSubSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
        const updates = Object.fromEntries(Object.entries(parsed.data).filter(([_, v]) => v !== undefined));
        if (Object.keys(updates).length === 0) return res.status(400).json({ message: "No valid fields to update" });
        const sub = await Subscription.findOneAndUpdate({ _id: id, userId }, updates, { new: true });
        if (!sub) return res.status(404).json({ message: "Not found" });
        return res.json(sub.toJSON());
      }
      if (req.method === "DELETE") {
        const sub = await Subscription.findOneAndDelete({ _id: id, userId });
        if (!sub) return res.status(404).json({ message: "Not found" });
        // If this was imported from email, reset the linked email's imported flag
        if (sub.source === "email" && sub.sourceEmailId) {
          await ParsedEmail.findOneAndUpdate({ _id: sub.sourceEmailId, userId }, { imported: 0 });
        }
        return res.json({ success: true });
      }
      res.setHeader("Allow", "GET, PATCH, DELETE");
      return res.status(405).json({ message: "Method not allowed" });
    }

    // Collection operations (no id)
    if (req.method === "GET") {
      const subs = await Subscription.find({ userId }).sort({ _id: 1 });
      return res.json(subs.map((s) => s.toJSON()));
    }

    if (req.method === "POST") {
      const parsed = createSubSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: parsed.error.flatten().fieldErrors });
      const sub = await Subscription.create({ userId, ...parsed.data });
      return res.status(201).json(sub.toJSON());
    }

    // DELETE /api/subscriptions (no id) — delete all for user
    if (req.method === "DELETE") {
      if (req.body?.confirm !== "delete-all") return res.status(400).json({ message: "Must include {confirm: 'delete-all'} in body" });
      const result = await Subscription.deleteMany({ userId });
      await ParsedEmail.updateMany({ userId }, { imported: 0 });
      return res.json({ success: true, deleted: result.deletedCount });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ message: "Method not allowed" });
  } catch (err: any) {
    console.error(err); return res.status(500).json({ error: "Internal server error" });
  }
}
