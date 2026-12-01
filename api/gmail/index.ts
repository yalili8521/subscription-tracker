import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "crypto";
import { verifyAuth, requestId, TOKEN_SECRET } from "../_lib/auth.js";
import { encrypt, decrypt } from "../_lib/crypto.js";
import { getPool } from "../_lib/db.js";
import { writeAudit } from "../_lib/audit.js";
import { analyzeEmail } from "../_lib/analysis.js";
import { senderDomain } from "../_lib/redact.js";
import { createProposal, idempotencyKey, type SourceEmail } from "../_lib/proposals.js";
import { normaliseName } from "../_lib/guardrails.js";
import { annotate, recordError, traced, withSpan } from "../_lib/telemetry.js";
import { SpanKind } from "@opentelemetry/api";

const SCAN_COOLDOWN_MS = 60 * 1000; // 1 minute between scans
const GMAIL_QUERY = 'subject:(receipt OR invoice OR payment OR billing OR subscription OR "payment confirmation" OR renewal OR charged) newer_than:90d';
const MAX_MESSAGES = 15;

/** One Gmail API call in its own CLIENT span; a non-2xx answer is a tool failure. */
function gmailFetch(name: string, url: string, accessToken: string): Promise<Response> {
  return withSpan(name, { "http.request.method": "GET", "server.address": "www.googleapis.com" }, async (span) => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    span.setAttribute("http.response.status_code", res.status);
    if (!res.ok) recordError(span, new Error(`Gmail ${res.status}`), "tool");
    return res;
  }, SpanKind.CLIENT);
}

interface TokenRow { id: string; user_id: string; email: string; access_token_enc: string; refresh_token_enc: string; expires_at: string | number }

function extractBodyText(payload: any): string {
  if (!payload) return "";
  const texts: string[] = [];
  function collect(part: any) {
    if (!part) return;
    if (part.mimeType === "text/plain" && part.body?.data) {
      texts.push(Buffer.from(part.body.data, "base64url").toString("utf-8"));
    } else if (part.mimeType === "text/html" && part.body?.data) {
      const html = Buffer.from(part.body.data, "base64url").toString("utf-8");
      texts.push(html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#\d+;/g, " ").replace(/\s+/g, " ").trim());
    }
    if (part.parts) for (const sub of part.parts) collect(sub);
  }
  collect(payload);
  const plain = texts.find((t) => t.length > 50) || texts.join(" ");
  return plain.substring(0, 8000);
}

function header(msg: any, name: string): string {
  return (msg.payload?.headers || []).find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
}

async function getValidAccessToken(token: TokenRow): Promise<string> {
  if (Number(token.expires_at) > Date.now() + 60_000) return decrypt(token.access_token_enc);
  const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      refresh_token: decrypt(token.refresh_token_enc),
      grant_type: "refresh_token",
    }),
  });
  if (!refreshRes.ok) throw new Error("Failed to refresh Gmail token. Please reconnect.");
  const data = await refreshRes.json();
  await getPool().query(`update gmail_tokens set access_token_enc = $2, expires_at = $3, updated_at = now() where id = $1`,
    [token.id, encrypt(data.access_token), Date.now() + data.expires_in * 1000]);
  return data.access_token;
}

