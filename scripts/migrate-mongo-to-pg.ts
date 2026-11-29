// One-off copy of the MongoDB data into PostgreSQL. Idempotent: rows are upserted on legacy_mongo_id,
// so it can be rerun until the cutover. Un-imported parsed emails are not copied; the next Gmail scan
// recreates them as proposals with evidence attached.
//
// Usage: MONGODB_URI=... DATABASE_URL=... npx tsx scripts/migrate-mongo-to-pg.ts [--dry-run]
// Prefers DATABASE_URL_UNPOOLED (Neon direct connection) over DATABASE_URL (pooled) when both are set.
import "dotenv/config";
import mongoose from "mongoose";
import pg from "pg";
import { sslFor } from "./migrate";

export interface MongoSubscription {
  _id: { toString(): string };
  userId: string;
  name: string;
  amount: number;
  currency?: string | null;
  billingCycle: string;
  category?: string | null;
  nextPaymentDate: string;
  color?: string | null;
  icon?: string | null;
  status?: string | null;
  notes?: string | null;
  source?: string | null;
  sourceEmailUrl?: string | null;
  sourceEmailSubject?: string | null;
  sourceEmailSender?: string | null;
  sourceEmailDate?: string | null;
}

export interface MongoGoogleToken {
  _id: { toString(): string };
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface SubscriptionRow {
  legacy_mongo_id: string;
  user_id: string;
  name: string;
  amount: number;
  currency: string;
  billing_cycle: string;
  category: string;
  next_payment_date: string;
  color: string;
  icon: string;
  status: string;
  notes: string | null;
  source: string;
  source_email_url: string | null;
  source_email_subject: string | null;
  source_email_sender: string | null;
  source_email_date: string | null;
}

const CYCLES = new Set(["weekly", "monthly", "quarterly", "yearly"]);
const STATUSES = new Set(["active", "paused", "cancelled"]);

/** Maps one Mongo document to a Postgres row, or returns the reason it cannot be copied. */
export function mapSubscription(doc: MongoSubscription): { row: SubscriptionRow } | { skip: string } {
  const id = doc._id.toString();
  if (!doc.userId) return { skip: `${id}: missing userId` };
  if (!doc.name) return { skip: `${id}: missing name` };
  if (typeof doc.amount !== "number" || !Number.isFinite(doc.amount) || doc.amount < 0) return { skip: `${id}: bad amount ${doc.amount}` };
  const cycle = (doc.billingCycle || "").toLowerCase();
  if (!CYCLES.has(cycle)) return { skip: `${id}: unknown billing cycle "${doc.billingCycle}"` };
  const date = normaliseDate(doc.nextPaymentDate);
  if (!date) return { skip: `${id}: bad nextPaymentDate "${doc.nextPaymentDate}"` };
  const status = (doc.status || "active").toLowerCase();
  return {
    row: {
      legacy_mongo_id: id,
      user_id: doc.userId,
      name: doc.name,
      amount: Math.round(doc.amount * 100) / 100,
      currency: (doc.currency || "USD").toUpperCase().slice(0, 3),
      billing_cycle: cycle,
      category: doc.category || "other",
      next_payment_date: date,
      color: doc.color || "#01696F",
      icon: doc.icon || "credit-card",
      status: STATUSES.has(status) ? status : "active",
      notes: doc.notes ?? null,
      source: doc.source || "manual",
      source_email_url: doc.sourceEmailUrl ?? null,
      source_email_subject: doc.sourceEmailSubject ?? null,
      source_email_sender: doc.sourceEmailSender ?? null,
      source_email_date: doc.sourceEmailDate ?? null,
    },
  };
}

export function normaliseDate(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.isNaN(Date.parse(value)) ? null : value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const mongoUri = process.env.MONGODB_URI;
  const pgUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!mongoUri || !pgUrl) throw new Error("MONGODB_URI and DATABASE_URL (or DATABASE_URL_UNPOOLED) are both required");

