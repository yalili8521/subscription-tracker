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

const parsedEmailSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    gmailMessageId: { type: String, default: null },
    subject: { type: String, required: true },
    sender: { type: String, required: true },
    date: { type: String, required: true },
    detectedService: { type: String, default: null },
    detectedAmount: { type: Number, default: null },
    detectedCycle: { type: String, default: null },
    imported: { type: Number, default: 0 },
  },
  { timestamps: false, toJSON: { virtuals: true, transform: (_doc: any, ret: Record<string, any>) => { ret.id = ret._id.toString(); delete ret._id; delete ret.__v; return ret; } } }
);
const ParsedEmail = mongoose.models.ParsedEmail || mongoose.model("ParsedEmail", parsedEmailSchema);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });

  try {
    await connectDB();
    if (req.method === "GET") {
      const emails = await ParsedEmail.find({ userId: user.googleId }).sort({ _id: 1 });
      return res.json(emails.map((e) => e.toJSON()));
    }
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "Method not allowed" });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
