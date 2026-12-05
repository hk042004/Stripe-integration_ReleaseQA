import { expect, test } from "@playwright/test";
import { acceptGrammarResult } from "../lib/credit-contract";
import { freshCheckoutExpiry } from "../lib/server/metered-subscription";
import { POST } from "../app/api/workspaces/[id]/ai/grammar/route";
import { POST as subscribe } from "../app/api/workspaces/[id]/subscription/route";

const workspaceId = "209d75d8-ab9f-4c7a-9213-12de65c0033e";
const owner = "8be3e96f-968e-4320-935b-f55dfe5010c8";
const operationId = "6f1d1c0a-6c2e-4a3b-9d11-6c2e4a3b9d11";
const grammarCase = {
  id: "case-1", locale: "gu", title: "Submit", copy: "મોકલો", guidance: "Keep the action label natural.",
};

test("checkout expiry stays inside Stripe's allowed window", () => {
  const now = Date.parse("2026-12-05T12:00:00.000Z");
  expect(freshCheckoutExpiry("2026-12-05T11:00:00.000Z", now)).toBe(Math.floor(Date.parse("2026-12-05T11:00:00.000Z") / 1000) + 7200);
  expect(freshCheckoutExpiry("2026-12-05T08:00:00.000Z", now)).toBeNull();
});

test("a clear grammar suggestion keeps the source wording", () => {
  const result = acceptGrammarResult([grammarCase], {
    summary: "The label is natural.",
    cases: [{ id: "case-1", assessment: "clear", notes: "Natural.", suggestion: "changed" }],
  });
  expect(result.cases[0].suggestion).toBe(grammarCase.copy);
  expect(() => acceptGrammarResult([grammarCase], { summary: "Missing.", cases: [] })).toThrow(/usable/);
});

