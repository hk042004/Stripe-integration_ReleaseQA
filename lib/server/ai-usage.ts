import { z } from "zod";
import { customerId, stripeConfig, stripeRequest } from "./stripe";
import { dataRequest, RequestError } from "./supabase";

const usageInput = z.object({
  workspaceId: z.uuid(),
  operationId: z.uuid(),
  credits: z.number().int().min(1).max(10_000),
});

const receipt = z.object({
  stripe_customer_id: customerId,
  credits: usageInput.shape.credits,
  recorded_at: z.iso.datetime({ offset: true }),
  submitted_at: z.iso.datetime({ offset: true }).nullable(),
});

const meterEvent = z.object({
  identifier: z.string(),
  event_name: z.literal("ai_credits_consumed"),
  livemode: z.literal(false),
});

// Call with the persisted ID and credit cost of a successfully completed AI operation.
export async function reportAiUsage(input: z.infer<typeof usageInput>) {
  const { workspaceId, operationId, credits } = usageInput.parse(input);
  const config = stripeConfig();
  const recorded = await dataRequest(config, "rpc/release_qa_record_ai_usage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ p_workspace: workspaceId, p_operation: operationId, p_credits: credits }),
  });
  if (!recorded.ok) throw new RequestError(503, "Could not store the AI usage receipt.");
  const [usage] = z.array(receipt).max(1).parse(await recorded.json());
  if (!usage) throw new RequestError(409, "This workspace needs an active metered subscription.");
  if (usage.credits !== credits) throw new RequestError(409, "The operation already has a different credit cost.");
  if (usage.submitted_at) return;

  const recordedAt = Date.parse(usage.recorded_at);
  // Stripe's meter event deduplication window is at least 24 hours.
  if (Date.now() - recordedAt >= 23 * 60 * 60 * 1000) {
    throw new RequestError(409, "This usage receipt needs reconciliation before it can be resubmitted.");
  }
  const identifier = "release-qa-ai-" + operationId;
  await stripeRequest(config.key, "billing/meter_events", meterEvent.extend({
    identifier: z.literal(identifier),
  }), {
    event_name: "ai_credits_consumed",
    "payload[stripe_customer_id]": usage.stripe_customer_id,
    "payload[value]": String(usage.credits),
    identifier,
    timestamp: String(Math.floor(recordedAt / 1000)),
  }, identifier);

  const query = new URLSearchParams({
    operation_id: "eq." + operationId, workspace_id: "eq." + workspaceId, submitted_at: "is.null",
  });
  const saved = await dataRequest(config, "release_qa_ai_usage?" + query, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ submitted_at: new Date().toISOString() }),
  });
  if (!saved.ok) throw new RequestError(503, "Could not mark the AI usage receipt as submitted.");
}
