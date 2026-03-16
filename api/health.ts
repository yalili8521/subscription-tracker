import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose from "mongoose";

const MONGODB_URI = process.env.MONGODB_URI || "";
let cached = (global as any).mongoose;
if (!cached) cached = (global as any).mongoose = { conn: null, promise: null };
async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    await connectDB();
    return res.json({ status: "ok" });
  } catch (err: any) {
    return res.status(500).json({ status: "error", error: err.message });
  }
}