test("a grammar review is billed once and a replay does not call the model again", async () => {
  const settings = {
    SUPABASE_URL: "https://storage.example", SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test", GEMINI_API_KEY: "AIzaSyDUMMYKEY0123456789",
  };
  const old = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  let geminiCalls = 0;
  let begins = 0;
  const context = { params: Promise.resolve({ id: workspaceId }) };
  const requestBody = JSON.stringify({ operationId, cases: [grammarCase] });
  Object.assign(process.env, settings);
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (target.hostname === "generativelanguage.googleapis.com") {
      geminiCalls += 1;
      expect(target.search).toBe("");
      expect(headers.get("x-goog-api-key")).toBe(settings.GEMINI_API_KEY);
      expect(target.pathname).toContain("gemini-3.5-flash-lite");
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        summary: "The label is natural.",
        cases: [{ id: "case-1", assessment: "clear", notes: "Natural.", suggestion: "changed" }],
      }) }] } }] });
    }
    if (target.pathname === "/auth/v1/user") return Response.json({ id: owner, email: "demo@example.com" });
    if (target.pathname.endsWith("/release_qa_workspace_members")) return Response.json([{
      workspace_id: workspaceId, role: "owner", workspace: { id: workspaceId, name: "QA" },
    }]);
    if (target.pathname.endsWith("/rpc/release_qa_begin_ai_operation")) {
      begins += 1;
      const data = JSON.parse(String(init?.body));
      expect(data.p_cost).toBe(1);
      expect(data.p_kind).toBe("grammar_review");
      if (begins === 1) return Response.json({
        operation_id: operationId, status: "running", credit_cost: 1, billing_path: "prepaid",
        billing_status: "reserved", result: null, error: null, claimed: true,
      });
      return Response.json({
        operation_id: operationId, status: "succeeded", credit_cost: 1, billing_path: "prepaid",
        billing_status: "settled", error: null, claimed: false,
        result: { summary: "The label is natural.", cases: [{ id: "case-1", assessment: "clear", notes: "Natural.", suggestion: grammarCase.copy }] },
      });
    }
    if (target.pathname.endsWith("/rpc/release_qa_commit_ai_operation")) {
      const data = JSON.parse(String(init?.body));
      expect(data.p_result.cases[0].suggestion).toBe(grammarCase.copy);
      return Response.json({
        operation_id: operationId, status: "succeeded", credit_cost: 1, billing_path: "prepaid",
        billing_status: "settled", error: null, claimed: false, result: data.p_result,
      });
    }
    return Response.json({ error: "unexpected " + target.pathname }, { status: 500 });
  };
  try {
    const first = await POST(new Request("http://localhost/api/workspaces/" + workspaceId + "/ai/grammar", {
      method: "POST", headers: { authorization: "Bearer owner" }, body: requestBody,
    }), context);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: "succeeded", creditCost: 1, billingPath: "prepaid", billingStatus: "settled" });
    const second = await POST(new Request("http://localhost/api/workspaces/" + workspaceId + "/ai/grammar", {
      method: "POST", headers: { authorization: "Bearer owner" }, body: requestBody,
    }), context);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ status: "succeeded", creditCost: 1 });
    expect(geminiCalls).toBe(1);
    expect(begins).toBe(2);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a failed grammar review releases the reservation and a replay does not call the model", async () => {
  const settings = {
    SUPABASE_URL: "https://storage.example", SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test", GEMINI_API_KEY: "AIzaSyDUMMYKEY0123456789",
  };
  const old = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  let geminiCalls = 0;
  let failures = 0;
  let begins = 0;
  const context = { params: Promise.resolve({ id: workspaceId }) };
  Object.assign(process.env, settings);
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    if (target.hostname === "generativelanguage.googleapis.com") {
      geminiCalls += 1;
      return new Response("unavailable", { status: 503 });
    }
    if (target.pathname === "/auth/v1/user") return Response.json({ id: owner });
    if (target.pathname.endsWith("/release_qa_workspace_members")) return Response.json([{
      workspace_id: workspaceId, role: "reviewer", workspace: { id: workspaceId, name: "QA" },
    }]);
    if (target.pathname.endsWith("/rpc/release_qa_begin_ai_operation")) {
      begins += 1;
      if (begins === 1) return Response.json({
        operation_id: operationId, status: "running", credit_cost: 1, billing_path: "prepaid",
        billing_status: "reserved", result: null, error: null, claimed: true,
      });
      return Response.json({
        operation_id: operationId, status: "failed", credit_cost: 0, billing_path: "prepaid",
        billing_status: "not_billable", result: null, error: "The AI review did not respond. Run it again as a new review.", claimed: false,
      });
    }
    if (target.pathname.endsWith("/rpc/release_qa_fail_ai_operation")) {
      failures += 1;
      return Response.json({
        operation_id: operationId, status: "failed", credit_cost: 0, billing_path: "prepaid",
        billing_status: "not_billable", result: null, error: "The AI review did not respond. Run it again as a new review.", claimed: false,
      });
    }
    return Response.json({ error: "unexpected " + target.pathname }, { status: 500 });
  };
  const body = JSON.stringify({ operationId, cases: [grammarCase] });
  const call = () => POST(new Request("http://localhost/api", {
    method: "POST", headers: { authorization: "Bearer owner" }, body,
  }), context);
  try {
    const failed = await call();
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({ status: "failed", creditCost: 0, billingStatus: "not_billable" });
    const replay = await call();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ status: "failed", creditCost: 0 });
    expect(geminiCalls).toBe(1);
    expect(failures).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("grammar review is refused before the model when the workspace cannot pay", async () => {
  const settings = {
    SUPABASE_URL: "https://storage.example", SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test", GEMINI_API_KEY: "AIzaSyDUMMYKEY0123456789",
  };
  const old = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  let geminiCalls = 0;
  Object.assign(process.env, settings);
  globalThis.fetch = async (input) => {
    const target = new URL(String(input));
    if (target.hostname === "generativelanguage.googleapis.com") {
      geminiCalls += 1;
      return new Response(null, { status: 500 });
    }
    if (target.pathname === "/auth/v1/user") return Response.json({ id: owner });
    if (target.pathname.endsWith("/release_qa_workspace_members")) return Response.json([{
      workspace_id: workspaceId, role: "owner", workspace: { id: workspaceId, name: "QA" },
    }]);
    if (target.pathname.endsWith("/rpc/release_qa_begin_ai_operation")) {
      return Response.json({ message: "insufficient_credits", code: "P0001" }, { status: 400 });
    }
    return Response.json({ error: "unexpected " + target.pathname }, { status: 500 });
  };
  try {
    const response = await POST(new Request("http://localhost/api", {
      method: "POST", headers: { authorization: "Bearer owner" },
      body: JSON.stringify({ operationId, cases: [grammarCase] }),
    }), { params: Promise.resolve({ id: workspaceId }) });
    expect(response.status).toBe(402);
    expect(geminiCalls).toBe(0);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a canceled subscription can open checkout again and a past-due subscription cannot", async () => {
  const settings = {
    SUPABASE_URL: "https://storage.example", SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_WEBHOOK_SECRET: "whsec_example",
    STRIPE_METERED_PRICE_ID: "price_meter", APP_ORIGIN: "https://release-qa.example",
  };
  const old = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  let stripePosts = 0;
  let account = { active: true, subscription_status: "active", stripe_subscription_id: "sub_previous" };
  let checkoutId: string | null = null;
  let checkoutComplete = false;
  const createdAt = new Date().toISOString();
  const attemptId = "11111111-1111-4111-8111-111111111111";
  Object.assign(process.env, settings);
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (target.hostname === "api.stripe.com") {
      expect(headers.get("authorization")).toBe("Bearer " + settings.STRIPE_SECRET_KEY);
      expect(headers.get("stripe-version")).toBe("2026-11-18.endive");
      if (target.pathname === "/v1/prices/price_meter") return Response.json({
        livemode: false, active: true, recurring: { usage_type: "metered", meter: "mtr_test" },
      });
      if (target.pathname === "/v1/checkout/sessions/cs_test_new") return Response.json({
        id: "cs_test_new", livemode: false, status: checkoutComplete ? "complete" : "open",
        url: checkoutComplete ? null : "https://checkout.stripe.com/c/pay/cs_test_new",
        subscription: checkoutComplete ? "sub_new" : null,
      });
      if (target.pathname === "/v1/subscriptions/sub_new") return Response.json({
        id: "sub_new", customer: "cus_new", livemode: false, status: "active",
        metadata: { release_qa_workspace: workspaceId, release_qa_attempt: attemptId, release_qa_price: "price_meter" },
        items: { data: [{ price: { id: "price_meter" } }] },
      });
      if (target.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
        stripePosts += 1;
        const form = init.body as URLSearchParams;
        expect(form.has("payment_method_types[0]")).toBe(false);
        expect(headers.get("idempotency-key")).toBe("release-qa-metered-v2-" + attemptId);
        const expires = Number(form.get("expires_at"));
        expect(expires).toBeGreaterThan(Math.floor(Date.now() / 1000) + 30 * 60);
        return Response.json({ id: "cs_test_new", livemode: false, status: "open", url: "https://checkout.stripe.com/c/pay/cs_test_new" });
      }
      return Response.json({ error: "unexpected stripe " + target.pathname }, { status: 500 });
    }
    if (target.pathname === "/auth/v1/user") return Response.json({ id: owner });
    if (target.pathname.endsWith("/release_qa_workspace_members")) return Response.json([{
      workspace_id: workspaceId, role: "owner", workspace: { id: workspaceId, name: "QA" },
    }]);
    if (target.pathname.endsWith("/release_qa_metered_accounts")) {
      if (init?.method === "POST") {
        account = { active: true, subscription_status: "active", stripe_subscription_id: "sub_new" };
        return Response.json([{ stripe_subscription_id: "sub_new" }]);
      }
      return Response.json([account]);
    }
    if (target.pathname.endsWith("/release_qa_metered_checkout")) {
      if (init?.method === "PATCH") {
        checkoutId = "cs_test_new";
        return Response.json([{ attempt_id: attemptId, checkout_id: checkoutId, created_at: createdAt }]);
      }
      if (init?.method === "POST") return Response.json([]);
      return Response.json([{ attempt_id: attemptId, checkout_id: checkoutId, created_at: createdAt }]);
    }
    return Response.json({ error: "unexpected " + target.pathname }, { status: 500 });
  };
  const call = () => subscribe(new Request("http://localhost/api/workspaces/" + workspaceId + "/subscription", {
    method: "POST", headers: { authorization: "Bearer owner" },
  }), { params: Promise.resolve({ id: workspaceId }) });
  try {
    expect(await (await call()).json()).toMatchObject({ status: "active", url: null });
    expect(stripePosts).toBe(0);
    account = { active: false, subscription_status: "past_due", stripe_subscription_id: "sub_previous" };
    expect(await (await call()).json()).toMatchObject({ status: "inactive", subscriptionStatus: "past_due" });
    expect(stripePosts).toBe(0);
    account = { active: false, subscription_status: "canceled", stripe_subscription_id: "sub_previous" };
    expect(await (await call()).json()).toMatchObject({ status: "open", url: "https://checkout.stripe.com/c/pay/cs_test_new" });
    expect(stripePosts).toBe(1);
    checkoutComplete = true;
    expect(await (await call()).json()).toMatchObject({ status: "active", subscriptionStatus: "active" });
    expect(account.stripe_subscription_id).toBe("sub_new");
    expect(stripePosts).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
