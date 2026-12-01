// Access tokens: shown once, stored as a hash, limited to the read and propose scopes, managed only from a browser session.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createTestDb, type TestDb } from "./helpers/db";
import { createSessionToken } from "../api/_lib/auth";
import { authenticateToken, createToken, hashToken, listTokens, revokeToken, MAX_ACTIVE_TOKENS, TOKEN_PREFIX } from "../api/_lib/tokens";
import { HttpError } from "../api/_lib/db";
import tokensHandler from "../api/tokens/index";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  process.env.DATABASE_URL = db.url;
});
afterAll(async () => {
  await globalThis.__pgPool?.end();
  globalThis.__pgPool = undefined;
  await db.close();
});

let n = 0;
const ctx = (userId: string) => ({ userId, requestId: `req-${++n}` });

interface Res { status: number; body: any; headers: Record<string, string> }
async function call(opts: { method: string; query?: Record<string, string>; body?: unknown; userId?: string | null; bearer?: string }): Promise<Res> {
  const out: Res = { status: 200, body: undefined, headers: {} };
  const headers: Record<string, string> = {};
  if (opts.userId !== null) headers.cookie = `auth_token=${createSessionToken({ googleId: opts.userId ?? "user-1", email: "u@example.com", name: "u", picture: "" })}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const req = { method: opts.method, query: opts.query ?? {}, body: opts.body, headers } as unknown as VercelRequest;
  const res = {
    status(code: number) { out.status = code; return res; },
    json(body: unknown) { out.body = body; return res; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; return res; },
  } as unknown as VercelResponse;
  await tokensHandler(req, res);
  return out;
}

describe("token service", () => {
  it("returns the token once and stores only its hash", async () => {
    const { token, record } = await createToken(db.pool, ctx("svc-1"), { name: "Claude Code", scopes: ["propose", "read", "read"] });
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(token.length).toBeGreaterThan(40);
    expect(record.scopes).toEqual(["read", "propose"]);
    expect(record.tokenPrefix).toBe(token.slice(0, TOKEN_PREFIX.length + 8));
    const { rows } = await db.pool.query("select * from api_tokens where id = $1", [record.id]);
    expect(rows[0].token_hash).toBe(hashToken(token));
    expect(JSON.stringify(rows[0])).not.toContain(token);
    const audit = await db.pool.query("select action, after from audit_log where entity_id = $1", [record.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["token.created"]);
    expect(JSON.stringify(audit.rows)).not.toContain(token);
  });

  it("authenticates a valid token, stamps last use, and refuses anything else", async () => {
    const { token, record } = await createToken(db.pool, ctx("svc-2"), { name: "reader", scopes: ["read"] });
    expect(await authenticateToken(db.pool, token)).toEqual({ tokenId: record.id, userId: "svc-2", name: "reader", scopes: ["read"] });
    expect((await listTokens(db.pool, "svc-2"))[0].lastUsedAt).not.toBeNull();
    for (const bad of [undefined, "", "not-a-token", `${TOKEN_PREFIX}wrong`, token.slice(0, -1), token.replace(TOKEN_PREFIX, "xyz_"), `${TOKEN_PREFIX}${"a".repeat(300)}`]) {
      expect(await authenticateToken(db.pool, bad)).toBeNull();
    }
  });

  it("revocation is immediate, permanent and limited to the owner", async () => {
    const { token, record } = await createToken(db.pool, ctx("svc-3"), { name: "temp", scopes: ["read"] });
    expect(await revokeToken(db.pool, ctx("someone-else"), record.id)).toBe(false);
    expect(await authenticateToken(db.pool, token)).not.toBeNull();
    expect(await revokeToken(db.pool, ctx("svc-3"), record.id)).toBe(true);
    expect(await authenticateToken(db.pool, token)).toBeNull();
    expect(await revokeToken(db.pool, ctx("svc-3"), record.id)).toBe(false);
    const audit = await db.pool.query("select action from audit_log where entity_id = $1 order by id", [record.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["token.created", "token.revoked"]);
  });

  it("the database itself refuses a scope that could decide, and an empty scope list", async () => {
    const insert = (scopes: string[]) => db.pool.query("insert into api_tokens (user_id, name, token_hash, token_prefix, scopes) values ('x', 'n', $1, 'stk_x', $2)", [`h-${scopes.join("-")}-${++n}`, scopes]);
    await expect(insert(["read", "decide"])).rejects.toThrow(/check constraint/);
    await expect(insert(["approve"])).rejects.toThrow(/check constraint/);
    await expect(insert([])).rejects.toThrow(/check constraint/);
  });

  it(`caps active tokens at ${MAX_ACTIVE_TOKENS} per user`, async () => {
    for (let i = 0; i < MAX_ACTIVE_TOKENS; i++) await createToken(db.pool, ctx("svc-cap"), { name: `t${i}`, scopes: ["read"] });
    await expect(createToken(db.pool, ctx("svc-cap"), { name: "one too many", scopes: ["read"] })).rejects.toBeInstanceOf(HttpError);
    const first = (await listTokens(db.pool, "svc-cap")).slice(-1)[0];
    await revokeToken(db.pool, ctx("svc-cap"), first.id);
    await expect(createToken(db.pool, ctx("svc-cap"), { name: "fits again", scopes: ["read"] })).resolves.toBeTruthy();
  });
});

describe("api/tokens", () => {
  it("needs a browser session: no cookie is 401, and a token cannot manage tokens", async () => {
    expect((await call({ method: "GET", userId: null })).status).toBe(401);
    const { token } = await createToken(db.pool, ctx("user-1"), { name: "agent", scopes: ["read", "propose"] });
    expect((await call({ method: "GET", userId: null, bearer: token })).status).toBe(401);
    expect((await call({ method: "POST", userId: null, bearer: token, body: { name: "self-made", scopes: ["read"] } })).status).toBe(401);
  });

  it("creates with 201 and shows the secret only in that one response", async () => {
    const created = await call({ method: "POST", userId: "user-http", body: { name: "  Claude Code on laptop ", scopes: ["read", "propose"] } });
    expect(created.status).toBe(201);
    expect(created.body.token.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(created.body.record.name).toBe("Claude Code on laptop");
    const listed = await call({ method: "GET", userId: "user-http" });
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(created.body.token);
    expect(Object.keys(listed.body[0]).sort()).toEqual(["createdAt", "id", "lastUsedAt", "name", "revokedAt", "scopes", "tokenPrefix", "userId"]);
  });

  it("rejects unknown scopes and empty names with 400", async () => {
    expect((await call({ method: "POST", body: { name: "x", scopes: ["decide"] } })).status).toBe(400);
    expect((await call({ method: "POST", body: { name: "x", scopes: [] } })).status).toBe(400);
    expect((await call({ method: "POST", body: { name: "   ", scopes: ["read"] } })).status).toBe(400);
  });

  it("revokes with DELETE and answers 404 for another user's token", async () => {
    const created = await call({ method: "POST", userId: "user-del", body: { name: "to revoke", scopes: ["read"] } });
    const id = created.body.record.id;
    expect((await call({ method: "DELETE", userId: "user-other", query: { id } })).status).toBe(404);
    expect((await call({ method: "DELETE", userId: "user-del", query: { id } })).status).toBe(200);
    expect(await authenticateToken(db.pool, created.body.token)).toBeNull();
    expect((await call({ method: "DELETE", userId: "user-del", query: { id: "abc" } })).status).toBe(400);
  });
});
