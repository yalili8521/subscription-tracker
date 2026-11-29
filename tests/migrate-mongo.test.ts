import { describe, it, expect } from "vitest";
import { mapSubscription, normaliseDate } from "../scripts/migrate-mongo-to-pg";

const base = {
  _id: { toString: () => "66f0a1b2c3d4e5f6a7b8c9d0" },
  userId: "google-123", name: "Netflix", amount: 15.49, currency: "usd", billingCycle: "Monthly",
  category: "streaming", nextPaymentDate: "2026-12-15", color: "#E50914", icon: "tv", status: "active", notes: null, source: "email",
  sourceEmailUrl: "https://mail.google.com/mail/#search/x", sourceEmailSubject: "x", sourceEmailSender: "n@netflix.com", sourceEmailDate: "2026-11-15",
};

describe("mapSubscription", () => {
  it("maps a complete document and normalises case", () => {
    const r = mapSubscription(base);
    expect("row" in r && r.row).toMatchObject({
      legacy_mongo_id: "66f0a1b2c3d4e5f6a7b8c9d0", user_id: "google-123", currency: "USD", billing_cycle: "monthly", next_payment_date: "2026-12-15", source: "email",
    });
  });
  it("fills defaults the old schema allowed to be missing", () => {
    const r = mapSubscription({ ...base, currency: null, category: null, color: null, icon: null, status: null, source: null, notes: undefined });
    expect("row" in r && r.row).toMatchObject({ currency: "USD", category: "other", color: "#01696F", icon: "credit-card", status: "active", source: "manual", notes: null });
  });
  it("skips documents that cannot satisfy the Postgres constraints, with a reason", () => {
    expect(mapSubscription({ ...base, billingCycle: "biweekly" })).toEqual({ skip: expect.stringMatching(/unknown billing cycle/) });
    expect(mapSubscription({ ...base, amount: -1 })).toEqual({ skip: expect.stringMatching(/bad amount/) });
    expect(mapSubscription({ ...base, nextPaymentDate: "soon" })).toEqual({ skip: expect.stringMatching(/bad nextPaymentDate/) });
    expect(mapSubscription({ ...base, userId: "" })).toEqual({ skip: expect.stringMatching(/missing userId/) });
  });
});

describe("normaliseDate", () => {
  it("accepts ISO days and converts other parseable dates", () => {
    expect(normaliseDate("2026-01-31")).toBe("2026-01-31");
    expect(normaliseDate("2026-02-30")).toBe("2026-02-30"); // Date.parse accepts it; Postgres will reject it loudly, which is the right place
    expect(normaliseDate("Dec 5, 2026")).toBe("2026-12-05");
    expect(normaliseDate("")).toBeNull();
    expect(normaliseDate(42)).toBeNull();
  });
});