  const mongo = await mongoose.connect(mongoUri, { dbName: "subtracker" });
  const db = mongo.connection.db!;
  const subs = (await db.collection("subscriptions").find({}).toArray()) as unknown as MongoSubscription[];
  const tokens = (await db.collection("googletokens").find({}).toArray()) as unknown as MongoGoogleToken[];
  const parsedEmailCount = await db.collection("parsedemails").countDocuments({});
  await mongoose.disconnect();

  const client = new pg.Client({ connectionString: pgUrl, ssl: sslFor(pgUrl) });
  await client.connect();
  const skipped: string[] = [];
  let copiedSubs = 0;
  let copiedTokens = 0;
  try {
    await client.query("begin");
    for (const doc of subs) {
      const mapped = mapSubscription(doc);
      if ("skip" in mapped) { skipped.push(mapped.skip); continue; }
      const r = mapped.row;
      if (!dryRun) {
        await client.query(
          `insert into subscriptions (legacy_mongo_id, user_id, name, amount, currency, billing_cycle, category, next_payment_date, color, icon, status, notes, source,
             source_email_url, source_email_subject, source_email_sender, source_email_date)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
           on conflict (legacy_mongo_id) do update set
             name = excluded.name, amount = excluded.amount, currency = excluded.currency, billing_cycle = excluded.billing_cycle,
             category = excluded.category, next_payment_date = excluded.next_payment_date, color = excluded.color, icon = excluded.icon,
             status = excluded.status, notes = excluded.notes, source = excluded.source, source_email_url = excluded.source_email_url,
             source_email_subject = excluded.source_email_subject, source_email_sender = excluded.source_email_sender,
             source_email_date = excluded.source_email_date, updated_at = now()`,
          [r.legacy_mongo_id, r.user_id, r.name, r.amount, r.currency, r.billing_cycle, r.category, r.next_payment_date, r.color, r.icon, r.status, r.notes, r.source,
            r.source_email_url, r.source_email_subject, r.source_email_sender, r.source_email_date],
        );
      }
      copiedSubs++;
    }
    for (const t of tokens) {
      if (!t.userId || !t.email || !t.accessToken || !t.refreshToken) { skipped.push(`token ${t._id}: incomplete`); continue; }
      if (!dryRun) {
        // Tokens are already AES-GCM encrypted in Mongo with the same SESSION_SECRET; copied as-is.
        await client.query(
          `insert into gmail_tokens (legacy_mongo_id, user_id, email, access_token_enc, refresh_token_enc, expires_at)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (user_id, email) do update set access_token_enc = excluded.access_token_enc,
             refresh_token_enc = excluded.refresh_token_enc, expires_at = excluded.expires_at, legacy_mongo_id = excluded.legacy_mongo_id, updated_at = now()`,
          [t._id.toString(), t.userId, t.email, t.accessToken, t.refreshToken, Number(t.expiresAt) || 0],
        );
      }
      copiedTokens++;
    }
    await client.query(dryRun ? "rollback" : "commit");
    const pgSubs = (await client.query("select count(*)::int as n from subscriptions")).rows[0].n;
    const pgTokens = (await client.query("select count(*)::int as n from gmail_tokens")).rows[0].n;
    console.log(`${dryRun ? "[dry run] " : ""}mongo subscriptions: ${subs.length}, copied: ${copiedSubs}, skipped: ${subs.length - copiedSubs}; postgres now has ${pgSubs}`);
    console.log(`${dryRun ? "[dry run] " : ""}mongo gmail tokens: ${tokens.length}, copied: ${copiedTokens}; postgres now has ${pgTokens}`);
    console.log(`mongo parsed emails: ${parsedEmailCount} (not copied; the next scan recreates them as proposals)`);
    for (const s of skipped) console.log(`skipped ${s}`);
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && /migrate-mongo-to-pg\.ts$/.test(process.argv[1]);
if (isMain) main().catch((err) => { console.error(err.message); process.exit(1); });
