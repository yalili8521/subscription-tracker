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
    imported: { type: Number, default: 0 },
  },
  toJsonOpts
);

const ParsedEmail = mongoose.models.ParsedEmail || mongoose.model("ParsedEmail", parsedEmailSchema);

// --- Email parsing logic ---

const KNOWN_SERVICES: Record<string, string> = {
  "netflix.com": "Netflix", "spotify.com": "Spotify", "apple.com": "Apple",
  "itunes.com": "Apple", "google.com": "Google", "youtube.com": "YouTube",
  "amazon.com": "Amazon", "hulu.com": "Hulu", "disneyplus.com": "Disney+",
  "disney.com": "Disney+", "hbomax.com": "HBO Max", "max.com": "Max",
  "adobe.com": "Adobe", "microsoft.com": "Microsoft", "dropbox.com": "Dropbox",
  "github.com": "GitHub", "notion.so": "Notion", "makenotion.com": "Notion",
  "figma.com": "Figma", "slack.com": "Slack", "zoom.us": "Zoom",
  "openai.com": "OpenAI", "anthropic.com": "Anthropic", "canva.com": "Canva",
  "grammarly.com": "Grammarly", "nordvpn.com": "NordVPN", "expressvpn.com": "ExpressVPN",
  "1password.com": "1Password", "lastpass.com": "LastPass", "twitch.tv": "Twitch",
  "crunchyroll.com": "Crunchyroll", "paramount.com": "Paramount+", "peacocktv.com": "Peacock",
  "audible.com": "Audible", "linkedin.com": "LinkedIn", "medium.com": "Medium",
  "nytimes.com": "NY Times", "washingtonpost.com": "Washington Post", "icloud.com": "iCloud+",
};

function detectService(sender: string, subject: string): string | null {
  const senderLower = sender.toLowerCase();
  for (const [domain, name] of Object.entries(KNOWN_SERVICES)) {
    if (senderLower.includes(domain)) return name;
  }
  const subjectPatterns = [
    /your (\w[\w\s]*?) (?:subscription|membership|plan|receipt)/i,
    /(?:receipt|invoice|payment) (?:for|from) (\w[\w\s]*?)(?:\s|$|\.)/i,
    /(\w[\w\s]*?) (?:billing|charge|payment)/i,
  ];
  for (const pattern of subjectPatterns) {
    const match = subject.match(pattern);
    if (match) return match[1].trim();
  }
  const nameMatch = sender.match(/^"?([^"<]+)"?\s*</);
  if (nameMatch) return nameMatch[1].trim();
  const domainMatch = sender.match(/@([\w.-]+)\./);
  if (domainMatch) {
    const domain = domainMatch[1];
    if (!["gmail", "yahoo", "outlook", "hotmail", "mail", "email", "noreply", "no-reply"].includes(domain)) {
      return domain.charAt(0).toUpperCase() + domain.slice(1);
    }
  }
  return null;
}

function detectAmount(subject: string): number | null {
  const patterns = [/\$(\d+(?:\.\d{2})?)/, /USD\s*(\d+(?:\.\d{2})?)/i, /(\d+(?:\.\d{2})?)\s*USD/i, /charged\s*\$?(\d+(?:\.\d{2})?)/i, /amount[:\s]*\$?(\d+(?:\.\d{2})?)/i];
  for (const p of patterns) { const m = subject.match(p); if (m) return parseFloat(m[1]); }
  return null;
}

function detectCycle(subject: string): string | null {
  const l = subject.toLowerCase();
  if (/monthly|per month|\/mo\b/.test(l)) return "monthly";
  if (/yearly|annual|per year|\/yr\b/.test(l)) return "yearly";
  if (/weekly|per week/.test(l)) return "weekly";
  if (/quarterly/.test(l)) return "quarterly";
  return "monthly";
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
      const accessToken = await getValidAccessToken(userId);
      const query = encodeURIComponent('subject:(receipt OR invoice OR payment OR billing OR subscription OR "payment confirmation" OR renewal OR charged) newer_than:90d');
      const listRes = await fetch(`https://www.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=30`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!listRes.ok) { console.error("Gmail list failed:", await listRes.text()); throw new Error("Failed to fetch emails from Gmail"); }
      const listData = await listRes.json();
      const messageIds: string[] = (listData.messages || []).map((m: any) => m.id);
      if (messageIds.length === 0) return res.json({ scanned: 0, newDetected: 0 });

      const batchSize = 10;
      const messages: any[] = [];
      for (let i = 0; i < messageIds.length; i += batchSize) {
        const batch = messageIds.slice(i, i + batchSize);
        const results = await Promise.all(batch.map((id) =>
          fetch(`https://www.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`, { headers: { Authorization: `Bearer ${accessToken}` } }).then((r) => (r.ok ? r.json() : null))
        ));
        messages.push(...results.filter(Boolean));
      }

      let newDetected = 0;
      for (const msg of messages) {
        const headers = msg.payload?.headers || [];
        const subject = headers.find((h: any) => h.name === "Subject")?.value || "";
        const sender = headers.find((h: any) => h.name === "From")?.value || "";
        const dateStr = headers.find((h: any) => h.name === "Date")?.value || "";
        let date: string;
        try { date = new Date(dateStr).toISOString().split("T")[0]; } catch { date = new Date().toISOString().split("T")[0]; }
        const existing = await ParsedEmail.findOne({ subject, date, userId });
        if (existing) continue;
        await ParsedEmail.create({ userId, gmailMessageId: msg.id || null, subject, sender, date, detectedService: detectService(sender, subject), detectedAmount: detectAmount(subject), detectedCycle: detectCycle(subject), imported: 0 });
        newDetected++;
      }
      return res.json({ scanned: messages.length, newDetected });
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
