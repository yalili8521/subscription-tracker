// PostgreSQL connection shared by the serverless functions. One pool per warm instance.
import pg from "pg";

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
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    try { await client.query("rollback"); } catch { /* connection already gone */ }
    throw err;
  } finally {
    client.release();
  }
}
