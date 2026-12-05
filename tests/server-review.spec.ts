import { expect, test } from "@playwright/test";
import { GET, PUT } from "../app/api/reviews/[id]/route";
import { POST as accept } from "../app/api/reviews/[id]/accept/route";
import { GET as exportReview } from "../app/api/reviews/[id]/export/route";
import { defaults, fixtureRevision, fixtureTarget } from "../lib/fixture";
import { ruleVersion, type Review } from "../lib/contract";

const url = "http://localhost/api/reviews/demo";
const context = { params: Promise.resolve({ id: "demo" }) };
const ownerA = "be990f7f-9520-427c-8cc2-28e18e67d188";
const ownerB = "6ea8bfd7-6360-44c5-a49e-221db73c6eb1";
const review: Review = { id: "demo", version: 1, scope: defaults, runs: [], revisions: [], retests: [] };

test("owner-scoped review writes reject stale versions and isolate two owners", async () => {
  const settings = {
    SUPABASE_URL: "https://storage.example",
    SUPABASE_PUBLISHABLE_KEY: "test-publishable",
    SUPABASE_SECRET_KEY: "sb_secret_test",
  };
  const previous = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  const realFetch = globalThis.fetch;
  const saved = new Map<string, { owner_id: string; id: string; version: string; review: typeof review }>();
  const acceptances = new Map<string, { id: string; scope: typeof defaults; snapshot: Review }>();
  Object.assign(process.env, settings);
  globalThis.fetch = async (input, options) => {
    const target = new URL(String(input));
    const headers = new Headers(options?.headers);
    if (target.pathname === "/auth/v1/user") {
      expect(headers.get("apikey")).toBe(settings.SUPABASE_PUBLISHABLE_KEY);
      const token = headers.get("authorization");
      return token === "Bearer user-a" ? Response.json({ id: ownerA }) :
        token === "Bearer user-b" ? Response.json({ id: ownerB }) : new Response(null, { status: 401 });
    }
    if (target.pathname === "/rest/v1/rpc/release_qa_accept") {
      const args = JSON.parse(String(options?.body));
      const row = saved.get(args.p_owner + "/" + args.p_review);
      if (!row || row.version !== args.p_version) return Response.json([]);
      const key = row.owner_id + "/" + row.id + "/" + args.p_revision + "/" + args.p_retest;
      let record = acceptances.get(key);
      if (!record) {
        record = { id: crypto.randomUUID(), scope: row.review.scope, snapshot: structuredClone(row.review) };
        acceptances.set(key, record);
      }
      return Response.json([{ id: record.id, scope: record.scope }]);
    }
    expect(target.pathname).toBe("/rest/v1/release_qa_reviews");
    expect(headers.get("apikey")).toBe(settings.SUPABASE_SECRET_KEY);
    if (options?.method === "POST") {
      const row = JSON.parse(String(options.body));
      const key = row.owner_id + "/" + row.id;
      if (saved.has(key)) return new Response(null, { status: 409 });
      saved.set(key, row);
      return Response.json([row], { status: 201 });
    }
    const owner = target.searchParams.get("owner_id")?.replace(/^eq\./, "");
    const id = target.searchParams.get("id")?.replace(/^eq\./, "");
    const row = saved.get(owner + "/" + id);
    if (!row) return Response.json([]);
    if (options?.method === "PATCH") {
      if (target.searchParams.get("version") !== "eq." + row.version) return Response.json([]);
      Object.assign(row, JSON.parse(String(options.body)));
    }
    return Response.json([row]);
  };

  function request(token: string, method = "GET", headers: Record<string, string> = {}, body = review) {
    return new Request(url, { method, headers: { authorization: "Bearer " + token, ...headers },
      body: method === "PUT" ? JSON.stringify(body) : undefined });
  }

  try {
    expect((await GET(request("invalid"), context)).status).toBe(401);
    expect((await PUT(request("user-a", "PUT"), context)).status).toBe(428);
    expect((await PUT(request("user-a", "PUT", { "if-none-match": "*" }, { ...review, id: "other" }), context)).status).toBe(400);
    const first = await PUT(request("user-a", "PUT", { "if-none-match": "*" }), context);
    expect(first.status).toBe(201);
    const etag = first.headers.get("etag")!;
    expect((await GET(request("user-a"), context)).headers.get("etag")).toBe(etag);
    expect((await GET(request("user-b"), context)).status).toBe(404);
    expect((await PUT(request("user-b", "PUT", { "if-match": etag }), context)).status).toBe(412);
    expect((await PUT(request("user-b", "PUT", { "if-none-match": "*" }), context)).status).toBe(201);
    expect((await PUT(request("user-a", "PUT", { "if-none-match": "*" }), context)).status).toBe(412);
    const updated = await PUT(request("user-a", "PUT", { "if-match": etag }), context);
    expect(updated.status).toBe(200);
    const nextEtag = updated.headers.get("etag")!;
    expect((await accept(request("user-a", "POST", { "if-match": nextEtag }), context)).status).toBe(409);

    function exportRequest(token: string, format: string) {
      return new Request(url + "/export?format=" + format, { headers: { authorization: "Bearer " + token } });
    }

    const run: Review["runs"][number] = {
      id: "original", label: "Original scan", fixtureRevision, ruleVersion, scope: defaults,
      results: defaults.widths.flatMap(width => defaults.rules.map(rule => ({
        rule, width, status: "pass" as const, allowed: width, measured: width, selector: fixtureTarget(rule),
      }))),
    };
    const scanned = await PUT(request("user-a", "PUT", { "if-match": nextEtag }, { ...review, runs: [run] }), context);
    expect((await exportReview(exportRequest("user-a", "md"), context)).status).toBe(200);
    expect((await exportReview(exportRequest("user-a", "html"), context)).status).toBe(409);
    const completed = { ...review, runs: [run], revisions: [{ id: "revision", fixIds: ["wrap"] }],
      retests: [{ ...run, id: "retest", label: "Retest", revisionId: "revision", originalRunId: run.id }] };
    const savedCompleted = await PUT(request("user-a", "PUT", { "if-match": scanned.headers.get("etag")! }, completed), context);
    expect(savedCompleted.status).toBe(200);
    const acceptanceHeaders = { "if-match": savedCompleted.headers.get("etag")! };
    const accepted = await accept(request("user-a", "POST", acceptanceHeaders), context);
    expect(accepted.status).toBe(200);
    const record = await accepted.json();
    expect(record).toMatchObject({ reviewId: "demo", revisionId: "revision", retestId: "retest", scope: defaults });
    expect(await (await accept(request("user-a", "POST", acceptanceHeaders), context)).json()).toEqual(record);
    expect((await accept(request("user-b", "POST", acceptanceHeaders), context)).status).toBe(412);
    const handoff = await exportReview(exportRequest("user-a", "full"), context);
    expect(handoff.headers.get("content-disposition")).toContain("attachment");
    expect(await handoff.text()).toContain("Objective checks passed");
    expect((await exportReview(exportRequest("user-b", "full"), context)).status).toBe(409);
    const next = await PUT(request("user-a", "PUT", acceptanceHeaders), context);
    expect(next.status).toBe(200);
    expect([...acceptances.values()][0].snapshot).toEqual(completed);
    expect(updated.headers.get("etag")).not.toBe(etag);
    expect((await PUT(request("user-a", "PUT", { "if-match": etag }), context)).status).toBe(412);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
