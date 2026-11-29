import { z } from "zod";

// Auth types
export interface AuthUser {
  googleId: string;
  email: string;
  name: string;
  picture: string;
}

// Subscription types
export interface Subscription {
  id: string;
  userId: string;
  name: string;
  amount: number;
  currency: string;
  billingCycle: string;
  category: string;
  nextPaymentDate: string;
  color: string;
  icon: string;
  status: string;
  notes: string | null;
  source: string;
  sourceEmailUrl: string | null;
  sourceEmailSubject: string | null;
  sourceEmailSender: string | null;
  sourceEmailDate: string | null;
  proposalId?: string | null;
}

export const insertSubscriptionSchema = z.object({
  name: z.string().min(1),
  amount: z.number(),
  currency: z.string().default("USD"),
  billingCycle: z.string(),
  category: z.string(),
  nextPaymentDate: z.string(),
  color: z.string().default("#01696F"),
  icon: z.string().default("credit-card"),
  status: z.string().default("active"),
  notes: z.string().nullable().default(null),
  source: z.string().default("manual"),
});

export type InsertSubscription = z.infer<typeof insertSubscriptionSchema>;

// Review queue types (shapes come from api/_lib; type-only imports, erased at build)
export type { Proposal, ProposedSubscription, DecisionInput } from "../api/_lib/proposals";
export type { Verdict, RuleResult, RuleId } from "../api/_lib/guardrails";

// Parsed Email types (legacy, kept for the undeployed server/ scaffold)
export interface ParsedEmail {
  id: string;
  userId: string;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  rfcMessageId: string | null;
  gmailAccount: string | null;
  subject: string;
  sender: string;
  date: string;
  detectedService: string | null;
  detectedAmount: number | null;
  detectedCycle: string | null;
  detectedCurrency: string | null;
  imported: number;
}

export const insertParsedEmailSchema = z.object({
  gmailMessageId: z.string().nullable().default(null),
  gmailThreadId: z.string().nullable().default(null),
  rfcMessageId: z.string().nullable().default(null),
  gmailAccount: z.string().nullable().default(null),
  subject: z.string(),
  sender: z.string(),
  date: z.string(),
  detectedService: z.string().nullable().default(null),
  detectedAmount: z.number().nullable().default(null),
  detectedCycle: z.string().nullable().default(null),
  detectedCurrency: z.string().nullable().default(null),
  imported: z.number().default(0),
});

export type InsertParsedEmail = z.infer<typeof insertParsedEmailSchema>;

// Gmail integration types
export interface GmailStatus {
  connected: boolean;
  accounts: string[];
}

export interface GmailScanResult {
  scanned: number;
  proposed: number;
  blocked: number;
  skipped: number;
  errors: string[];
}
