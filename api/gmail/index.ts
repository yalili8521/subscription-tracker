import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";
import crypto from "crypto";

const TOKEN_SECRET = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!TOKEN_SECRET) throw new Error("SESSION_SECRET environment variable is required");

// AES-256-GCM encryption for Gmail tokens at rest
const ENCRYPT_KEY = crypto.createHash("sha256").update(TOKEN_SECRET).digest();
function encrypt(text: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ENCRYPT_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString("hex") + ":" + tag.toString("hex") + ":" + encrypted.toString("hex");
}
function decrypt(data: string): string {
  const [ivHex, tagHex, encHex] = data.split(":");
  if (!ivHex || !tagHex || !encHex) return data; // unencrypted legacy token
  const decipher = crypto.createDecipheriv("aes-256-gcm", ENCRYPT_KEY, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return decipher.update(Buffer.from(encHex, "hex"), undefined, "utf8") + decipher.final("utf8");
}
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
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then(async (m) => {
    await ensureIndexes();
    return m;
  });
  cached.conn = await cached.promise;
  return cached.conn;
}

// --- Models ---

const googleTokenSchema = new Schema({
  userId: { type: String, required: true, index: true },
  accessToken: { type: String, required: true },
  refreshToken: { type: String, required: true },
  expiresAt: { type: Number, required: true },
  email: { type: String, required: true },
}, { timestamps: true });
googleTokenSchema.index({ userId: 1, email: 1 }, { unique: true });

const GoogleToken = mongoose.models.GoogleToken || mongoose.model("GoogleToken", googleTokenSchema);

// Drop old unique index on userId if it exists (we now allow multiple accounts per user)
async function ensureIndexes() {
  try {
    const collection = GoogleToken.collection;
    const indexes = await collection.indexes();
    const oldIndex = indexes.find((idx: any) => idx.key?.userId && !idx.key?.email && idx.unique);
    if (oldIndex?.name) await collection.dropIndex(oldIndex.name);
  } catch {}
}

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
    gmailThreadId: { type: String, default: null },
    rfcMessageId: { type: String, default: null },
    gmailAccount: { type: String, default: null },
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

// --- Rate limiting ---
const scanLogSchema = new Schema({ userId: { type: String, required: true, unique: true }, lastScan: { type: Date, required: true } });
const ScanLog = mongoose.models.ScanLog || mongoose.model("ScanLog", scanLogSchema);
const SCAN_COOLDOWN_MS = 60 * 1000; // 1 minute between scans

// --- AI-powered email analysis ---

interface EmailAnalysis {
  isSubscription: boolean;
  serviceName: string | null;
  amount: number | null;
  currency: string | null;
  billingCycle: string | null;
}

const DEFAULT_ANALYSIS: EmailAnalysis = { isSubscription: false, serviceName: null, amount: null, currency: null, billingCycle: null };

function redactText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\b\d{10,19}\b/g, "[redacted-number]")
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, "[redacted-date]")
    .replace(/\b\d{3,4}\b/g, "[redacted-short-number]");
}

function buildBodySignals(bodyText: string): string[] {
  const lines = bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const signalRegex = /(receipt|invoice|billing|renewal|subscription|membership|charged|amount|total|payment|monthly|yearly|weekly|quarterly|plan|next bill|autopay|due)/i;
  const selected = lines
    .filter((line) => signalRegex.test(line) || /[$€£¥]|\b(?:USD|EUR|GBP|CAD|AUD|JPY|INR)\b/i.test(line))
    .slice(0, 12)
    .map((line) => redactText(line).substring(0, 180));

  return selected;
}

