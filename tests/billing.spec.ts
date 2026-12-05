import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { GET, POST } from "../app/api/acceptances/[id]/invoice/route";
import { POST as webhook } from "../app/api/stripe/webhook/route";

test("resumes an invoice after a lost response and only a matched signed event marks it paid", async () => {
  const acceptanceId = "439f28ee-940b-4501-9024-e79a447aa53c";
  const owner = "8be3e96f-968e-4320-935b-f55dfe5010c8";
  const outsider = "4426dd66-ce61-419e-b495-fe69818662c2";
  const orderId = "f9464c34-0130-464f-a127-2cd07c4b7dba";
  const settings = {
    SUPABASE_URL: "https://storage.example", SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_WEBHOOK_SECRET: "whsec_example",
  };
  const old = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  const path = "http://localhost/api/acceptances/" + acceptanceId + "/invoice";
  const context = { params: Promise.resolve({ id: acceptanceId }) };
  const bill = { id: "in_example", livemode: false, amount_due: 0, currency: "usd",
    status: "draft", hosted_invoice_url: null as string | null };
  let order: Record<string, unknown> | undefined;
  let invoiceAttempts = 0;
  const createdInvoices = new Map<string, string>();
  const stripeKeys = new Set<string>();
  const events = new Set<string>();

  Object.assign(process.env, settings);
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    const headers = new Headers(init?.headers);
    const data = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (target.hostname === "api.stripe.com") {
      expect(headers.get("authorization")).toBe("Bearer " + settings.STRIPE_SECRET_KEY);
      if (init?.method === "POST") stripeKeys.add(headers.get("idempotency-key")!);
      if (target.pathname === "/v1/customers") return Response.json({ id: "cus_example", livemode: false });
      if (target.pathname === "/v1/invoices") {
        invoiceAttempts++;
        const requestKey = headers.get("idempotency-key")!;
        if (!createdInvoices.has(requestKey)) createdInvoices.set(requestKey, bill.id);
        if (invoiceAttempts === 1) return new Response(null, { status: 503 });
        return Response.json(bill);
      }
      if (target.pathname === "/v1/invoiceitems") {
        const form = init?.body as URLSearchParams;
        expect(form.get("amount")).toBe("300");
        expect(form.get("invoice")).toBe(bill.id);
        bill.amount_due = 300;
        return Response.json({ id: "ii_example", livemode: false });
      }
      if (target.pathname.endsWith("/finalize")) {
        bill.status = "open";
        bill.hosted_invoice_url = "https://invoice.stripe.com/i/test";
      }
      return Response.json(bill);
    }
    if (target.pathname === "/auth/v1/user") return Response.json({
      id: headers.get("authorization") === "Bearer owner" ? owner : outsider, email: "demo@example.com",
    });
    if (target.pathname.endsWith("/release_qa_acceptances")) {
      return Response.json(target.searchParams.get("owner_id") === "eq." + owner ? [{ id: acceptanceId }] : []);
    }
    if (target.pathname.endsWith("/rpc/release_qa_invoice_event")) {
      if (!order || data.p_invoice !== order.invoice_id || data.p_amount !== order.amount || data.p_currency !== order.currency || events.has(data.p_event)) {
        return Response.json(false);
      }
      events.add(data.p_event);
      if (order.status === "paid" || order.status === "canceled") return Response.json(false);
      order.status = data.p_status;
      return Response.json(true);
    }
    expect(target.pathname).toBe("/rest/v1/release_qa_orders");
    if (init?.method === "POST") {
      expect(Object.keys(data).sort()).toEqual(["acceptance_id", "billing_email"]);
      order ??= { id: orderId, acceptance_id: acceptanceId, amount: 300, currency: "usd", status: "pending",
        billing_email: data.billing_email, customer_id: null, invoice_id: null, item_id: null, hosted_url: null,
        created_at: new Date().toISOString() };
    }
    if (order && init?.method === "PATCH") Object.assign(order, data);
    return Response.json(order ? [order] : []);
  };

  const invoiceRequest = (method = "POST", token = "owner", body?: string) =>
    new Request(path, { method, headers: { authorization: "Bearer " + token }, body });
  function event(id: string, invoiceId: string, amount: number, currency: string, signed = true, type = "invoice.paid") {
    const body = JSON.stringify({ id, type, livemode: false,
      data: { object: { object: "invoice", id: invoiceId, livemode: false,
        status: type === "invoice.paid" ? "paid" : "open", amount_due: amount,
        amount_paid: type === "invoice.paid" ? amount : 0, currency } } });
    const time = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", settings.STRIPE_WEBHOOK_SECRET).update(time + "." + body).digest("hex");
    return new Request("http://localhost/api/stripe/webhook", { method: "POST", body,
      headers: signed ? { "stripe-signature": "t=" + time + ",v1=" + signature } : {} });
  }
  try {
    expect((await POST(invoiceRequest("POST", "owner", '{"amount":1}'), context)).status).toBe(400);
    expect((await POST(invoiceRequest("POST", "outsider"), context)).status).toBe(404);
    expect((await POST(invoiceRequest(), context)).status).toBe(502);
    const pending = await (await POST(invoiceRequest(), context)).json();
    expect(pending).toMatchObject({ id: orderId, amount: 300, status: "pending", invoiceId: "in_example" });
    expect(await (await POST(invoiceRequest(), context)).json()).toEqual(pending);
    expect(invoiceAttempts).toBe(2);
    expect(createdInvoices.size).toBe(1);
    expect([...stripeKeys].sort()).toEqual(["customer", "finalize", "invoice", "item"].map(step => "release-qa:" + orderId + ":" + step));

    expect((await webhook(event("evt_unsigned", bill.id, 300, "usd", false))).status).toBe(400);
    for (const request of [event("evt_amount", bill.id, 301, "usd"), event("evt_currency", bill.id, 300, "eur"),
      event("evt_unrelated", "in_other", 300, "usd")]) {
      expect(await (await webhook(request)).json()).toEqual({ received: true, updated: false });
    }
    expect(await (await webhook(event("evt_failed", bill.id, 300, "usd", true, "invoice.payment_failed"))).json())
      .toEqual({ received: true, updated: true });
    expect(await (await GET(invoiceRequest("GET"), context)).json()).toMatchObject({ status: "failed" });
    expect(await (await webhook(event("evt_paid", bill.id, 300, "usd"))).json()).toEqual({ received: true, updated: true });
    expect(await (await webhook(event("evt_paid", bill.id, 300, "usd"))).json()).toEqual({ received: true, updated: false });
    expect(await (await GET(invoiceRequest("GET"), context)).json()).toMatchObject({ status: "paid" });
    expect((await GET(invoiceRequest("GET", "outsider"), context)).status).toBe(404);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
