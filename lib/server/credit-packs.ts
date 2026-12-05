import { randomUUID } from "node:crypto";
import { z } from "zod";
import { billingSummarySchema, creditPacks, type CreditPackId } from "../credit-contract";
import { geminiConfigured } from "./gemini";
import { workspaceFor } from "./projects";
import { rpc } from "./rpc";
import { stripeConfig, stripeRequest } from "./stripe";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

const packEnv: Record<CreditPackId, string> = {
  pack_100: "STRIPE_PRICE_PACK_100",
  pack_500: "STRIPE_PRICE_PACK_500",
};

const checkoutId = z.string().regex(/^cs_test_[A-Za-z0-9]+$/);
const attemptRow = z.object({
  attempt_id: z.uuid(),
  workspace_id: z.uuid(),
  pack_id: z.enum(["pack_100", "pack_500"]),
  credits: z.union([z.literal(100), z.literal(500)]),
  checkout_id: checkoutId.nullable(),
  expires_at: z.iso.datetime({ offset: true }),
  created_at: z.iso.datetime({ offset: true }),
});
const checkoutSession = z.object({
  id: checkoutId,
  livemode: z.literal(false),
  mode: z.enum(["payment", "subscription", "setup"]),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  url: z.url({ protocol: /^https$/, hostname: /^checkout\.stripe\.com$/ }).nullable(),
  metadata: z.record(z.string(), z.string()).nullable(),
  payment_intent: z.union([z.string().regex(/^pi_[A-Za-z0-9]+$/), z.null()]).optional(),
});

function packPrice(packId: CreditPackId) {
  const price = process.env[packEnv[packId]]?.trim() ?? "";
  return /^price_[A-Za-z0-9]+$/.test(price) ? price : null;
}

async function rows<T>(session: Pick<OwnerSession, "url" | "secret">, path: string, schema: z.ZodType<T>, init?: RequestInit) {
  const response = await dataRequest(session, path, init);
  if (!response.ok) throw new RequestError(503, "Billing storage is temporarily unavailable.");
  return schema.parse(await response.json());
}

const write = (method: "POST" | "PATCH", body: object, prefer = "return=representation") => ({
  method, headers: { "content-type": "application/json", prefer }, body: JSON.stringify(body),
});

export async function billingSummary(session: OwnerSession, workspaceId: string) {
  await workspaceFor(session, workspaceId);
  const filter = "workspace_id=eq." + workspaceId;
  const [balance] = await rows(session, "release_qa_credit_balances?" + filter + "&select=available,held",
    z.array(z.object({ available: z.number().int(), held: z.number().int() })).max(1));
  const [account] = await rows(session, "release_qa_metered_accounts?" + filter + "&select=active,subscription_status",
    z.array(z.object({
      active: z.boolean(),
      subscription_status: z.enum(["active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"]),
    })).max(1));
  async function count(status: "pending_delivery" | "needs_reconciliation") {
    const items = await rows(session,
      "release_qa_ai_operations?" + filter + "&billing_status=eq." + status + "&select=operation_id",
      z.array(z.object({ operation_id: z.uuid() })));
    return items.length;
  }
  return billingSummarySchema.parse({
    subscriptionStatus: !account ? "none" : account.active ? "active" : account.subscription_status,
    availableCredits: balance?.available ?? 0,
    heldCredits: balance?.held ?? 0,
    pendingDeliveries: await count("pending_delivery"),
    needsReconciliation: await count("needs_reconciliation"),
    aiConfigured: geminiConfigured(),
    packs: creditPacks.map(pack => ({ ...pack, configured: packPrice(pack.id) !== null })),
  });
}

