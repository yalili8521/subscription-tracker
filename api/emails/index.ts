import type { VercelRequest, VercelResponse } from "@vercel/node";
import mongoose, { Schema } from "mongoose";
import crypto from "crypto";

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
  if (!cached.promise) cached.promise = mongoose.connect(MONGODB_URI, { dbName: "subtracker" }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}

const toJsonOpts = { timestamps: false as const, toJSON: { virtuals: true, transform: (_doc: any, ret: Record<string, any>) => { ret.id = ret._id.toString(); delete ret._id; delete ret.__v; return ret; } } };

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

const Subscription = mongoose.models.Subscription || mongoose.model("Subscription", new Schema(
  { userId: { type: String, required: true, index: true }, name: { type: String, required: true }, amount: { type: Number, required: true }, currency: { type: String, default: "USD" }, billingCycle: { type: String, required: true }, category: { type: String, required: true }, nextPaymentDate: { type: String, required: true }, color: { type: String, default: "#01696F" }, icon: { type: String, default: "credit-card" }, status: { type: String, default: "active" }, notes: { type: String, default: null }, source: { type: String, default: "manual" }, sourceEmailId: { type: String, default: null }, sourceEmailUrl: { type: String, default: null }, sourceEmailSubject: { type: String, default: null }, sourceEmailSender: { type: String, default: null }, sourceEmailDate: { type: String, default: null } },
  toJsonOpts
));

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = verifyAuth(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const userId = user.googleId;
  const action = req.query.action as string | undefined;

  try {
    await connectDB();

    // GET /api/emails — list all parsed emails
    if (!action && req.method === "GET") {
      // Auto-fix: reset imported flag on emails whose subscription was deleted
      const importedEmails = await ParsedEmail.find({ userId, imported: 1 });
      for (const email of importedEmails) {
        const linkedSub = await Subscription.findOne({ userId, sourceEmailId: email._id.toString() });
        if (!linkedSub) {
          // Also check old-style imports (before sourceEmailId existed)
          const nameMatch = await Subscription.findOne({ userId, source: "email", name: email.detectedService });
          if (!nameMatch) {
            await ParsedEmail.findOneAndUpdate({ _id: email._id }, { imported: 0 });
          }
        }
      }
      const emails = await ParsedEmail.find({ userId }).sort({ _id: 1 });
      return res.json(emails.map((e) => e.toJSON()));
    }

    // POST /api/emails?action=import&id=xxx — import email as subscription
    if (action === "import" && req.method === "POST") {
      const { id } = req.query;
      if (typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ message: "Invalid id" });

      const email = await ParsedEmail.findOne({ _id: id, userId });
      if (!email) return res.status(404).json({ message: "Email not found" });

      const nextDate = new Date(new Date(email.date).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

      // Build Gmail search URL — works on both mobile and desktop
      const gmailUrl = email.subject ? `https://mail.google.com/mail/#search/${encodeURIComponent(email.subject)}` : null;

      const sub = await Subscription.create({
        userId,
        name: email.detectedService || "Unknown Service",
        amount: email.detectedAmount || 0,
        currency: email.detectedCurrency || "USD",
        billingCycle: email.detectedCycle || "monthly",
        category: "software",
        nextPaymentDate: nextDate,
        color: "#01696F",
        icon: "mail",
        status: "active",
        notes: `Imported from email: ${email.subject}`,
        source: "email",
        sourceEmailId: id,
        sourceEmailUrl: gmailUrl,
        sourceEmailSubject: email.subject,
        sourceEmailSender: email.sender,
        sourceEmailDate: email.date,
      });

      await ParsedEmail.findOneAndUpdate({ _id: id, userId }, { imported: 1 });
      return res.status(201).json(sub.toJSON());
    }

    // POST /api/emails?action=reset&id=xxx — reset imported flag
    if (action === "reset" && req.method === "POST") {
      const { id } = req.query;
      if (typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ message: "Invalid id" });
      await ParsedEmail.findOneAndUpdate({ _id: id, userId }, { imported: 0 });
      return res.json({ success: true });
    }

    // POST /api/emails?action=clearall — delete all parsed emails for user
    if (action === "clearall" && req.method === "POST") {
      const result = await ParsedEmail.deleteMany({ userId });
      return res.json({ success: true, deleted: result.deletedCount });
    }

    return res.status(400).json({ message: "Invalid request" });
  } catch (err: any) {
    console.error(err); return res.status(500).json({ error: "Internal server error" });
  }
}
