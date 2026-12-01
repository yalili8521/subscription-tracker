// PostgreSQL connection shared by the serverless functions. One pool per warm instance.
import pg from "pg";
import { withSpan } from "./telemetry.js";

// DATE columns come back as "YYYY-MM-DD" strings, NUMERIC as JS numbers (amounts fit comfortably).
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => parseFloat(v));

export type Queryable = Pick<pg.Pool, "query"> | Pick<pg.PoolClient, "query">;

declare global {
  // eslint-disable-next-line no-var
  var __pgPool: pg.Pool | undefined;
}

export function getPool(connectionString = process.env.DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error("DATABASE_URL environment variable is not set");
  if (!globalThis.__pgPool) {
    const host = new URL(connectionString).hostname;
    const local = host === "localhost" || host === "127.0.0.1";
    globalThis.__pgPool = new pg.Pool({
      connectionString,
      ssl: local ? undefined : { rejectUnauthorized: true },
      max: 3,
      idleTimeoutMillis: 10_000,
    });
  }
  return globalThis.__pgPool;
}

/** Runs fn inside a transaction on a dedicated client. Rolls back on throw. */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withSpan("db.transaction", { "db.system": "postgresql" }, async (span) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const result = await fn(client);
      await client.query("commit");
      span.setAttribute("app.tx.outcome", "commit");
      return result;
    } catch (err) {
      try { await client.query("rollback"); } catch { /* connection already gone */ }
      span.setAttribute("app.tx.outcome", "rollback");
      throw err;
    } finally {
      client.release();
    }
  });
}

/** Thrown by the service layer; handlers map it to an HTTP status. */
export class HttpError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}
