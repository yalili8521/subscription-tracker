import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDb } from "./helpers/db";

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

async function insertRow(action = "test.event") {
  const { rows } = await db.pool.query<{ id: string }>(
    `insert into audit_log (request_id, actor_type, actor_id, action, entity_type, entity_id, details)
     values ('req-1', 'system', 'test', $1, 'test', 'x', '{"k":1}') returning id`,
    [action],
  );
  return rows[0].id;
}

describe("audit_log is append-only at the database level", () => {
  it("accepts inserts", async () => {
    const id = await insertRow();
    expect(id).toBeTruthy();
  });

  it("rejects UPDATE", async () => {
    const id = await insertRow();
    await expect(db.pool.query("update audit_log set action = 'tampered' where id = $1", [id]))
      .rejects.toThrow(/append-only: UPDATE rejected/);
    const { rows } = await db.pool.query("select action from audit_log where id = $1", [id]);
    expect(rows[0].action).toBe("test.event");
  });

  it("rejects DELETE", async () => {
    const id = await insertRow();
    await expect(db.pool.query("delete from audit_log where id = $1", [id]))
      .rejects.toThrow(/append-only: DELETE rejected/);
    const { rowCount } = await db.pool.query("select 1 from audit_log where id = $1", [id]);
    expect(rowCount).toBe(1);
  });

  it("rejects TRUNCATE", async () => {
    await insertRow();
    await expect(db.pool.query("truncate audit_log")).rejects.toThrow(/append-only: TRUNCATE rejected/);
  });

  it("rejects a decision without a reason", async () => {
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into proposals (user_id, idempotency_key, email_subject, email_sender, email_date, model, prompt_version, proposed, request_id)
       values ('u1', 'k1', 's', 'a@b.c', '2026-11-01', 'test-model', 'v2', '{}', 'req') returning id`,
    );
    await expect(db.pool.query(
      `insert into approvals (proposal_id, user_id, decision, reason, request_id) values ($1, 'u1', 'reject', '  ', 'req')`,
      [rows[0].id],
    )).rejects.toThrow(/approvals_reason_check/);
  });
});
