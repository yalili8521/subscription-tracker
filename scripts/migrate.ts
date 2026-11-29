// Applies db/migrations/*.sql in filename order, once each, inside a transaction.
// Usage: DATABASE_URL=postgres://... npx tsx scripts/migrate.ts
// Prefers DATABASE_URL_UNPOOLED (Neon direct connection) over DATABASE_URL (pooled) when both are set:
// DDL and long transactions should not go through the connection pooler.
import "dotenv/config";
import { readdir, readFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

export async function runMigrations(connectionString: string): Promise<string[]> {
  const client = new pg.Client({ connectionString, ssl: sslFor(connectionString) });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`create table if not exists schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    )`);
    const done = new Set((await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw new Error(`migration ${file} failed: ${(err as Error).message}`);
      }
      applied.push(file);
    }
  } finally {
    await client.end();
  }
  return applied;
}

export function sslFor(connectionString: string): pg.ClientConfig["ssl"] {
  const host = new URL(connectionString).hostname;
  return host === "localhost" || host === "127.0.0.1" ? undefined : { rejectUnauthorized: true };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL_UNPOOLED or DATABASE_URL must be set");
    process.exit(1);
  }
  runMigrations(url)
    .then((applied) => {
      console.log(applied.length ? `applied: ${applied.join(", ")}` : "nothing to apply");
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
