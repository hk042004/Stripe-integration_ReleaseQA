import { z } from "zod";
import { dataRequest, ownerSession, RequestError, type OwnerSession } from "./supabase";
import { customerId, hostedUrl, invoice, invoiceId, itemId, stripeConfig, stripeRequest } from "./stripe";

const orderSchema = z.object({
  id: z.uuid(), acceptance_id: z.uuid(), amount: z.literal(300), currency: z.literal("usd"),
  status: z.enum(["pending", "paid", "failed", "canceled"]), billing_email: z.email(),
  customer_id: customerId.nullable(), invoice_id: invoiceId.nullable(), item_id: itemId.nullable(),
  hosted_url: hostedUrl.nullable(), created_at: z.iso.datetime({ offset: true }),
});
type Order = z.infer<typeof orderSchema>;
type Checkpoint = Partial<Pick<Order, "customer_id" | "invoice_id" | "item_id" | "hosted_url">>;
const rows = z.array(orderSchema).max(1);

export type InvoiceContext = { params: Promise<{ id: string }> };

function orderPath(acceptanceId: string) {
  return "release_qa_orders?acceptance_id=eq." + acceptanceId;
}

async function orderRequest(session: OwnerSession, path: string, init?: RequestInit) {
  const response = await dataRequest(session, path, init);
  if (!response.ok) throw new RequestError(503, "Invoice storage is temporarily unavailable.");
  return rows.parse(await response.json())[0] ?? null;
}

export async function invoiceContext(request: Request, { params }: InvoiceContext) {
  const config = stripeConfig();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new RequestError(400, "Invalid acceptance ID.");
  const session = await ownerSession(request);
  const response = await dataRequest(session, "release_qa_acceptances?" + new URLSearchParams({
    select: "id", owner_id: "eq." + session.ownerId, id: "eq." + id,
  }));
  if (!response.ok) throw new RequestError(503, "Review acceptance is temporarily unavailable.");
  const acceptance = z.array(z.object({ id: z.uuid() })).max(1).parse(await response.json())[0];
  if (!acceptance) throw new RequestError(404, "Accepted review not found.");
  return { id: acceptance.id, session, key: config.key };
}

export function publicOrder(order: Order) {
  return { id: order.id, acceptedReviewId: order.acceptance_id, amount: order.amount, currency: order.currency,
    status: order.status, invoiceId: order.invoice_id, hostedUrl: order.hosted_url };
}

export async function readOrder(session: OwnerSession, id: string) {
  return orderRequest(session, orderPath(id));
}

export async function prepareOrder(session: OwnerSession, id: string, key: string) {
  let order = await readOrder(session, id);
  if (!order) {
    if (!session.email) throw new RequestError(409, "A signed-in account with an email is required for invoicing.");
    await orderRequest(session, "release_qa_orders?on_conflict=acceptance_id", {
      method: "POST",
      headers: { "content-type": "application/json", prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ acceptance_id: id, billing_email: session.email }),
    });
    order = await readOrder(session, id);
  }
  if (!order) throw new RequestError(503, "Invoice storage is temporarily unavailable.");
  if (order.hosted_url || order.status === "canceled" || order.status === "paid") return order;

  const orderId = order.id;
  const stepKey = (step: string) => "release-qa:" + orderId + ":" + step;
  // Stripe may prune idempotency keys after 24 hours. A known invoice can still be read.
  const canRetryCreates = Date.now() - Date.parse(order.created_at) < 23 * 60 * 60 * 1000;
  function requireRetryWindow() {
    if (!canRetryCreates) throw new RequestError(409, "An unfinished test invoice requires sandbox reconciliation.");
  }
  async function checkpoint(fields: Checkpoint) {
    const saved = await orderRequest(session, orderPath(id), {
      method: "PATCH", headers: { "content-type": "application/json", prefer: "return=representation" },
      body: JSON.stringify(fields),
    });
    if (!saved) throw new RequestError(503, "Invoice progress could not be saved.");
    return saved;
  }

  if (!order.customer_id) {
    requireRetryWindow();
    const customer = await stripeRequest(key, "customers", z.object({ id: customerId, livemode: z.literal(false) }),
      { email: order.billing_email }, stepKey("customer"));
    order = await checkpoint({ customer_id: customer.id });
  }
  if (!order.invoice_id) {
    requireRetryWindow();
    const created = await stripeRequest(key, "invoices", invoice, {
      customer: order.customer_id!, currency: order.currency, collection_method: "send_invoice", days_until_due: "7",
      auto_advance: "false", pending_invoice_items_behavior: "exclude",
      "automatic_tax[enabled]": "false", "metadata[release_qa_order]": orderId,
    }, stepKey("invoice"));
    order = await checkpoint({ invoice_id: created.id });
  }
  const stripeId = order.invoice_id!;
  if (!order.item_id) {
    requireRetryWindow();
    const item = await stripeRequest(key, "invoiceitems", z.object({ id: itemId, livemode: z.literal(false) }), {
      customer: order.customer_id!, invoice: stripeId, amount: String(order.amount), currency: order.currency,
      description: "Release QA accepted review", discountable: "false",
    }, stepKey("item"));
    order = await checkpoint({ item_id: item.id });
  }

  let bill = await stripeRequest(key, "invoices/" + stripeId, invoice);
  if (bill.id !== stripeId || bill.amount_due !== order.amount || bill.currency !== order.currency) {
    throw new RequestError(409, "The Stripe invoice differs from the server quote.");
  }
  if (bill.status === "draft") {
    requireRetryWindow();
    bill = await stripeRequest(key, "invoices/" + stripeId + "/finalize", invoice,
      { auto_advance: "false" }, stepKey("finalize"));
  }
  if (bill.id !== stripeId || bill.amount_due !== order.amount || bill.currency !== order.currency || !bill.hosted_invoice_url) {
    throw new RequestError(502, "The finalized Stripe invoice is unavailable.");
  }
  return checkpoint({ hosted_url: bill.hosted_invoice_url });
}
