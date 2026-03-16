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
  userId: { type: String, required: true, unique: true },
  accessToken: { type: String, required: true },
  refreshToken: { type: String, required: true },
  expiresAt: { type: Number, required: true },
  email: { type: String, required: true },
}, { timestamps: true });

const GoogleToken = mongoose.models.GoogleToken || mongoose.model("GoogleToken", googleTokenSchema);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.redirect("/#/?gmail_error=unauthorized");

  const { code, error } = req.query;

  if (error || !code) {
    return res.redirect("/?gmail_error=auth_denied");
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: code as string,
        client_id: process.env.GOOGLE_CLIENT_ID || "",
        client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
        redirect_uri: process.env.GOOGLE_REDIRECT_URI || "",
        grant_type: "authorization_code",
      }),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      console.error("Token exchange failed:", err);
      return res.redirect("/?gmail_error=token_exchange");
    }

    const tokens = await tokenRes.json();

    const profileRes = await fetch("https://www.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });

    let email = "unknown";
    if (profileRes.ok) {
      const profile = await profileRes.json();
      email = profile.emailAddress;
    }

    await connectDB();
    await GoogleToken.findOneAndUpdate(
      { userId: user.googleId },
      {
        userId: user.googleId,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: Date.now() + tokens.expires_in * 1000,
        email,
      },
      { upsert: true, new: true }
    );

    return res.redirect("/?gmail_connected=true");
  } catch (err: any) {
    console.error("OAuth callback error:", err);
    return res.redirect("/?gmail_error=server_error");
  }
}
