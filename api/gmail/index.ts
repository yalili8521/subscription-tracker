import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";
import crypto from "crypto";

const TOKEN_SECRET = process.env.SESSION_SECRET || process.env.APP_PASSWORD || "fallback-secret";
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
  if (signature !== expected) return null;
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
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}

// --- Models ---

const googleTokenSchema = new Schema({
  userId: { type: String, required: true, unique: true },
  accessToken: { type: String, required: true },
  refreshToken: { type: String, required: true },
  expiresAt: { type: Number, required: true },
  email: { type: String, required: true },
}, { timestamps: true });

const GoogleToken = mongoose.models.GoogleToken || mongoose.model("GoogleToken", googleTokenSchema);

const toJsonOpts = {
  timestamps: false as const,
  toJSON: {
    virtuals: true,
    transform: (_doc: any, ret: Record<string, any>) => {
      ret.id = ret._id.toString();
      delete ret._id;
      delete ret.__v;
      return ret;
    },
  },
};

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
    detectedCurrency: { type: String, default: null },
    imported: { type: Number, default: 0 },
  },
  toJsonOpts
);

const ParsedEmail = mongoose.models.ParsedEmail || mongoose.model("ParsedEmail", parsedEmailSchema);

// --- AI-powered email analysis ---

interface EmailAnalysis {
  isSubscription: boolean;
  serviceName: string | null;
  amount: number | null;
  currency: string | null;
  billingCycle: string | null;
}

const DEFAULT_ANALYSIS: EmailAnalysis = { isSubscription: false, serviceName: null, amount: null, currency: null, billingCycle: null };

async function analyzeEmailWithClaude(subject: string, sender: string, bodyText: string, senderFrequency: number = 1): Promise<EmailAnalysis> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return DEFAULT_ANALYSIS;

  const truncatedBody = bodyText.substring(0, 6000);
  const frequencyHint = senderFrequency > 1
    ? `\n\nNote: This sender has sent ${senderFrequency} billing-related emails in the last 90 days, which strongly suggests a recurring subscription.`
    : "";

  const prompt = `You are analyzing an email to determine if it represents a charge or receipt for a subscription or recurring service. Read carefully.

<email>
From: ${sender}
Subject: ${subject}

${truncatedBody}
</email>${frequencyHint}

Respond with ONLY a JSON object, nothing else:

{"isSubscription": boolean, "serviceName": string|null, "amount": number|null, "currency": string|null, "billingCycle": string|null}

Guidelines:
1. isSubscription = true if this email is a payment receipt, invoice, charge confirmation, billing statement, or renewal notice for a recurring/subscription service. This includes: streaming (Netflix, Spotify, YouTube Premium), cloud storage (iCloud, Google One, Dropbox), software subscriptions (Adobe, Microsoft 365, ChatGPT Plus), memberships, API usage charges (Anthropic, OpenAI), domain renewals, hosting, SaaS tools, etc. When in doubt and the email contains a charge amount, lean towards true.
2. isSubscription = false for: marketing/promotional emails, sale offers, free trial notifications with no charge, shipping confirmations, one-time purchases, account notifications, password resets, newsletters.
3. serviceName: The consumer-facing product name. Examples: "Netflix", "ChatGPT Plus", "iCloud+ 50GB", "Spotify Premium", "Claude API", "Anthropic API". For API/cloud usage charges, use the platform name + "API" (e.g. "Anthropic API", "OpenAI API"). NOT the legal entity name.
4. amount: The exact amount charged. Look for "Total", "Amount charged", "Payment of", "Amount due", etc. Use the final total, not subtotals or tax-only amounts. Return as a number (e.g. 19.99).
5. currency: ISO 4217 code (e.g. "USD", "EUR", "GBP", "CAD"). Look for currency symbols ($, €, £) or explicit mentions.
6. billingCycle: "monthly", "yearly", "weekly", or "quarterly" — ONLY if the email explicitly states the billing frequency. null if not mentioned.`;

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 200,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      return { ...DEFAULT_ANALYSIS, _error: `API ${response.status}: ${errText.substring(0, 200)}` } as any;
    }

    const data = await response.json();
    const text = data.content?.[0]?.text || "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { ...DEFAULT_ANALYSIS, _error: `No JSON in response: ${text.substring(0, 200)}` } as any;
    const parsed = JSON.parse(jsonMatch[0]);
    return {
      isSubscription: !!parsed.isSubscription,
      serviceName: parsed.serviceName || null,
      amount: typeof parsed.amount === "number" ? parsed.amount : null,
      currency: parsed.currency || null,
      billingCycle: parsed.billingCycle || null,
    };
  } catch (err: any) {
    return { ...DEFAULT_ANALYSIS, _error: `Exception: ${err.message}` } as any;
  }
}