async function handler(req: VercelRequest, res: VercelResponse) {
  const action = req.query.action as string | undefined;
  const user = verifyAuth(req);

  // GET /api/gmail?action=auth
  if (action === "auth" && req.method === "GET") {
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI;
    if (!clientId || !redirectUri) return res.status(500).json({ error: "Google OAuth not configured" });
    const statePayload = `${user.googleId}:${Date.now()}`;
    const stateHmac = crypto.createHmac("sha256", TOKEN_SECRET).update(statePayload).digest("hex");
    const state = Buffer.from(`${statePayload}.${stateHmac}`).toString("base64url");
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly", access_type: "offline", prompt: "consent", state,
    });
    return res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  }

  // GET /api/gmail?action=callback (OAuth redirect from Google)
  if (action === "callback") {
    if (!user) return res.redirect("/#/?gmail_error=unauthorized");
    const { code, error, state: stateParam } = req.query;
    if (error || !code) return res.redirect("/?gmail_error=auth_denied");
    if (!stateParam || typeof stateParam !== "string") return res.redirect("/?gmail_error=invalid_state");
    try {
      const decoded = Buffer.from(stateParam, "base64url").toString();
      const dotIdx = decoded.lastIndexOf(".");
      const payload = decoded.substring(0, dotIdx);
      const hmac = decoded.substring(dotIdx + 1);
      const expectedHmac = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("hex");
      if (!crypto.timingSafeEqual(Buffer.from(hmac, "hex"), Buffer.from(expectedHmac, "hex"))) return res.redirect("/?gmail_error=invalid_state");
      const [stateUserId, tsStr] = payload.split(":");
      if (stateUserId !== user.googleId) return res.redirect("/?gmail_error=invalid_state");
      if (Date.now() - parseInt(tsStr) > 10 * 60 * 1000) return res.redirect("/?gmail_error=state_expired");
    } catch { return res.redirect("/?gmail_error=invalid_state"); }
    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: code as string, client_id: process.env.GOOGLE_CLIENT_ID || "",
          client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
          redirect_uri: process.env.GOOGLE_REDIRECT_URI || "", grant_type: "authorization_code",
        }),
      });
      if (!tokenRes.ok) { console.error("Token exchange failed:", await tokenRes.text()); return res.redirect("/?gmail_error=token_exchange"); }
      const tokens = await tokenRes.json();
      const profileRes = await fetch("https://www.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      let email = "unknown";
      if (profileRes.ok) { const profile = await profileRes.json(); email = profile.emailAddress; }
      await getPool().query(
        `insert into gmail_tokens (user_id, email, access_token_enc, refresh_token_enc, expires_at)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id, email) do update set access_token_enc = excluded.access_token_enc,
           refresh_token_enc = case when excluded.refresh_token_enc = '' then gmail_tokens.refresh_token_enc else excluded.refresh_token_enc end,
           expires_at = excluded.expires_at, updated_at = now()`,
        // Google omits refresh_token when the user re-consents; keep the stored one in that case.
        [user.googleId, email, encrypt(tokens.access_token), tokens.refresh_token ? encrypt(tokens.refresh_token) : "", Date.now() + tokens.expires_in * 1000],
      );
      return res.redirect("/?gmail_connected=true");
    } catch (err: any) { console.error("OAuth callback error:", err); return res.redirect("/?gmail_error=server_error"); }
  }

  if (!user) return res.status(401).json({ message: "Unauthorized" });
  const userId = user.googleId;
  const pool = getPool();

  try {
    // GET /api/gmail?action=status
    if (action === "status" && req.method === "GET") {
      const { rows } = await pool.query<{ email: string }>(`select email from gmail_tokens where user_id = $1 order by email`, [userId]);
      return res.json({ connected: rows.length > 0, accounts: rows.map((r) => r.email) });
    }

    // POST /api/gmail?action=scan: every flagged email becomes a proposal in the review queue
    if (action === "scan" && req.method === "POST") {
      const reqId = requestId(req, res);
      const last = await pool.query<{ started_at: Date }>(`select started_at from scan_runs where user_id = $1 order by started_at desc limit 1`, [userId]);
      if (last.rows[0] && Date.now() - new Date(last.rows[0].started_at).getTime() < SCAN_COOLDOWN_MS) {
        const waitSec = Math.ceil((SCAN_COOLDOWN_MS - (Date.now() - new Date(last.rows[0].started_at).getTime())) / 1000);
        return res.status(429).json({ error: `Please wait ${waitSec} seconds before scanning again` });
      }
      const tokens = (await pool.query<TokenRow>(`select * from gmail_tokens where user_id = $1`, [userId])).rows;
      if (tokens.length === 0) return res.status(400).json({ error: "No Gmail accounts connected" });

      const run = await pool.query<{ id: string }>(`insert into scan_runs (user_id, request_id) values ($1, $2) returning id`, [userId, reqId]);
      const scanRunId = run.rows[0].id;
      await writeAudit(pool, { requestId: reqId, actorType: "user", actorId: userId, action: "scan.started", entityType: "scan_run", entityId: scanRunId, details: { accounts: tokens.length } });

      let scanned = 0, proposed = 0, skipped = 0, blocked = 0;
      const errors: string[] = [];

      for (const token of tokens) {
        let accessToken: string;
        try { accessToken = await getValidAccessToken(token); } catch (err: any) { errors.push(`${token.email}: ${err.message}`); continue; }
        const listRes = await gmailFetch("tool.gmail.list", `https://www.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(GMAIL_QUERY)}&maxResults=${MAX_MESSAGES}`, accessToken);
        if (!listRes.ok) { errors.push(`${token.email}: Gmail list failed`); continue; }
        const messageIds: string[] = ((await listRes.json()).messages || []).map((m: any) => m.id);

        const messages: any[] = [];
        for (let i = 0; i < messageIds.length; i += 5) {
          const batch = await Promise.all(messageIds.slice(i, i + 5).map((id) =>
            gmailFetch("tool.gmail.get", `https://www.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, accessToken).then((r) => (r.ok ? r.json() : null))));
          messages.push(...batch.filter(Boolean));
        }
        scanned += messages.length;

        const senderCounts: Record<string, number> = {};
        for (const msg of messages) {
          const d = senderDomain(header(msg, "From"));
          senderCounts[d] = (senderCounts[d] || 0) + 1;
        }

        // Skip messages that already have a proposal (pending, decided or blocked) before spending a model call.
        const fresh: { email: SourceEmail; bodyText: string; senderFrequency: number }[] = [];
        for (const msg of messages) {
          const dateStr = header(msg, "Date");
          let date: string;
          try { date = new Date(dateStr).toISOString().split("T")[0]; } catch { date = new Date().toISOString().split("T")[0]; }
          const email: SourceEmail = {
            gmailMessageId: msg.id || null, gmailThreadId: msg.threadId || null, rfcMessageId: header(msg, "Message-ID") || null,
            gmailAccount: token.email, subject: header(msg, "Subject"), sender: header(msg, "From"), date,
          };
          const exists = await pool.query(`select 1 from proposals where idempotency_key = $1`, [idempotencyKey(userId, email)]);
          if (exists.rowCount) { skipped++; continue; }
          fresh.push({ email, bodyText: extractBodyText(msg.payload), senderFrequency: senderCounts[senderDomain(email.sender)] || 1 });
        }

        const analysed: { email: SourceEmail; result: Awaited<ReturnType<typeof analyzeEmail>> }[] = [];
        for (let i = 0; i < fresh.length; i += 5) {
          const batch = fresh.slice(i, i + 5);
          const results = await Promise.all(batch.map((m) => analyzeEmail({ subject: m.email.subject, sender: m.email.sender, bodyText: m.bodyText, senderFrequency: m.senderFrequency })));
          results.forEach((result, j) => analysed.push({ email: batch[j].email, result }));
        }

        // Several receipts for the same service in one scan: propose only the most recent one.
        const latestByService = new Map<string, string>();
        for (const { email, result } of analysed) {
          const name = result.analysis.serviceName && normaliseName(result.analysis.serviceName);
          if (!name || !result.analysis.isSubscription) continue;
          const prev = latestByService.get(name);
          if (!prev || email.date > prev) latestByService.set(name, email.date);
        }

        for (const { email, result } of analysed) {
          if (result.error) errors.push(`${email.subject.substring(0, 40)}: ${result.error}`);
          const name = result.analysis.serviceName && normaliseName(result.analysis.serviceName);
          if (name && result.analysis.isSubscription && latestByService.get(name) !== email.date) { skipped++; continue; }
          const outcome = await createProposal(pool, { userId, requestId: reqId, email, result });
          if (outcome.status === "created") { proposed++; if (outcome.proposal.status === "blocked") blocked++; }
          else if (outcome.reason === "duplicate_source") skipped++;
        }
      }

      await pool.query(`update scan_runs set finished_at = now(), scanned = $2, proposed = $3, skipped = $4 where id = $1`, [scanRunId, scanned, proposed, skipped]);
      await writeAudit(pool, { requestId: reqId, actorType: "system", actorId: "gmail-scan", action: "scan.finished", entityType: "scan_run", entityId: scanRunId, details: { scanned, proposed, blocked, skipped, errors: errors.slice(0, 10) } });
      annotate({ "app.scan.scanned": scanned, "app.scan.proposed": proposed, "app.scan.blocked": blocked, "app.scan.skipped": skipped, "app.scan.errors": errors.length });
      return res.json({ scanned, proposed, blocked, skipped, errors: errors.slice(0, 5) });
    }

    // POST /api/gmail?action=disconnect&email=xxx
    if (action === "disconnect" && req.method === "POST") {
      const emailToDisconnect = req.query.email as string | undefined;
      const params: unknown[] = [userId];
      let where = "user_id = $1";
      if (emailToDisconnect) { params.push(emailToDisconnect); where += " and email = $2"; }
      const { rows } = await pool.query<TokenRow>(`select * from gmail_tokens where ${where}`, params);
      for (const token of rows) {
        try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypt(token.access_token_enc))}`, { method: "POST" }); } catch { /* best effort */ }
      }
      await pool.query(`delete from gmail_tokens where ${where}`, params);
      return res.json({ success: true });
    }

    return res.status(400).json({ message: "Invalid action" });
  } catch (err: any) {
    console.error(err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default traced("gmail", handler);
