import { z } from "zod";
import {
  aiOperationSchema, grammarCreditCost, grammarResultSchema, orderedGrammarCases,
  type AiOperation, type GrammarRequest,
} from "../credit-contract";
import { reportAiUsage } from "./ai-usage";
import { geminiConfigured, reviewGrammar } from "./gemini";
import { grammarInputHash } from "./grammar-hash";
import { workspaceFor } from "./projects";
import { rpc, rpcVoid } from "./rpc";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

const operationRow = z.object({
  operation_id: z.uuid(),
  status: z.enum(["running", "succeeded", "failed"]),
  credit_cost: z.number().int(),
  billing_path: z.enum(["prepaid", "meter"]),
  billing_status: z.enum(["not_billable", "reserved", "settled", "pending_delivery", "needs_reconciliation"]),
  result: z.unknown().nullable(),
  error: z.string().nullable(),
  claimed: z.boolean().optional(),
});

function toOperation(row: z.infer<typeof operationRow>): AiOperation {
  return aiOperationSchema.parse({
    operationId: row.operation_id,
    status: row.status,
    creditCost: row.credit_cost,
    billingPath: row.billing_path,
    billingStatus: row.billing_status,
    result: row.status === "succeeded" ? grammarResultSchema.parse(row.result) : null,
    error: row.error,
  });
}

function preparedCases(input: GrammarRequest) {
  const cases = orderedGrammarCases(input.cases);
  if (new Set(cases.map(item => item.id)).size !== cases.length) {
    throw new RequestError(400, "Each language case needs its own id.");
  }
  if (cases.reduce((sum, item) => sum + item.copy.length, 0) > 12_000) {
    throw new RequestError(400, "The wording is too long for one grammar review.");
  }
  return cases;
}

async function readRow(session: OwnerSession, workspaceId: string, operationId: string) {
  const query = new URLSearchParams({
    operation_id: "eq." + operationId,
    workspace_id: "eq." + workspaceId,
    select: "operation_id,status,credit_cost,billing_path,billing_status,result,error",
  });
  const response = await dataRequest(session, "release_qa_ai_operations?" + query);
  if (!response.ok) throw new RequestError(503, "AI review storage is temporarily unavailable.");
  const [row] = z.array(operationRow).max(1).parse(await response.json());
  if (!row) throw new RequestError(404, "AI review not found.");
  return toOperation(row);
}

export async function readGrammarOperation(session: OwnerSession, workspaceId: string, operationId: string) {
  await workspaceFor(session, workspaceId);
  if (!z.uuid().safeParse(operationId).success) throw new RequestError(400, "Send a valid operation ID.");
  return readRow(session, workspaceId, operationId);
}

export async function flushMeterDeliveries(session: OwnerSession, workspaceId: string) {
  await workspaceFor(session, workspaceId);
  const query = new URLSearchParams({
    workspace_id: "eq." + workspaceId,
    billing_path: "eq.meter",
    billing_status: "eq.pending_delivery",
    select: "operation_id,credit_cost",
  });
  const response = await dataRequest(session, "release_qa_ai_operations?" + query);
  if (!response.ok) throw new RequestError(503, "AI review storage is temporarily unavailable.");
  const pending = z.array(z.object({
    operation_id: z.uuid(), credit_cost: z.number().int().positive(),
  })).parse(await response.json());
  for (const item of pending) {
    try {
      await reportAiUsage({ workspaceId, operationId: item.operation_id, credits: item.credit_cost });
      await rpc(session, "release_qa_set_ai_billing_status", {
        p_operation: item.operation_id, p_status: "settled",
      }, z.boolean());
    } catch (error) {
      if (error instanceof RequestError && error.message.includes("reconciliation")) {
        await rpc(session, "release_qa_set_ai_billing_status", {
          p_operation: item.operation_id, p_status: "needs_reconciliation",
        }, z.boolean()).catch(() => undefined);
      }
    }
  }
}

export async function runGrammarReview(session: OwnerSession, workspaceId: string, input: GrammarRequest) {
  await workspaceFor(session, workspaceId);
  const cases = preparedCases(input);
  const row = await rpc(session, "release_qa_begin_ai_operation", {
    p_workspace: workspaceId,
    p_actor: session.ownerId,
    p_operation: input.operationId,
    p_kind: "grammar_review",
    p_cost: grammarCreditCost,
    p_input: { cases },
    p_input_hash: grammarInputHash(cases),
  }, operationRow);
  if (!row.claimed) {
    return { httpStatus: row.status === "running" ? 202 : 200, operation: toOperation(row) };
  }
  if (!geminiConfigured()) {
    await rpcVoid(session, "release_qa_abort_ai_operation", { p_operation: input.operationId });
    throw new RequestError(503, "AI processing setup pending. Add the Gemini API key on the server.");
  }
  try {
    const result = await reviewGrammar(cases);
    const committed = toOperation(await rpc(session, "release_qa_commit_ai_operation", {
      p_operation: input.operationId, p_result: result,
    }, operationRow));
    if (committed.billingPath === "meter") {
      await flushMeterDeliveries(session, workspaceId);
      return { httpStatus: 200, operation: await readRow(session, workspaceId, input.operationId) };
    }
    return { httpStatus: 200, operation: committed };
  } catch (error) {
    if (error instanceof RequestError && error.message.includes("setup pending")) throw error;
    try {
      const failed = toOperation(await rpc(session, "release_qa_fail_ai_operation", {
        p_operation: input.operationId,
        p_error: error instanceof Error ? error.message : "The AI review failed.",
      }, operationRow));
      return { httpStatus: failed.status === "running" ? 202 : 200, operation: failed };
    } catch {
      await rpcVoid(session, "release_qa_abort_ai_operation", { p_operation: input.operationId }).catch(() => undefined);
      throw new RequestError(503, "The review could not be saved. Retry this same request.");
    }
  }
}
