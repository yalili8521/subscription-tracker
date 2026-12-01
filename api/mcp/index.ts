// POST /api/mcp: the MCP endpoint (Streamable HTTP, stateless, JSON responses). Authenticated by a personal
// access token in the Authorization header; the session cookie is not accepted here.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requestId } from "../_lib/auth.js";
import { getPool } from "../_lib/db.js";
import { authenticateToken } from "../_lib/tokens.js";
import { buildMcpServer } from "../_lib/mcp.js";
import { annotate, setUser, traced } from "../_lib/telemetry.js";

function rpcError(res: VercelResponse, status: number, code: number, message: string) {
  return res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return rpcError(res, 405, -32000, "Method not allowed. This server is stateless: send JSON-RPC over POST.");
  }
  try {
    const header = req.headers.authorization;
    const presented = typeof header === "string" && /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : undefined;
    const pool = getPool();
    const principal = await authenticateToken(pool, presented);
    if (!principal) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="subscription-tracker"');
      return rpcError(res, 401, -32001, "Missing, invalid or revoked access token");
    }
    setUser(principal.userId);
    annotate({ "app.mcp.token_id": principal.tokenId });

    const host = req.headers["x-forwarded-host"] ?? req.headers.host;
    const local = typeof host === "string" && /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
    const proto = req.headers["x-forwarded-proto"] ?? (local ? "http" : "https");
    const reviewUrl = typeof host === "string" ? `${proto}://${host}/#/review` : undefined;

    const agent = req.headers["user-agent"];
    // First product token only ("claude-code/2.1.0", not a whole browser string).
    const clientLabel = typeof agent === "string" ? agent.replace(/[^ -~]/g, "").trim().split(/[\s(]/)[0].slice(0, 60) : undefined;
    const server = buildMcpServer({ pool, principal, requestId: requestId(req, res), reviewUrl, clientLabel });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) return rpcError(res, 500, -32603, "Internal server error");
  }
}

export default traced("mcp", handler);
