import { z } from "zod";

export const widths = [360, 390, 768, 1280];
export const rules = { clipping: "Clipped text", overflow: "Horizontal overflow" };
const ruleId = z.enum(["clipping", "overflow"]);
export type RuleId = z.infer<typeof ruleId>;
export const ruleVersion = "layout-1";
export const scopeSchema = z.object({
  stateId: z.string(), locale: z.string(),
  widths: z.array(z.number().int().positive()).nonempty(),
  rules: z.array(ruleId).nonempty(),
});
export type Scope = z.infer<typeof scopeSchema>;
export type ScreenState = { id: string; title: string; locale: string };
export type Workflow = { id: string; title: string; states: ScreenState[] };
export const resultSchema = z.object({
  rule: ruleId, width: z.number(), status: z.enum(["pass", "fail", "unavailable"]),
  measured: z.number().nullable(), allowed: z.number().nullable(), selector: z.string(),
});
export type RuleResult = z.infer<typeof resultSchema>;
export const runSchema = z.object({
  id: z.string(), label: z.string(), scope: scopeSchema, fixtureRevision: z.string(),
  ruleVersion: z.string(), results: z.array(resultSchema),
});
export type Run = z.infer<typeof runSchema>;
const revisionSchema = z.object({
  id: z.string(), fixIds: z.array(z.string()).nonempty(), previousRevisionId: z.string().nullable().optional(),
});
export type Revision = z.infer<typeof revisionSchema>;
const retestSchema = runSchema.extend({ revisionId: z.string(), originalRunId: z.string() });
export type Retest = z.infer<typeof retestSchema>;
export type Finding = {
  id: string; rule: RuleId; severity: "blocker" | "review"; title: string; selector: string;
  evidence: RuleResult[]; evidenceRef: string; cause: string; reproduction: string;
  instructions: string; fixIds: string[];
};
export type FixOption = {
  id: string; title: string; effect: string; tradeoff: string; selector: string;
  properties: Record<string, string>; mobileProperties?: Record<string, string>; recommended?: boolean;
};
export type AcceptedReview = { id: string; reviewId: string; scope: Scope; revisionId: string; retestId: string };
export type PaymentOrder = {
  id: string; acceptedReviewId: string; amount: number; currency: "usd"; invoiceId?: string;
  status: "pending" | "paid" | "failed" | "canceled";
};
export const languageCaseStatuses = {
  pending: "Needs human review", changes: "Changes requested", approved: "Approved",
} as const;
export const languageCaseSchema = z.object({
  id: z.string().min(1),
  locale: z.string().trim().regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i),
  title: z.string().trim().min(1).max(100),
  copy: z.string().trim().max(4000),
  guidance: z.string().trim().min(1).max(2000),
  status: z.enum(["pending", "changes", "approved"]),
});
export type LanguageCase = z.infer<typeof languageCaseSchema>;
export const reviewSchema = z.object({
  version: z.literal(1), id: z.string(), scope: scopeSchema,
  runs: z.array(runSchema), revisions: z.array(revisionSchema), retests: z.array(retestSchema),
  activeRevisionId: z.string().nullable().optional(),
  activeRetestId: z.string().nullable().optional(),
  languageCases: z.array(languageCaseSchema).max(50).optional(),
});
export type Review = z.infer<typeof reviewSchema>;

export function sameScope(a: Scope, b: Scope) {
  return a.stateId === b.stateId && a.locale === b.locale &&
    [...a.widths].sort().join() === [...b.widths].sort().join() &&
    [...a.rules].sort().join() === [...b.rules].sort().join();
}

export function verified(run?: Retest) {
  if (!run) return false;
  const widths = new Set(run.scope.widths);
  const rules = new Set(run.scope.rules);
  const seen = new Set<string>();
  for (const result of run.results) {
    const key = result.width + ":" + result.rule;
    if (seen.has(key) || !widths.has(result.width) || !rules.has(result.rule) ||
      result.status !== "pass" || result.measured === null || result.allowed === null ||
      result.measured < 0 || result.allowed <= 0 || result.measured > result.allowed) return false;
    seen.add(key);
  }
  return widths.size > 0 && rules.size > 0 && seen.size === widths.size * rules.size;
}
