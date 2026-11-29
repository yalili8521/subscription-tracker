// Exports the audit log as JSON lines, oldest first.
// Usage: DATABASE_URL=... npx tsx scripts/export-audit.ts [--user <user_id>] > audit.jsonl
import "dotenv/config";
import pg from "pg";
import { sslFor } from "./migrate";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const userIdx = process.argv.indexOf("--user");
  const userId = userIdx > -1 ? process.argv[userIdx + 1] : null;
  const client = new pg.Client({ connectionString: url, ssl: sslFor(url) });
  await client.connect();
  const { rows } = await client.query(
    `select id, at, request_id, actor_type, actor_id, action, entity_type, entity_id, before, after, model, prompt_version, rule, details
     from audit_log ${userId ? "where actor_id = $1 or entity_id in (select id::text from proposals where user_id = $1) or entity_id in (select id::text from subscriptions where user_id = $1)" : ""}
     order by id`,
    userId ? [userId] : [],
  );
  for (const r of rows) process.stdout.write(JSON.stringify({ ...r, id: Number(r.id), at: new Date(r.at).toISOString() }) + "\n");
  await client.end();
}

main().catch((err) => { console.error(err.message); process.exit(1); });
