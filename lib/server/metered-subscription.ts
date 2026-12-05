import { randomUUID } from "node:crypto";
import { z } from "zod";
import { workspaceFor } from "./projects";
import { customerId, stripeConfig, stripeRequest } from "./stripe";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

const checkoutId = z.string().regex(/^cs_test_[A-Za-z0-9]+$/);
const checkout = z.object({
  id: checkoutId,
  livemode: z.literal(false),
  status: z.enum(["open", "complete", "expired"]),
  url: z.url({ protocol: /^https$/, hostname: /^checkout\.stripe\.com$/ }).nullable(),
  subscription: z.string().regex(/^sub_[A-Za-z0-9]+$/).nullable().optional(),
});
const attempt = z.object({
  attempt_id: z.uuid(),
  checkout_id: checkoutId.nullable(),
  created_at: z.iso.datetime({ offset: true }),
});
const subscriptionId = z.string().regex(/^sub_[A-Za-z0-9]+$/);
const subscription = z.object({
  id: subscriptionId,
  customer: customerId,
  livemode: z.literal(false),
  status: z.enum(["active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"]),
  metadata: z.record(z.string(), z.string()),
  items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }) })) }),
});

async function store<T>(config: ReturnType<typeof stripeConfig>, path: string, schema: z.ZodType<T>, init?: RequestInit) {
  const response = await dataRequest(config, path, init);
  if (!response.ok) throw new RequestError(503, "Subscription storage is temporarily unavailable.");
  return schema.parse(await response.json());
}

const write = (method: "POST" | "PATCH", body: object, prefer = "return=representation") => ({
  method, headers: { "content-type": "application/json", prefer }, body: JSON.stringify(body),
});

const subscriptionStatus = z.enum(["active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"]);

export function freshCheckoutExpiry(createdAt: string, now = Date.now()) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  const nowSeconds = Math.floor(now / 1000);
  const proposed = Math.floor(created / 1000) + 2 * 60 * 60;
  if (proposed < nowSeconds + 31 * 60 || proposed > nowSeconds + 24 * 60 * 60 - 60) return null;
  return proposed;
}

export async function meteredCheckout(session: OwnerSession, workspaceId: string) {
  const workspace = await workspaceFor(session, workspaceId);
  if (workspace.role !== "owner") throw new RequestError(403, "Only workspace owners can manage billing.");
  const config = stripeConfig();
  const price = process.env.STRIPE_METERED_PRICE_ID?.trim();
  const origin = z.url({ protocol: /^https?$/ }).safeParse(process.env.APP_ORIGIN?.trim());
  if (!price?.match(/^price_[A-Za-z0-9]+$/) || !origin.success) {
    throw new RequestError(503, "Set the sandbox metered price and app origin to enable subscription signup.");
  }
  const url = new URL("/", origin.data).href;
  const workspaceFilter = "workspace_id=eq." + workspaceId;
  const accountSchema = z.array(z.object({
    active: z.boolean(),
    subscription_status: subscriptionStatus.optional(),
  })).max(1);
  const [account] = await store(config, "release_qa_metered_accounts?" + workspaceFilter + "&select=active,subscription_status", accountSchema);
  if (account?.active) return { status: "active" as const, url: null, subscriptionStatus: "active" };
  const recoverable = !account?.subscription_status || account.subscription_status === "canceled" || account.subscription_status === "incomplete_expired";

  const meteredPrice = await stripeRequest(config.key, "prices/" + price, z.object({
    livemode: z.literal(false),
    active: z.boolean(),
    recurring: z.object({ usage_type: z.string(), meter: z.string().nullable() }).nullable(),
  }));
  if (!meteredPrice.active || meteredPrice.recurring?.usage_type !== "metered" || !meteredPrice.recurring.meter) {
    throw new RequestError(503, "Configure an active Stripe price linked to the AI credit meter.");
  }

  const table = "release_qa_metered_checkout";
  const rows = z.array(attempt).max(1);
  await store(config, table + "?on_conflict=workspace_id", rows,
    write("POST", { workspace_id: workspaceId }, "resolution=ignore-duplicates,return=representation"));
  let [pending] = await store(config, table + "?" + workspaceFilter, rows);
  if (!pending) throw new RequestError(503, "Could not reserve a Checkout session.");
  async function rotate(current: z.infer<typeof attempt>) {
    const [rotated] = await store(config, table + "?" + workspaceFilter + "&attempt_id=eq." + current.attempt_id, rows, write("PATCH", {
      attempt_id: randomUUID(), checkout_id: null, created_at: new Date().toISOString(),
    }));
    if (!rotated) throw new RequestError(409, "Another tab is opening Checkout. Please try again.");
    return rotated;
  }
  if (pending.checkout_id) {
    const saved = await stripeRequest(config.key, "checkout/sessions/" + pending.checkout_id, checkout);
    if (saved.status === "complete" && saved.subscription) {
      const current = await stripeRequest(config.key, "subscriptions/" + saved.subscription, subscription);
      const updated = await syncMeteredSubscription(config, current);
      if (!updated) throw new RequestError(503, "Stripe completed Checkout, but the subscription could not be linked to this workspace.");
      if (updated && current.status === "active") return { status: "active" as const, url: null, subscriptionStatus: "active" };
      return { status: "inactive" as const, url: null, subscriptionStatus: current.status };
    }
    if (saved.status === "open" && recoverable) return { status: "open" as const, url: saved.url };
    if (saved.status === "complete" && !account) return { status: "complete" as const, url: null };
    if (recoverable) pending = await rotate(pending);
  }
  if (account && !recoverable) {
    return { status: "inactive" as const, url: null, subscriptionStatus: account.subscription_status };
  }
  if (!freshCheckoutExpiry(pending.created_at)) pending = await rotate(pending);
  const expiresAt = freshCheckoutExpiry(pending.created_at);
  if (!expiresAt) throw new RequestError(503, "Could not open Checkout.");
  const created = await stripeRequest(config.key, "checkout/sessions", checkout, {
    mode: "subscription",
    "line_items[0][price]": price,
    client_reference_id: workspaceId,
    "subscription_data[metadata][release_qa_workspace]": workspaceId,
    "subscription_data[metadata][release_qa_attempt]": pending.attempt_id,
    "subscription_data[metadata][release_qa_price]": price,
    success_url: url,
    cancel_url: url,
    expires_at: String(expiresAt),
  }, "release-qa-metered-v2-" + pending.attempt_id);
  await store(config, table + "?" + workspaceFilter + "&attempt_id=eq." + pending.attempt_id,
    rows, write("PATCH", { checkout_id: created.id }));
  return { status: created.status, url: created.url };
}