function buildPrompt(subject: string, sender: string, bodyText: string, senderFrequency: number): string {
  const senderDomainMatch = sender.match(/@([\w.-]+)/);
  const senderDomain = senderDomainMatch ? senderDomainMatch[1].toLowerCase() : "unknown";
  const bodySignals = buildBodySignals(bodyText);
  const safeSubject = redactText(subject).substring(0, 200);
  const frequencyHint = senderFrequency > 1
    ? `\n\nNote: This sender has sent ${senderFrequency} billing-related emails in the last 90 days, which strongly suggests a recurring subscription.`
    : "";

  return `You are analyzing an email to determine if it represents a charge or receipt for a subscription or recurring service. Read carefully.

<email>
Sender domain: ${senderDomain}
Subject: ${safeSubject}

Relevant redacted lines:
${bodySignals.length > 0 ? bodySignals.map((line) => `- ${line}`).join("\n") : "- [no relevant billing lines found]"}
</email>${frequencyHint}

Respond with ONLY a JSON object, nothing else:

{"isSubscription": boolean, "serviceName": string|null, "amount": number|null, "currency": string|null, "billingCycle": string|null}

Guidelines:
1. isSubscription = true if this email is a payment receipt, invoice, charge confirmation, billing statement, or renewal notice for a recurring/subscription service. This includes: streaming (Netflix, Spotify, YouTube Premium), cloud storage (iCloud, Google One, Dropbox), software subscriptions (Adobe, Microsoft 365, ChatGPT Plus), memberships, API usage charges (Anthropic, OpenAI), domain renewals, hosting, SaaS tools, insurance payments, car payments, utility bills, etc. When in doubt and the email contains a charge amount, lean towards true.
2. isSubscription = false for: marketing/promotional emails, sale offers, free trial notifications with no charge, shipping confirmations, one-time purchases, account notifications, password resets, newsletters.
3. serviceName: The consumer-facing product name. Examples: "Netflix", "ChatGPT Plus", "iCloud+ 50GB", "Spotify Premium", "Claude API", "Anthropic API", "Progressive Auto Insurance". NOT the legal entity name.
4. amount: The exact amount charged. Look for "Total", "Amount charged", "Payment of", "Amount due", etc. Use the final total, not subtotals or tax-only amounts. Return as a number (e.g. 19.99).
5. currency: ISO 4217 code (e.g. "USD", "EUR", "GBP", "CAD"). Look for currency symbols ($, €, £) or explicit mentions.
6. billingCycle: "monthly", "yearly", "weekly", or "quarterly" — ONLY if the email explicitly states the billing frequency. null if not mentioned.`;
}

function parseAnalysisResponse(text: string): EmailAnalysis {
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
}

async function analyzeWithOpenAI(prompt: string): Promise<EmailAnalysis> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { ...DEFAULT_ANALYSIS, _error: "no_openai_key" } as any;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4o",
      max_tokens: 200,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    return { ...DEFAULT_ANALYSIS, _error: `OpenAI ${response.status}: ${errText.substring(0, 200)}` } as any;
  }

  const data = await response.json();
  const text = data.choices?.[0]?.message?.content || "";
  return parseAnalysisResponse(text);
}

async function analyzeWithClaude(prompt: string): Promise<EmailAnalysis> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return { ...DEFAULT_ANALYSIS, _error: "no_anthropic_key" } as any;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 200,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    return { ...DEFAULT_ANALYSIS, _error: `Claude ${response.status}: ${errText.substring(0, 200)}` } as any;
  }

  const data = await response.json();
  const text = data.content?.[0]?.text || "";
  return parseAnalysisResponse(text);
}

async function analyzeEmailWithAI(subject: string, sender: string, bodyText: string, senderFrequency: number = 1): Promise<EmailAnalysis> {
  const prompt = buildPrompt(subject, sender, bodyText, senderFrequency);
  // Prefer OpenAI if key is set, fall back to Claude
  const provider = process.env.AI_PROVIDER || (process.env.OPENAI_API_KEY ? "openai" : "anthropic");
  if (provider === "openai") {
    const result = await analyzeWithOpenAI(prompt);
    if (!(result as any)._error) return result;
    // Fall back to Claude if OpenAI fails
    return analyzeWithClaude(prompt);
  }
  const result = await analyzeWithClaude(prompt);
  if (!(result as any)._error) return result;
  // Fall back to OpenAI if Claude fails
  return analyzeWithOpenAI(prompt);
}

