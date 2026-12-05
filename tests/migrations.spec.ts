import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

test("Postgres migrations freeze accepted reviews and record matching Stripe events once", async () => {
  const db = await PGlite.create();
  const owner = "389abbe3-a7a3-429d-885a-df60b3648626";
  const initialVersion = "c8823e96-eb19-4cc9-82de-8d7768d299b6";
  const nextVersion = "8c4a7435-184a-42e8-9887-e35ba9fd9fc5";
  const snapshot = { id: "demo", scope: { widths: [360, 390] } };
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key);
    `);
    const dir = join(process.cwd(), "supabase", "migrations");
    for (const file of (await readdir(dir)).filter(file => file.endsWith(".sql")).sort()) {
      await db.exec(await readFile(join(dir, file), "utf8"));
    }
    await db.query("insert into auth.users (id) values ($1)", [owner]);
    await db.exec("set role service_role");
    await db.query("insert into public.release_qa_reviews (owner_id, id, version, review) values ($1, 'demo', $2, $3)",
      [owner, initialVersion, JSON.stringify(snapshot)]);

    async function accept(version: string) {
      return (await db.query<{ id: string; scope: unknown }>(
        "select * from public.release_qa_accept($1, 'demo', $2, 'revision', 'retest')", [owner, version])).rows;
    }
    expect(await accept(nextVersion)).toEqual([]);
    const accepted = await accept(initialVersion);
    expect(accepted).toEqual([{ id: expect.any(String), scope: snapshot.scope }]);
    expect(await accept(initialVersion)).toEqual(accepted);
    await db.query("update public.release_qa_reviews set version = $1, review = $2 where id = 'demo'",
      [nextVersion, JSON.stringify({ ...snapshot, scope: { widths: [390] } })]);
    expect(await accept(initialVersion)).toEqual([]);
    expect(await accept(nextVersion)).toEqual(accepted);
    expect((await db.query("select snapshot from public.release_qa_acceptances")).rows).toEqual([{ snapshot }]);
    await expect(db.query("update public.release_qa_acceptances set snapshot = '{}'")).rejects.toThrow(/permission denied/);

    await db.query("insert into public.release_qa_orders (acceptance_id, billing_email, invoice_id) values ($1, 'demo@example.com', 'in_test')",
      [accepted[0].id]);
    await expect(db.query("insert into public.release_qa_orders (acceptance_id, billing_email) values ($1, 'demo@example.com')",
      [accepted[0].id])).rejects.toThrow(/duplicate key/);

    async function event(id: string, status: string, amount = 300, currency = "usd", invoice = "in_test") {
      const result = await db.query<{ updated: boolean }>(
        "select public.release_qa_invoice_event($1, $2, $3, $4, $5) as updated", [id, invoice, amount, currency, status]);
      return result.rows[0].updated;
    }
    expect(await event("wrong-amount", "paid", 301)).toBe(false);
    expect(await event("wrong-currency", "paid", 300, "eur")).toBe(false);
    expect(await event("wrong-invoice", "paid", 300, "usd", "in_other")).toBe(false);
    expect(await event("declined", "failed")).toBe(true);
    expect(await event("valid", "paid")).toBe(true);
    expect(await event("valid", "paid")).toBe(false);
    expect(await event("late-failure", "failed")).toBe(false);
    expect((await db.query("select status, amount, currency from public.release_qa_orders")).rows)
      .toEqual([{ status: "paid", amount: 300, currency: "usd" }]);
    const result = await db.query<{ id: string }>(
      "select public.release_qa_create_workspace($1, 'Localization team')->>'id' as id", [owner]);
    const workspace = result.rows[0].id;
    async function recordUsage(credits: number) {
      return (await db.query(
        "select operation_id, credits from public.release_qa_record_ai_usage($1, $2, $3)",
        [workspace, initialVersion, credits],
      )).rows;
    }
    expect(await recordUsage(2)).toEqual([]);
    await db.query(
      "insert into public.release_qa_metered_accounts values ($1, 'cus_meter', 'sub_meter', true)", [workspace],
    );
    expect(await recordUsage(2)).toEqual([{ operation_id: initialVersion, credits: 2 }]);
    expect(await recordUsage(3)).toEqual([{ operation_id: initialVersion, credits: 2 }]);
    expect((await db.query("select role from public.release_qa_workspace_members where workspace_id = $1 and user_id = $2",
      [workspace, owner])).rows).toEqual([{ role: "owner" }]);
    const project = (await db.query<{ id: string }>(
      "insert into public.release_qa_projects (workspace_id, name) values ($1, 'Asset launch') returning id", [workspace])).rows[0].id;
    const page = (await db.query<{ id: string }>(
      "insert into public.release_qa_pages (workspace_id, project_id, name) values ($1, $2, 'Survey') returning id",
      [workspace, project])).rows[0].id;
    const variant = "insert into public.release_qa_page_variants (workspace_id, project_id, page_id, locale, source_url) values ($1, $2, $3, $4, 'https://example.com/survey')";
    await db.query(variant, [workspace, project, page, "gu"]);
    await db.query(variant, [workspace, project, page, "hi-in"]);
    await expect(db.query(variant, [workspace, project, page, "gu"])).rejects.toThrow(/duplicate key/);
    await expect(db.query(variant, [owner, project, page, "gu"])).rejects.toThrow(/foreign key/);
    await db.exec("set role authenticated");
    await expect(recordUsage(2)).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from public.release_qa_projects")).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from public.release_qa_reviews")).rejects.toThrow(/permission denied/);
    await expect(event("unauthorized", "paid")).rejects.toThrow(/permission denied/);
    await db.exec("set role anon");
    await expect(db.query("select * from public.release_qa_orders")).rejects.toThrow(/permission denied/);
  } finally {
    await db.close();
  }
});