function extractBodyText(payload: any): string {
  if (!payload) return "";
  // Plain text part
  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return Buffer.from(payload.body.data, "base64url").toString("utf-8");
  }
  // Multipart — recurse into parts
  if (payload.parts) {
    for (const part of payload.parts) {
      const text = extractBodyText(part);
      if (text) return text;
    }
  }
  // HTML fallback — strip tags
  if (payload.mimeType === "text/html" && payload.body?.data) {
    const html = Buffer.from(payload.body.data, "base64url").toString("utf-8");
    return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").substring(0, 3000);
  }
  return "";
}

async function getValidAccessToken(userId: string): Promise<string> {
  const token = await GoogleToken.findOne({ userId });
  if (!token) throw new Error("Gmail not connected");
  if (token.expiresAt > Date.now() + 60000) return token.accessToken;
  const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      refresh_token: token.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!refreshRes.ok) throw new Error("Failed to refresh Gmail token. Please reconnect.");
  const data = await refreshRes.json();
  token.accessToken = data.access_token;
  token.expiresAt = Date.now() + data.expires_in * 1000;
  await token.save();
  return data.access_token;
}

// --- Handler ---

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const action = req.query.action as string | undefined;

  // GET /api/gmail?action=auth — no DB needed
  if (action === "auth" && req.method === "GET") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI;
    if (!clientId || !redirectUri) return res.status(500).json({ error: "Google OAuth not configured" });
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly", access_type: "offline", prompt: "consent",
    });
    return res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  }

  // GET /api/gmail?action=callback — OAuth redirect from Google
  if (action === "callback") {
    const user = verifyAuth(req);
    if (!user) return res.redirect("/#/?gmail_error=unauthorized");
    const { code, error } = req.query;
    if (error || !code) return res.redirect("/?gmail_error=auth_denied");
    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: code as string, client_id: process.env.GOOGLE_CLIENT_ID || "",
          client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
          redirect_uri: process.env.GOOGLE_REDIRECT_URI || "", grant_type: "authorization_code",
        }),
      });
      if (!tokenRes.ok) { console.error("Token exchange failed:", await tokenRes.text()); return res.redirect("/?gmail_error=token_exchange"); }
      const tokens = await tokenRes.json();
      const profileRes = await fetch("https://www.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      let email = "unknown";
      if (profileRes.ok) { const profile = await profileRes.json(); email = profile.emailAddress; }
      await connectDB();
      await GoogleToken.findOneAndUpdate(
        { userId: user.googleId },
        { userId: user.googleId, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000, email },
        { upsert: true, new: true }
      );
      return res.redirect("/?gmail_connected=true");
    } catch (err: any) { console.error("OAuth callback error:", err); return res.redirect("/?gmail_error=server_error"); }
  }

  // GET /api/gmail?action=status
  if (action === "status" && req.method === "GET") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    try {
      await connectDB();
      const token = await GoogleToken.findOne({ userId: user.googleId });
      if (token) return res.json({ connected: true, email: token.email });
      return res.json({ connected: false });
    } catch (err: any) { return res.status(500).json({ error: err.message }); }
  }

  // POST /api/gmail?action=scan
  if (action === "scan" && req.method === "POST") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    const userId = user.googleId;
    try {
      await connectDB();
      // Clear old non-imported results so AI can re-analyze fresh
      await ParsedEmail.deleteMany({ userId, imported: 0 });
      const accessToken = await getValidAccessToken(userId);
      const query = encodeURIComponent('subject:(receipt OR invoice OR payment OR billing OR subscription OR "payment confirmation" OR renewal OR charged) newer_than:90d');
      const listRes = await fetch(`https://www.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=30`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!listRes.ok) { console.error("Gmail list failed:", await listRes.text()); throw new Error("Failed to fetch emails from Gmail"); }
      const listData = await listRes.json();
      const messageIds: string[] = (listData.messages || []).map((m: any) => m.id);
      if (messageIds.length === 0) return res.json({ scanned: 0, newDetected: 0 });

      const batchSize = 5;
      const messages: any[] = [];
      for (let i = 0; i < messageIds.length; i += batchSize) {
        const batch = messageIds.slice(i, i + batchSize);
        const results = await Promise.all(batch.map((id) =>
          fetch(`https://www.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: { Authorization: `Bearer ${accessToken}` } }).then((r) => (r.ok ? r.json() : null))
        ));
        messages.push(...results.filter(Boolean));
      }

      // Pre-process: count how many emails come from each sender domain
      const senderCounts: Record<string, number> = {};
      for (const msg of messages) {
        const sender = (msg.payload?.headers || []).find((h: any) => h.name === "From")?.value || "";
        const domainMatch = sender.match(/@([\w.-]+)/);
        const domain = domainMatch ? domainMatch[1].toLowerCase() : "unknown";
        senderCounts[domain] = (senderCounts[domain] || 0) + 1;
      }

      let newDetected = 0;
      let apiErrors = 0;
      let skippedExisting = 0;
      const debugSamples: string[] = [];

      for (const msg of messages) {
        const headers = msg.payload?.headers || [];
        const subject = headers.find((h: any) => h.name === "Subject")?.value || "";
        const sender = headers.find((h: any) => h.name === "From")?.value || "";
        const dateStr = headers.find((h: any) => h.name === "Date")?.value || "";
        let date: string;
        try { date = new Date(dateStr).toISOString().split("T")[0]; } catch { date = new Date().toISOString().split("T")[0]; }
        const existing = await ParsedEmail.findOne({ subject, date, userId });
        if (existing) { skippedExisting++; continue; }

        // Get sender frequency info
        const domainMatch = sender.match(/@([\w.-]+)/);
        const domain = domainMatch ? domainMatch[1].toLowerCase() : "unknown";
        const senderFrequency = senderCounts[domain] || 1;

        const bodyText = extractBodyText(msg.payload);
        const analysis = await analyzeEmailWithClaude(subject, sender, bodyText, senderFrequency);

        // Collect debug info for first few emails
        if (debugSamples.length < 3) {
          const err = (analysis as any)._error;
          debugSamples.push(`"${subject.substring(0, 60)}" → isSubscription=${analysis.isSubscription}, service=${analysis.serviceName}, amount=${analysis.amount}${err ? `, ERROR: ${err}` : ""}`);
        }

        if (!analysis.isSubscription) {
          if (!process.env.ANTHROPIC_API_KEY) apiErrors++;
          continue;
        }

        await ParsedEmail.create({
          userId, gmailMessageId: msg.id || null, subject, sender, date,
          detectedService: analysis.serviceName,
          detectedAmount: analysis.amount,
          detectedCycle: analysis.billingCycle,
          detectedCurrency: analysis.currency,
          imported: 0,
        });
        newDetected++;
      }
      return res.json({
        scanned: messages.length, newDetected, skippedExisting,
        hasApiKey: !!process.env.ANTHROPIC_API_KEY,
        debug: debugSamples,
      });
    } catch (err: any) { return res.status(500).json({ error: err.message }); }
  }

  // POST /api/gmail?action=disconnect
  if (action === "disconnect" && req.method === "POST") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    try {
      await connectDB();
      const token = await GoogleToken.findOne({ userId: user.googleId });
      if (token) {
        try { await fetch(`https://oauth2.googleapis.com/revoke?token=${token.accessToken}`, { method: "POST" }); } catch {}
        await GoogleToken.deleteMany({ userId: user.googleId });
      }
      return res.json({ success: true });
    } catch (err: any) { return res.status(500).json({ error: err.message }); }
  }

  return res.status(400).json({ message: "Invalid action. Use ?action=auth|callback|status|scan|disconnect" });
}
