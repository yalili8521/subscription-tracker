// Starts a persistent embedded Postgres in .pgdata/ for local development when Docker is not available.
// Usage: npx tsx scripts/dev-db.ts   then DATABASE_URL=postgres://postgres:postgres@localhost:54329/subtracker
import path from "path";
import fs from "fs";
import EmbeddedPostgres from "embedded-postgres";

const PORT = parseInt(process.env.DEV_PG_PORT || "54329", 10);
const dir = path.resolve(process.cwd(), ".pgdata");
const fresh = !fs.existsSync(path.join(dir, "PG_VERSION"));

const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "postgres", port: PORT, persistent: true });

async function main() {
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase("subtracker");
  console.log(`postgres on postgres://postgres:postgres@localhost:${PORT}/subtracker (Ctrl+C to stop)`);
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => { console.error(err); process.exit(1); });