export async function syncMeteredSubscription(config: ReturnType<typeof stripeConfig>, object: unknown) {
  const event = subscription.pick({ id: true, metadata: true }).safeParse(object);
  if (!event.success) return false;
  const workspace = z.uuid().safeParse(event.data.metadata.release_qa_workspace);
  const attemptId = z.uuid().safeParse(event.data.metadata.release_qa_attempt);
  const price = event.data.metadata.release_qa_price;
  if (!workspace.success || !attemptId.success || !price?.match(/^price_[A-Za-z0-9]+$/)) return false;
  const filter = "workspace_id=eq." + workspace.data;
  const matchingAttempt = await store(config,
    "release_qa_metered_checkout?" + filter + "&attempt_id=eq." + attemptId.data, z.array(attempt).max(1));
  if (!matchingAttempt.length) return false;

  const current = await stripeRequest(config.key, "subscriptions/" + event.data.id, subscription);
  if (current.metadata.release_qa_workspace !== workspace.data ||
      current.metadata.release_qa_attempt !== attemptId.data ||
      current.metadata.release_qa_price !== price) return false;
  const priceMatches = current.items.data.some(item => item.price.id === price);
  const active = current.status === "active" && priceMatches;
  const status = active ? "active" : current.status === "active" ? "canceled" : current.status;
  const [row] = await store(config, "release_qa_metered_accounts?" + filter + "&select=active,stripe_subscription_id,subscription_status",
    z.array(z.object({
      active: z.boolean(),
      stripe_subscription_id: subscriptionId,
      subscription_status: subscriptionStatus.optional(),
    })).max(1));
  const replace = !row || row.stripe_subscription_id === current.id || !row.active || current.status === "active";
  if (!replace) return true;
  const account = {
    workspace_id: workspace.data,
    stripe_customer_id: current.customer,
    stripe_subscription_id: current.id,
    active,
    subscription_status: status,
  };
  const saved = await store(config, "release_qa_metered_accounts?on_conflict=workspace_id",
    z.array(z.object({ stripe_subscription_id: subscriptionId })).max(1),
    write("POST", account, "resolution=merge-duplicates,return=representation"));
  return saved.some(item => item.stripe_subscription_id === current.id);
}
