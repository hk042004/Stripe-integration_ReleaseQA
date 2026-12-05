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

export async function meteredCheckout(session: OwnerSession, workspaceId: string) {
  const workspace = await workspaceFor(session, workspaceId);
  if (workspace.role !== "owner") throw new RequestError(403, "Only workspace owners can manage billing.");
  const config = stripeConfig();
  const price = process.env.STRIPE_METERED_PRICE_ID;
  const origin = z.url({ protocol: /^https?$/ }).safeParse(process.env.APP_ORIGIN);
  if (!price?.match(/^price_[A-Za-z0-9]+$/) || !origin.success) {
    throw new RequestError(503, "Set the sandbox metered price and app origin to enable subscription signup.");
  }
  const url = new URL("/", origin.data).href;
  const workspaceFilter = "workspace_id=eq." + workspaceId;
  const existing = await store(config, "release_qa_metered_accounts?" + workspaceFilter,
    z.array(z.object({ active: z.boolean() })).max(1));
  if (existing.length) return { status: existing[0].active ? "active" : "inactive", url: null } as const;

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
  const filter = "&attempt_id=eq." + pending.attempt_id;
  if (pending.checkout_id) {
    const saved = await stripeRequest(config.key, "checkout/sessions/" + pending.checkout_id, checkout);
    if (saved.status === "open") return { status: "open", url: saved.url } as const;
    if (saved.status === "complete") return { status: "complete", url: null } as const;
    [pending] = await store(config, table + "?" + workspaceFilter + filter, rows, write("PATCH", {
      attempt_id: randomUUID(), checkout_id: null, created_at: new Date().toISOString(),
    }));
    if (!pending) throw new RequestError(409, "Another tab is opening Checkout. Please try again.");
  }
  const expiresAt = Math.floor(Date.parse(pending.created_at) / 1000) + 2 * 60 * 60;
  const created = await stripeRequest(config.key, "checkout/sessions", checkout, {
    mode: "subscription",
    "line_items[0][price]": price,
    "payment_method_types[0]": "card",
    client_reference_id: workspaceId,
    "subscription_data[metadata][release_qa_workspace]": workspaceId,
    "subscription_data[metadata][release_qa_attempt]": pending.attempt_id,
    "subscription_data[metadata][release_qa_price]": price,
    success_url: url,
    cancel_url: url,
    expires_at: String(expiresAt),
  }, "release-qa-metered-" + pending.attempt_id);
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
  const active = current.status === "active" && current.items.data.some(item => item.price.id === price);
  const account = {
    workspace_id: workspace.data, stripe_customer_id: current.customer, stripe_subscription_id: current.id, active,
  };
  const stored = z.array(z.object({ active: z.boolean() })).max(1);
  await store(config, "release_qa_metered_accounts?on_conflict=workspace_id", stored,
    write("POST", account, "resolution=ignore-duplicates,return=representation"));
  const updated = await store(config, "release_qa_metered_accounts?" + filter + "&stripe_subscription_id=eq." + current.id,
    stored, write("PATCH", { active }));
  return updated.length > 0;
}
