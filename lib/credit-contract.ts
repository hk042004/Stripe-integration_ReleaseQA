import { z } from "zod";

/**
 * Credit contract
 *
 * Billable action: grammar_review.
 * One completed review of 1–20 language cases costs exactly 1 credit.
 * Layout scans, fix previews, retests, exports, and human approval are free.
 * The client chooses the operation ID. That ID is immutable.
 * Succeeded: one stored result and one charge, either prepaid or metered, never both.
 * Failed or aborted before a result: zero credits.
 * Replaying the same operation ID and the same input returns the stored result and cost.
 * A different input with the same operation ID is rejected.
 * Spending order: use prepaid credits when the balance covers the full cost.
 * Otherwise, if the workspace has an active metered subscription, report the full cost
 * to the Stripe meter event ai_credits_consumed. If neither is available, refuse
 * before calling the model.
 * A Stripe delivery failure keeps the result. billingStatus stays pending_delivery,
 * or needs_reconciliation after Stripe's meter deduplication window. That result is
 * not free usage.
 */

export const grammarCreditCost = 1;
export const creditPacks = [
  { id: "pack_100", credits: 100 },
  { id: "pack_500", credits: 500 },
] as const;
export type CreditPackId = typeof creditPacks[number]["id"];

const locale = z.string().trim().regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i);
export const grammarCaseInput = z.object({
  id: z.string().trim().min(1).max(80),
  locale,
  title: z.string().trim().min(1).max(100),
  copy: z.string().trim().min(1).max(4000),
  guidance: z.string().trim().min(1).max(2000),
});
export type GrammarCaseInput = z.infer<typeof grammarCaseInput>;
export const grammarRequestSchema = z.object({
  operationId: z.uuid(),
  cases: z.array(grammarCaseInput).min(1).max(20),
}).strict();
export type GrammarRequest = z.infer<typeof grammarRequestSchema>;

export const grammarCaseResultSchema = z.object({
  id: z.string().min(1).max(80),
  assessment: z.enum(["clear", "review", "changes"]),
  notes: z.string().max(2000),
  suggestion: z.string().min(1).max(4000),
});
export const grammarResultSchema = z.object({
  summary: z.string().trim().min(1).max(2000),
  cases: z.array(grammarCaseResultSchema).min(1).max(20),
});
export type GrammarResult = z.infer<typeof grammarResultSchema>;

export const aiOperationSchema = z.object({
  operationId: z.uuid(),
  status: z.enum(["running", "succeeded", "failed"]),
  creditCost: z.number().int().nonnegative(),
  billingPath: z.enum(["prepaid", "meter"]),
  billingStatus: z.enum(["not_billable", "reserved", "settled", "pending_delivery", "needs_reconciliation"]),
  result: grammarResultSchema.nullable(),
  error: z.string().nullable(),
});
export type AiOperation = z.infer<typeof aiOperationSchema>;

export const billingSummarySchema = z.object({
  subscriptionStatus: z.enum(["none", "active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"]),
  availableCredits: z.number().int().nonnegative(),
  heldCredits: z.number().int().nonnegative(),
  pendingDeliveries: z.number().int().nonnegative(),
  needsReconciliation: z.number().int().nonnegative(),
  aiConfigured: z.boolean(),
  packs: z.array(z.object({
    id: z.enum(["pack_100", "pack_500"]),
    credits: z.number().int().positive(),
    configured: z.boolean(),
  })),
});
export type BillingSummary = z.infer<typeof billingSummarySchema>;

export const packCheckoutRequest = z.object({
  packId: z.enum(["pack_100", "pack_500"]),
}).strict();

export function orderedGrammarCases(cases: GrammarCaseInput[]) {
  return [...cases].sort((a, b) => a.id.localeCompare(b.id));
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(item => canonicalJson(item)).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + canonicalJson(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

export function acceptGrammarResult(cases: GrammarCaseInput[], value: unknown): GrammarResult {
  const parsed = grammarResultSchema.safeParse(value);
  if (!parsed.success) throw new Error("The model did not return a usable grammar review.");
  const ids = parsed.data.cases.map(item => item.id);
  if (new Set(ids).size !== ids.length || ids.length !== cases.length) {
    throw new Error("The model did not return a usable grammar review.");
  }
  const byId = new Map(parsed.data.cases.map(item => [item.id, item]));
  return {
    summary: parsed.data.summary,
    cases: cases.map(item => {
      const found = byId.get(item.id);
      if (!found) throw new Error("The model did not return a usable grammar review.");
      return found.assessment === "clear" ? { ...found, suggestion: item.copy } : found;
    }),
  };
}
