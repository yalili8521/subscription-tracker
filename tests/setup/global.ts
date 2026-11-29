// Starts an embedded Postgres for the test run when TEST_DATABASE_URL is not provided
// (CI provides a service container; local Docker users can point TEST_DATABASE_URL at it).
import path from "path";
import os from "os";
import fs from "fs/promises";
import net from "net";

export default async function setup(): Promise<() => Promise<void>> {
  if (process.env.TEST_DATABASE_URL) return async () => {};

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const port = await freePort();
  const databaseDir = await fs.mkdtemp(path.join(os.tmpdir(), "subtracker-pg-"));
  const pgInstance = new EmbeddedPostgres({
    databaseDir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pgInstance.initialise();
  await pgInstance.start();
  process.env.TEST_DATABASE_URL = `postgres://postgres:postgres@localhost:${port}/postgres`;

  return async () => {
    await pgInstance.stop();
    await fs.rm(databaseDir, { recursive: true, force: true }).catch(() => {});
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}
