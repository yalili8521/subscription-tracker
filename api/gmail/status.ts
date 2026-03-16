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

const googleTokenSchema = new Schema({
  accessToken: { type: String, required: true },
  refreshToken: { type: String, required: true },
  expiresAt: { type: Number, required: true },
  email: { type: String, required: true },
}, { timestamps: true });

const GoogleToken = mongoose.models.GoogleToken || mongoose.model("GoogleToken", googleTokenSchema);

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  if (!verifyAuth(_req)) return res.status(401).json({ message: "Unauthorized" });
  try {
    await connectDB();
    const token = await GoogleToken.findOne();
    if (token) {
      return res.json({ connected: true, email: token.email });
    }
    return res.json({ connected: false });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
