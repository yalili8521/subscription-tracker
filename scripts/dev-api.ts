// Serves the Vercel functions under api/ on a local port, for development without `vercel dev`.
// Usage: DATABASE_URL=... SESSION_SECRET=... npx tsx scripts/dev-api.ts   (default port 3000)
import "dotenv/config";
import http from "http";
import path from "path";
import { pathToFileURL } from "url";
import type { VercelRequest, VercelResponse } from "@vercel/node";

const PORT = parseInt(process.env.API_PORT || "3000", 10);
const API_DIR = path.resolve(process.cwd(), "api");

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text); } catch { return text; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const match = url.pathname.match(/^\/api\/([a-z]+)\/?$/);
  if (!match) { res.writeHead(404).end("not found"); return; }

  const modulePath = path.join(API_DIR, match[1], "index.ts");
  let handler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
  try {
    handler = (await import(pathToFileURL(modulePath).href)).default;
  } catch (err) {
    res.writeHead(404).end(`no function for /api/${match[1]}: ${(err as Error).message}`);
    return;
  }

  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => { query[k] = v; });
  const vreq = Object.assign(req, { query, body: await readBody(req), cookies: {} }) as unknown as VercelRequest;
  const vres = Object.assign(res, {
    status(code: number) { res.statusCode = code; return vres; },
    json(body: unknown) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); return vres; },
    send(body: unknown) { res.end(typeof body === "string" ? body : JSON.stringify(body)); return vres; },
    redirect(target: string) { res.writeHead(302, { Location: target }).end(); return vres; },
  }) as unknown as VercelResponse;

  try {
    await handler(vreq, vres);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end("internal error");
  }
});

server.listen(PORT, () => console.log(`api on http://localhost:${PORT}/api/*`));