export async function packCheckout(session: OwnerSession, workspaceId: string, packId: CreditPackId) {
  const member = await workspaceFor(session, workspaceId);
  if (member.role !== "owner") throw new RequestError(403, "Only workspace owners can buy credit packs.");
  const pack = creditPacks.find(item => item.id === packId);
  const price = pack ? packPrice(pack.id) : null;
  const origin = z.url({ protocol: /^https?$/ }).safeParse(process.env.APP_ORIGIN?.trim());
  if (!pack || !price || !origin.success) {
    throw new RequestError(503, "Set the sandbox price and app origin for this credit pack.");
  }
  const config = stripeConfig();
  const priceInfo = await stripeRequest(config.key, "prices/" + price, z.object({
    id: z.literal(price), livemode: z.literal(false), active: z.boolean(), type: z.literal("one_time"),
  }), undefined, undefined, "Stripe could not open credit pack checkout. Retry this purchase.");
  if (!priceInfo.active) throw new RequestError(503, "The credit pack price is not active in the Stripe sandbox.");

  const table = "release_qa_credit_checkout";
  const list = z.array(attemptRow).max(1);
  const [latest] = await rows(config, table + "?workspace_id=eq." + workspaceId + "&pack_id=eq." + pack.id +
    "&select=attempt_id,workspace_id,pack_id,credits,checkout_id,expires_at,created_at&order=created_at.desc&limit=1", list);
  if (latest?.checkout_id) {
    const saved = await stripeRequest(config.key, "checkout/sessions/" + latest.checkout_id, checkoutSession);
    if (saved.status === "open" && saved.url) return { status: "open" as const, url: saved.url };
  }
  const now = Date.now();
  const reusable = latest && !latest.checkout_id && Date.parse(latest.expires_at) >= now + 31 * 60 * 1000
    ? latest : null;
  const attempt = reusable ?? (await rows(config, table + "?select=attempt_id,workspace_id,pack_id,credits,checkout_id,expires_at,created_at",
    z.array(attemptRow).length(1), write("POST", {
      attempt_id: randomUUID(), workspace_id: workspaceId, pack_id: pack.id, credits: pack.credits,
      expires_at: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
    })))[0];
  const expiresAt = Math.floor(Date.parse(attempt.expires_at) / 1000);
  const created = await stripeRequest(config.key, "checkout/sessions", checkoutSession, {
    mode: "payment",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    "payment_method_types[0]": "card",
    client_reference_id: workspaceId,
    "metadata[release_qa_workspace]": workspaceId,
    "metadata[release_qa_attempt]": attempt.attempt_id,
    "metadata[release_qa_pack]": pack.id,
    "metadata[release_qa_credits]": String(pack.credits),
    success_url: new URL("/", origin.data).href,
    cancel_url: new URL("/", origin.data).href,
    expires_at: String(expiresAt),
  }, "release-qa-pack-" + attempt.attempt_id, "Stripe could not open credit pack checkout. Retry this purchase.");
  await rows(config, table + "?attempt_id=eq." + attempt.attempt_id, list,
    write("PATCH", { checkout_id: created.id }));
  return { status: created.status, url: created.url };
}

function priceFromItem(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") return value.id;
  return "";
}

export async function grantPackFromSession(config: ReturnType<typeof stripeConfig>, object: unknown) {
  const hinted = z.object({ id: checkoutId, metadata: z.record(z.string(), z.string()).nullable().optional() }).safeParse(object);
  if (!hinted.success) return false;
  const current = await stripeRequest(config.key, "checkout/sessions/" + hinted.data.id, checkoutSession);
  if (current.mode !== "payment" || current.status !== "complete" || current.payment_status !== "paid") return false;
  const metadata = current.metadata ?? {};
  const workspaceId = z.uuid().safeParse(metadata.release_qa_workspace);
  const attemptId = z.uuid().safeParse(metadata.release_qa_attempt);
  const pack = creditPacks.find(item => item.id === metadata.release_qa_pack);
  if (!workspaceId.success || !attemptId.success || !pack || metadata.release_qa_credits !== String(pack.credits)) return false;
  const [attempt] = await rows(config, "release_qa_credit_checkout?attempt_id=eq." + attemptId.data +
    "&workspace_id=eq." + workspaceId.data + "&select=attempt_id,workspace_id,pack_id,credits,checkout_id,expires_at,created_at",
    z.array(attemptRow).max(1));
  if (!attempt || attempt.pack_id !== pack.id || attempt.credits !== pack.credits) return false;
  if (attempt.checkout_id && attempt.checkout_id !== current.id) return false;
  const price = packPrice(pack.id);
  if (!price) throw new RequestError(503, "The credit pack price is not configured.");
  const lines = await stripeRequest(config.key, "checkout/sessions/" + current.id + "/line_items", z.object({
    data: z.array(z.object({ price: z.unknown() })),
  }));
  if (!lines.data.some(item => priceFromItem(item.price) === price)) return false;
  await rpc(config, "release_qa_grant_credits", {
    p_workspace: workspaceId.data,
    p_session: current.id,
    p_payment_intent: current.payment_intent ?? null,
    p_credits: pack.credits,
  }, z.object({ granted: z.boolean() }));
  if (!attempt.checkout_id) {
    await rows(config, "release_qa_credit_checkout?attempt_id=eq." + attempt.attempt_id, z.array(attemptRow).max(1),
      write("PATCH", { checkout_id: current.id }));
  }
  return true;
}

const chargeSchema = z.object({
  id: z.string().regex(/^ch_[A-Za-z0-9]+$/),
  livemode: z.literal(false),
  payment_intent: z.union([z.string().regex(/^pi_[A-Za-z0-9]+$/), z.null()]),
  amount: z.number().int().positive(),
  amount_refunded: z.number().int().nonnegative(),
});

export async function refundPackFromCharge(config: ReturnType<typeof stripeConfig>, object: unknown) {
  const charge = chargeSchema.safeParse(object);
  if (!charge.success || !charge.data.payment_intent || charge.data.amount_refunded <= 0) return false;
  const [grant] = await rows(config, "release_qa_credit_ledger?stripe_payment_intent_id=eq." + charge.data.payment_intent +
    "&kind=eq.grant&select=credits", z.array(z.object({ credits: z.number().int().positive() })).max(1));
  if (!grant) return false;
  const target = Math.floor(grant.credits * charge.data.amount_refunded / charge.data.amount);
  await rpc(config, "release_qa_refund_credits", {
    p_payment_intent: charge.data.payment_intent,
    p_refund_key: charge.data.payment_intent + ":" + charge.data.amount_refunded,
    p_target: target,
  }, z.object({ applied: z.boolean() }));
  return true;
}
