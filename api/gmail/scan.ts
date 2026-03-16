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

// --- Models ---

const googleTokenSchema = new Schema({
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
  "netflix.com": "Netflix",
  "spotify.com": "Spotify",
  "apple.com": "Apple",
  "itunes.com": "Apple",
  "google.com": "Google",
  "youtube.com": "YouTube",
  "amazon.com": "Amazon",
  "hulu.com": "Hulu",
  "disneyplus.com": "Disney+",
  "disney.com": "Disney+",
  "hbomax.com": "HBO Max",
  "max.com": "Max",
  "adobe.com": "Adobe",
  "microsoft.com": "Microsoft",
  "dropbox.com": "Dropbox",
  "github.com": "GitHub",
  "notion.so": "Notion",
  "makenotion.com": "Notion",
  "figma.com": "Figma",
  "slack.com": "Slack",
  "zoom.us": "Zoom",
  "openai.com": "OpenAI",
  "anthropic.com": "Anthropic",
  "canva.com": "Canva",
  "grammarly.com": "Grammarly",
  "nordvpn.com": "NordVPN",
  "expressvpn.com": "ExpressVPN",
  "1password.com": "1Password",
  "lastpass.com": "LastPass",
  "twitch.tv": "Twitch",
  "crunchyroll.com": "Crunchyroll",
  "paramount.com": "Paramount+",
  "peacocktv.com": "Peacock",
  "audible.com": "Audible",
  "linkedin.com": "LinkedIn",
  "medium.com": "Medium",
  "nytimes.com": "NY Times",
  "washingtonpost.com": "Washington Post",
  "icloud.com": "iCloud+",
};

function detectService(sender: string, subject: string): string | null {
  const senderLower = sender.toLowerCase();
  for (const [domain, name] of Object.entries(KNOWN_SERVICES)) {
    if (senderLower.includes(domain)) return name;
  }

  // Try to extract from subject
  const subjectPatterns = [
    /your (\w[\w\s]*?) (?:subscription|membership|plan|receipt)/i,
    /(?:receipt|invoice|payment) (?:for|from) (\w[\w\s]*?)(?:\s|$|\.)/i,
    /(\w[\w\s]*?) (?:billing|charge|payment)/i,
  ];
  for (const pattern of subjectPatterns) {
    const match = subject.match(pattern);
    if (match) return match[1].trim();
  }

  // Extract sender name from email display name or domain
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
  const patterns = [
    /\$(\d+(?:\.\d{2})?)/,
    /USD\s*(\d+(?:\.\d{2})?)/i,
    /(\d+(?:\.\d{2})?)\s*USD/i,
    /charged\s*\$?(\d+(?:\.\d{2})?)/i,
    /amount[:\s]*\$?(\d+(?:\.\d{2})?)/i,
  ];
  for (const pattern of patterns) {
    const match = subject.match(pattern);
    if (match) return parseFloat(match[1]);
  }
  return null;
}

function detectCycle(subject: string): string | null {
  const lower = subject.toLowerCase();
  if (/monthly|per month|\/mo\b/.test(lower)) return "monthly";
  if (/yearly|annual|per year|\/yr\b/.test(lower)) return "yearly";
  if (/weekly|per week/.test(lower)) return "weekly";
  if (/quarterly/.test(lower)) return "quarterly";
  return "monthly"; // default assumption for subscriptions
}

// --- Token refresh helper ---

async function getValidAccessToken(): Promise<string> {
  const token = await GoogleToken.findOne();
  if (!token) throw new Error("Gmail not connected");

  if (token.expiresAt > Date.now() + 60000) {
    return token.accessToken;
  }

  // Refresh the access token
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

  if (!refreshRes.ok) {
    throw new Error("Failed to refresh Gmail token. Please reconnect.");
  }

  const data = await refreshRes.json();
  token.accessToken = data.access_token;
  token.expiresAt = Date.now() + data.expires_in * 1000;
  await token.save();

  return data.access_token;
}

// --- Handler ---

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!verifyAuth(req)) return res.status(401).json({ message: "Unauthorized" });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    await connectDB();
    const accessToken = await getValidAccessToken();

    // Search Gmail for subscription-related emails
    const query = encodeURIComponent(
      'subject:(receipt OR invoice OR payment OR billing OR subscription OR "payment confirmation" OR renewal OR charged) newer_than:90d'
    );
    const listRes = await fetch(
      `https://www.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=30`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    if (!listRes.ok) {
      const err = await listRes.text();
      console.error("Gmail list failed:", err);
      throw new Error("Failed to fetch emails from Gmail");
    }

    const listData = await listRes.json();
    const messageIds: string[] = (listData.messages || []).map((m: any) => m.id);

    if (messageIds.length === 0) {
      return res.json({ scanned: 0, newDetected: 0 });
    }

    // Fetch message metadata in parallel batches
    const batchSize = 10;
    const messages: any[] = [];
    for (let i = 0; i < messageIds.length; i += batchSize) {
      const batch = messageIds.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map((id) =>
          fetch(
            `https://www.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
            { headers: { Authorization: `Bearer ${accessToken}` } }
          ).then((r) => (r.ok ? r.json() : null))
        )
      );
      messages.push(...results.filter(Boolean));
    }

    // Parse and deduplicate
    let newDetected = 0;
    for (const msg of messages) {
      const headers = msg.payload?.headers || [];
      const subject = headers.find((h: any) => h.name === "Subject")?.value || "";
      const sender = headers.find((h: any) => h.name === "From")?.value || "";
      const dateStr = headers.find((h: any) => h.name === "Date")?.value || "";

      // Parse date to YYYY-MM-DD
      let date: string;
      try {
        date = new Date(dateStr).toISOString().split("T")[0];
      } catch {
        date = new Date().toISOString().split("T")[0];
      }

      // Check for duplicate
      const existing = await ParsedEmail.findOne({ subject, date });
      if (existing) continue;

      const detectedService = detectService(sender, subject);
      const detectedAmount = detectAmount(subject);
      const detectedCycle = detectCycle(subject);

      await ParsedEmail.create({
        gmailMessageId: msg.id || null,
        subject,
        sender,
        date,
        detectedService,
        detectedAmount,
        detectedCycle,
        imported: 0,
      });
      newDetected++;
    }

    return res.json({ scanned: messages.length, newDetected });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
}