function extractBodyText(payload: any): string {
  if (!payload) return "";
  const texts: string[] = [];

  function collect(part: any) {
    if (!part) return;
    if (part.mimeType === "text/plain" && part.body?.data) {
      texts.push(Buffer.from(part.body.data, "base64url").toString("utf-8"));
    } else if (part.mimeType === "text/html" && part.body?.data) {
      const html = Buffer.from(part.body.data, "base64url").toString("utf-8");
      texts.push(html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#\d+;/g, " ").replace(/\s+/g, " ").trim());
    }
    if (part.parts) {
      for (const sub of part.parts) collect(sub);
    }
  }

  collect(payload);
  // Prefer plain text, fall back to HTML
  const plain = texts.find((t) => t.length > 50) || texts.join(" ");
  return plain.substring(0, 8000);
}

async function getValidAccessToken(token: any): Promise<string> {
  if (token.expiresAt > Date.now() + 60000) return decrypt(token.accessToken);
  const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      refresh_token: decrypt(token.refreshToken),
      grant_type: "refresh_token",
    }),
  });
  if (!refreshRes.ok) throw new Error("Failed to refresh Gmail token. Please reconnect.");
  const data = await refreshRes.json();
  token.accessToken = encrypt(data.access_token);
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
    // Generate CSRF state token — HMAC of userId + timestamp
    const statePayload = `${user.googleId}:${Date.now()}`;
    const stateHmac = crypto.createHmac("sha256", TOKEN_SECRET).update(statePayload).digest("hex");
    const state = Buffer.from(`${statePayload}.${stateHmac}`).toString("base64url");
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly", access_type: "offline", prompt: "consent",
      state,
    });
    return res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  }

  // GET /api/gmail?action=callback — OAuth redirect from Google
  if (action === "callback") {
    const user = verifyAuth(req);
    if (!user) return res.redirect("/#/?gmail_error=unauthorized");
    const { code, error, state: stateParam } = req.query;
    if (error || !code) return res.redirect("/?gmail_error=auth_denied");
    // Validate CSRF state
    if (!stateParam || typeof stateParam !== "string") return res.redirect("/?gmail_error=invalid_state");
    try {
      const decoded = Buffer.from(stateParam, "base64url").toString();
      const dotIdx = decoded.lastIndexOf(".");
      const payload = decoded.substring(0, dotIdx);
      const hmac = decoded.substring(dotIdx + 1);
      const expectedHmac = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
      if (!crypto.timingSafeEqual(Buffer.from(hmac, "hex"), Buffer.from(expectedHmac, "hex"))) return res.redirect("/?gmail_error=invalid_state");
      const [stateUserId, tsStr] = payload.split(":");
      if (stateUserId !== user.googleId) return res.redirect("/?gmail_error=invalid_state");
      if (Date.now() - parseInt(tsStr) > 10 * 60 * 1000) return res.redirect("/?gmail_error=state_expired"); // 10 min expiry
    } catch { return res.redirect("/?gmail_error=invalid_state"); }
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
        { userId: user.googleId, email },
        { userId: user.googleId, accessToken: encrypt(tokens.access_token), refreshToken: encrypt(tokens.refresh_token), expiresAt: Date.now() + tokens.expires_in * 1000, email },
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
      const tokens = await GoogleToken.find({ userId: user.googleId });
      if (tokens.length > 0) {
        return res.json({ connected: true, accounts: tokens.map((t) => t.email) });
      }
      return res.json({ connected: false, accounts: [] });
    } catch (err: any) { console.error(err); return res.status(500).json({ error: "Internal server error" }); }
  }

  // POST /api/gmail?action=scan
  if (action === "scan" && req.method === "POST") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    const userId = user.googleId;
    try {
      await connectDB();

      // Rate limit: 1 scan per minute per user
      const lastScan = await ScanLog.findOne({ userId });
      if (lastScan && Date.now() - lastScan.lastScan.getTime() < SCAN_COOLDOWN_MS) {
        const waitSec = Math.ceil((SCAN_COOLDOWN_MS - (Date.now() - lastScan.lastScan.getTime())) / 1000);
        return res.status(429).json({ error: `Please wait ${waitSec} seconds before scanning again` });
      }
      await ScanLog.findOneAndUpdate({ userId }, { userId, lastScan: new Date() }, { upsert: true });

      const allTokens = await GoogleToken.find({ userId });
      if (allTokens.length === 0) return res.status(400).json({ error: "No Gmail accounts connected" });

      // Clear old non-imported results so AI can re-analyze fresh
      await ParsedEmail.deleteMany({ userId, imported: 0 });

      let totalScanned = 0;
      let newDetected = 0;
      let skippedExisting = 0;
      const debugSamples: string[] = [];

      for (const tokenDoc of allTokens) {
        let accessToken: string;
        try { accessToken = await getValidAccessToken(tokenDoc); } catch { continue; }

        const query = encodeURIComponent('subject:(receipt OR invoice OR payment OR billing OR subscription OR "payment confirmation" OR renewal OR charged) newer_than:90d');
        const listRes = await fetch(`https://www.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=15`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!listRes.ok) { console.error("Gmail list failed for", tokenDoc.email); continue; }
        const listData = await listRes.json();
        const messageIds: string[] = (listData.messages || []).map((m: any) => m.id);
        if (messageIds.length === 0) continue;

        const batchSize = 5;
        const messages: any[] = [];
        for (let i = 0; i < messageIds.length; i += batchSize) {
          const batch = messageIds.slice(i, i + batchSize);
          const results = await Promise.all(batch.map((id) =>
            fetch(`https://www.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: { Authorization: `Bearer ${accessToken}` } }).then((r) => (r.ok ? r.json() : null))
          ));
          messages.push(...results.filter(Boolean));
        }
        totalScanned += messages.length;

        // Pre-process: count how many emails come from each sender domain
        const senderCounts: Record<string, number> = {};
        for (const msg of messages) {
          const sender = (msg.payload?.headers || []).find((h: any) => h.name === "From")?.value || "";
          const domainMatch = sender.match(/@([\w.-]+)/);
          const domain = domainMatch ? domainMatch[1].toLowerCase() : "unknown";
          senderCounts[domain] = (senderCounts[domain] || 0) + 1;
        }

        // Pre-filter: skip already-existing emails before calling AI
        const newMessages: { msg: any; subject: string; sender: string; date: string; rfcMessageId: string | null; bodyText: string; senderFrequency: number }[] = [];
        for (const msg of messages) {
          const headers = msg.payload?.headers || [];
          const subject = headers.find((h: any) => h.name === "Subject")?.value || "";
          const sender = headers.find((h: any) => h.name === "From")?.value || "";
          const dateStr = headers.find((h: any) => h.name === "Date")?.value || "";
          const rfcMessageId = headers.find((h: any) => h.name === "Message-ID" || h.name === "Message-Id")?.value || null;
          let date: string;
          try { date = new Date(dateStr).toISOString().split("T")[0]; } catch { date = new Date().toISOString().split("T")[0]; }
          const existing = await ParsedEmail.findOne({ subject, date, userId });
          if (existing) { skippedExisting++; continue; }
          const domainMatch = sender.match(/@([\w.-]+)/);
          const domain = domainMatch ? domainMatch[1].toLowerCase() : "unknown";
          const senderFrequency = senderCounts[domain] || 1;
          const bodyText = extractBodyText(msg.payload);
          newMessages.push({ msg, subject, sender, date, rfcMessageId, bodyText, senderFrequency });
        }

        // Analyze in parallel batches of 5
        for (let i = 0; i < newMessages.length; i += 5) {
          const batch = newMessages.slice(i, i + 5);
          const results = await Promise.all(batch.map((m) => analyzeEmailWithAI(m.subject, m.sender, m.bodyText, m.senderFrequency)));
          for (let j = 0; j < batch.length; j++) {
            const m = batch[j];
            const analysis = results[j];
            if (debugSamples.length < 5) {
              const err = (analysis as any)._error;
              debugSamples.push(`"${m.subject.substring(0, 60)}" → sub=${analysis.isSubscription}, svc=${analysis.serviceName}, amt=${analysis.amount}, body=${m.bodyText.length}${err ? `, ERR: ${err}` : ""}`);
            }
            if (!analysis.isSubscription) continue;

            // Deduplicate: if a newer email for the same service already exists, skip this one
            if (analysis.serviceName) {
              const existing = await ParsedEmail.findOne({ userId, detectedService: analysis.serviceName, date: { $gt: m.date } });
              if (existing) continue;
              // Remove older email for the same service (keep only latest)
              await ParsedEmail.deleteMany({ userId, detectedService: analysis.serviceName, imported: 0, date: { $lt: m.date } });
            }

            await ParsedEmail.create({
              userId, gmailMessageId: m.msg.id || null, gmailThreadId: m.msg.threadId || null, rfcMessageId: m.rfcMessageId,
              gmailAccount: tokenDoc.email, subject: m.subject, sender: m.sender, date: m.date,
              detectedService: analysis.serviceName, detectedAmount: analysis.amount,
              detectedCycle: analysis.billingCycle, detectedCurrency: analysis.currency, imported: 0,
            });
            newDetected++;
          }
        }
      }
      return res.json({
        scanned: totalScanned, newDetected, skippedExisting,
      });
    } catch (err: any) { console.error(err); return res.status(500).json({ error: "Internal server error" }); }
  }

  // POST /api/gmail?action=disconnect&email=xxx
  if (action === "disconnect" && req.method === "POST") {
    const user = verifyAuth(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    const emailToDisconnect = req.query.email as string | undefined;
    try {
      await connectDB();
      const query: any = { userId: user.googleId };
      if (emailToDisconnect) query.email = emailToDisconnect;
      const tokens = await GoogleToken.find(query);
      for (const token of tokens) {
        try { await fetch(`https://oauth2.googleapis.com/revoke?token=${decrypt(token.accessToken)}`, { method: "POST" }); } catch {}
      }
      await GoogleToken.deleteMany(query);
      return res.json({ success: true });
    } catch (err: any) { console.error(err); return res.status(500).json({ error: "Internal server error" }); }
  }

  return res.status(400).json({ message: "Invalid action. Use ?action=auth|callback|status|scan|disconnect" });
}
