import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { dataRequest, RequestError } from "./supabase";

const identifier = (prefix: string) => z.string().regex(new RegExp("^" + prefix + "_[a-zA-Z0-9]+$"));
export const customerId = identifier("cus");
export const invoiceId = identifier("in");
export const itemId = identifier("ii");
export const hostedUrl = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname === "invoice.stripe.com" && !url.username && !url.password;
});
export const invoice = z.object({
  id: invoiceId, livemode: z.literal(false), amount_due: z.number().int(),
  currency: z.string(), status: z.enum(["draft", "open", "paid", "void", "uncollectible"]),
  hosted_invoice_url: hostedUrl.nullable(),
});

export function stripeConfig() {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!key?.match(/^(sk|rk)_test_/) || !webhookSecret?.startsWith("whsec_") || !url || !secret) {
    throw new RequestError(503, "Stripe sandbox setup pending.");
  }
  return { key, webhookSecret, url, secret };
}

export async function stripeRequest<T>(
  key: string, path: string, schema: z.ZodType<T>, fields?: Record<string, string>, idempotencyKey?: string,
  failure = "Stripe could not prepare the test invoice. Retry to resume the same order.",
) {
  const headers = new Headers({ authorization: "Bearer " + key, "Stripe-Version": "2026-11-18.endive" });
  if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
  const response = await fetch("https://api.stripe.com/v1/" + path, {
    headers, method: fields ? "POST" : "GET", body: fields ? new URLSearchParams(fields) : undefined,
    cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => null);
    const error = result && typeof result === "object" && "error" in result ? result.error : null;
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code : null;
    const message = error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message : null;
    const detail = code && /^[a-z_]{3,60}$/.test(code) ? " (" + code + ")" : "";
    const safeMessage = message
      ? " Stripe says: " + message.slice(0, 300)
        .replace(/https?:\/\/\S+/gi, "[URL]")
        .replace(/\b(?:sk|rk)_(?:test|live)_\S+|\bwhsec_\S+|\bsb_secret_\S+/gi, "[redacted]")
        .replace(/[\r\n\t]+/g, " ") : "";
    const action = path.startsWith("prices/") ? "retrieve the metered price"
      : path.startsWith("checkout/sessions") ? "open subscription Checkout" : "complete the billing request";
    throw new RequestError(502, "Stripe could not " + action + " (HTTP " + response.status + ")" + detail + "." + safeMessage + " " + failure);
  }
  return schema.parse(await response.json());
}

export function authenticStripePayload(body: Uint8Array, header: string, secret: string, now = Date.now()) {
  const fields = header.split(",").map(value => value.trim());
  const stamps = fields.filter(value => value.startsWith("t="));
  if (stamps.length !== 1 || !/^t=\d+$/.test(stamps[0])) return false;
  const timestamp = stamps[0].slice(2);
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return false;
  const digest = createHmac("sha256", secret).update(timestamp + ".").update(body).digest();
  return fields.some(field => /^v1=[0-9a-f]{64}$/i.test(field) &&
    timingSafeEqual(digest, Buffer.from(field.slice(3), "hex")));
}

const stripeEvent = z.object({
  id: identifier("evt"), type: z.string(), livemode: z.boolean(),
  data: z.object({ object: z.unknown() }),
});
const eventInvoice = z.object({
  id: invoiceId, object: z.literal("invoice"), livemode: z.literal(false),
  amount_due: z.number().int().nonnegative(), amount_paid: z.number().int().nonnegative(),
  currency: z.string(), status: z.string(),
});

export async function recordStripeEvent(request: Request) {
  const config = stripeConfig();
  const body = new Uint8Array(await request.arrayBuffer());
  const header = request.headers.get("stripe-signature") ?? "";
  if (!authenticStripePayload(body, header, config.webhookSecret)) throw new RequestError(400, "Invalid Stripe signature.");

  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(body)); }
  catch { throw new RequestError(400, "Invalid Stripe event."); }
  const event = stripeEvent.safeParse(raw);
  if (!event.success || event.data.livemode) throw new RequestError(400, "Invalid test-mode Stripe event.");
  const { id, type, data } = event.data;
  if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(type)) {
    const { syncMeteredSubscription } = await import("./metered-subscription");
    return syncMeteredSubscription(config, data.object);
  }
  if (type === "checkout.session.completed") {
    const completed = z.object({ mode: z.string(), subscription: z.string().nullable().optional() }).safeParse(data.object);
    if (completed.success && completed.data.mode === "subscription") {
      if (!completed.data.subscription?.match(/^sub_[A-Za-z0-9]+$/)) return false;
      const current = await stripeRequest(config.key, "subscriptions/" + completed.data.subscription,
        z.object({ id: z.string(), metadata: z.record(z.string(), z.string()) }));
      const { syncMeteredSubscription } = await import("./metered-subscription");
      return syncMeteredSubscription(config, current);
    }
    const { grantPackFromSession } = await import("./credit-packs");
    return grantPackFromSession(config, data.object);
  }
  if (type === "charge.refunded") {
    const { refundPackFromCharge } = await import("./credit-packs");
    return refundPackFromCharge(config, data.object);
  }
  const status = type === "invoice.paid" ? "paid" : (type === "invoice.payment_failed" || type === "invoice.marked_uncollectible") ? "failed" :
    type === "invoice.voided" ? "canceled" : null;
  if (!status) return false;
  const parsed = eventInvoice.safeParse(data.object);
  if (!parsed.success) throw new RequestError(400, "Invalid Stripe invoice event.");
  const bill = parsed.data;
  if (status === "paid" && (bill.status !== "paid" || bill.amount_paid !== bill.amount_due)) return false;

  const response = await dataRequest(config, "rpc/release_qa_invoice_event", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ p_event: id, p_invoice: bill.id, p_amount: bill.amount_due,
      p_currency: bill.currency, p_status: status }),
  });
  if (!response.ok) throw new RequestError(503, "Payment confirmation is temporarily unavailable.");
  return z.boolean().parse(await response.json());
}
