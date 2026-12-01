// Personal access tokens for agents. A token is shown once, stored only as a sha256 hash, and carries scopes.
// The only scopes are "read" and "propose": no token can approve, edit, reject or delete anything.
import crypto from "crypto";
import type pg from "pg";
import { z } from "zod";
import { HttpError, withTransaction, type Queryable } from "./db.js";
import { writeAudit } from "./audit.js";

export const SCOPES = ["read", "propose"] as const;
export type Scope = (typeof SCOPES)[number];
export const TOKEN_PREFIX = "stk_";
export const MAX_ACTIVE_TOKENS = 10;

export interface ApiToken {
  id: string;
  userId: string;
  name: string;
  /** "stk_" plus the first 8 characters, enough to recognise a token in a list without revealing it. */
  tokenPrefix: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Who is calling when a request is authenticated by a token. */
export interface TokenPrincipal {
  tokenId: string;
  userId: string;
  name: string;
  scopes: Scope[];
}

export const createTokenSchema = z.object({
  name: z.string().trim().min(1, "A name is required").max(80),
  scopes: z.array(z.enum(SCOPES)).min(1, "Pick at least one scope"),
});
export type CreateTokenInput = z.infer<typeof createTokenSchema>;

const COLUMNS = "id, user_id, name, token_prefix, scopes, created_at, last_used_at, revoked_at";

function rowToToken(r: any): ApiToken {
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    id: r.id, userId: r.user_id, name: r.name, tokenPrefix: r.token_prefix, scopes: r.scopes,
    createdAt: iso(r.created_at)!, lastUsedAt: iso(r.last_used_at), revokedAt: iso(r.revoked_at),
  };
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function listTokens(q: Queryable, userId: string): Promise<ApiToken[]> {
  const { rows } = await q.query(`select ${COLUMNS} from api_tokens where user_id = $1 order by created_at desc, id`, [userId]);
  return rows.map(rowToToken);
}

/** Creates a token and returns it in the clear exactly once. */
export async function createToken(pool: pg.Pool, ctx: { userId: string; requestId: string }, input: CreateTokenInput): Promise<{ token: string; record: ApiToken }> {
  const scopes = SCOPES.filter((s) => input.scopes.includes(s)); // de-duplicated, fixed order
  return withTransaction(pool, async (client) => {
    const active = await client.query(`select count(*)::int as n from api_tokens where user_id = $1 and revoked_at is null`, [ctx.userId]);
    if (active.rows[0].n >= MAX_ACTIVE_TOKENS) throw new HttpError(409, `At most ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.`);
    const secret = crypto.randomBytes(32).toString("base64url");
    const token = `${TOKEN_PREFIX}${secret}`;
    const { rows } = await client.query(
      `insert into api_tokens (user_id, name, token_hash, token_prefix, scopes) values ($1, $2, $3, $4, $5) returning ${COLUMNS}`,
      [ctx.userId, input.name, hashToken(token), `${TOKEN_PREFIX}${secret.slice(0, 8)}`, scopes],
    );
    const record = rowToToken(rows[0]);
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "token.created", entityType: "api_token", entityId: record.id, after: { name: record.name, scopes: record.scopes } });
    return { token, record };
  });
}

/** Revoking is permanent. Returns false when the token does not exist, is not the caller's, or is already revoked. */
export async function revokeToken(pool: pg.Pool, ctx: { userId: string; requestId: string }, id: string): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(`update api_tokens set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null returning ${COLUMNS}`, [id, ctx.userId]);
    if (!rows[0]) return false;
    await writeAudit(client, { requestId: ctx.requestId, actorType: "user", actorId: ctx.userId, action: "token.revoked", entityType: "api_token", entityId: id, before: { name: rows[0].name, scopes: rows[0].scopes } });
    return true;
  });
}

/** Resolves a presented bearer token to its owner and scopes, or null. Also stamps last_used_at. */
export async function authenticateToken(q: Queryable, presented: string | undefined): Promise<TokenPrincipal | null> {
  if (!presented || !presented.startsWith(TOKEN_PREFIX) || presented.length > 200) return null;
  const { rows } = await q.query(
    `update api_tokens set last_used_at = now() where token_hash = $1 and revoked_at is null returning id, user_id, name, scopes`,
    [hashToken(presented)],
  );
  if (!rows[0]) return null;
  return { tokenId: rows[0].id, userId: rows[0].user_id, name: rows[0].name, scopes: rows[0].scopes };
}
