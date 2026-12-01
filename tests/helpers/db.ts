// Each test file gets its own freshly migrated database so files can run in parallel.
import pg from "pg";
import crypto from "crypto";
import { runMigrations } from "../../scripts/migrate";

export interface TestDb {
  pool: pg.Pool;
  url: string;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) throw new Error("TEST_DATABASE_URL is not set (vitest globalSetup should have started embedded Postgres)");
  const name = `t_${crypto.randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await runMigrations(url.toString());
  const pool = new pg.Pool({ connectionString: url.toString(), max: 10 });
  return {
    pool,
    url: url.toString(),
    async close() {
      await pool.end();
      const cleanup = new pg.Client({ connectionString: adminUrl });
      await cleanup.connect();
      // pool.end() resolves when every client has been told to end, not when its socket has closed. Dropping the
      // database with force at that moment terminates a backend whose client is still reading, and the client
      // surfaces the FATAL 57P01 as an unhandled error. Wait for the server to see the connections go first.
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const { rows } = await cleanup.query<{ n: number }>("select count(*)::int as n from pg_stat_activity where datname = $1", [name]);
        if (rows[0].n === 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await cleanup.query(`drop database if exists ${name} with (force)`);
      await cleanup.end();
    },
  };
}
