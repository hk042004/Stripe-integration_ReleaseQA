# Release QA

Release QA demonstrates an agency QA handoff for the bundled Gujarati Asset Survey. The browser measures the original and the corrected copy at the selected viewport widths and exports the evidence.

## Run locally

Use Node.js 24 and pnpm 11.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm build
pnpm exec playwright install chromium
pnpm test
```

Open http://localhost:3000 for development. After building, use `pnpm start` to serve the production build. Playwright starts its own development server on port 3010. Set `PLAYWRIGHT_CHANNEL=msedge` to use an installed Microsoft Edge instead of downloading Chromium.

## File map

- `app/page.tsx` owns scope, review progression, and export eligibility.
- `app/workspace.tsx` renders the findings inspector, sandboxed previews, and per-width evidence.
- `lib/contract.ts` defines review records and verification. `lib/fixture.ts` adapts the supplied survey and correction recipes. `lib/survey.ts` contains the shipped survey. The Noto Sans Gujarati subset and its SIL Open Font License are embedded in the fixture and HTML exports for offline use.
- `lib/measurement.ts` measures browser layout with scripts disabled after fonts load. `lib/patch.ts` generates CSS without changing the original markup.
- `lib/repository.ts` provides versioned browser persistence. `lib/export.ts` generates downloads. `tests/review.spec.ts` exercises the browser flow.

## Data contract

A review can also store human language cases. Each case records a language code, title, expected wording, instructions, and review status. Use the same form for Gujarati and other locales. Changing the language, wording, or instructions returns the case to human review. The handoff includes these cases alongside the measured layout results.

A workflow contains named screen states. A scope identifies a state, locale, viewport widths, and rule IDs. A run freezes its scope, the fixture revision, and the rule version. Example result for a failed check with illustrative measurements:

```json
{
  "id": "run-1",
  "label": "Original scan 1",
  "scope": { "stateId": "review", "locale": "gu", "widths": [360], "rules": ["clipping"] },
  "fixtureRevision": "survey-2",
  "ruleVersion": "layout-1",
  "results": [
    { "rule": "clipping", "width": 360, "status": "fail", "measured": 228, "allowed": 150, "selector": ".survey-cta" }
  ]
}
```

Rule status is `pass`, `fail`, or `unavailable`. Findings refer to the run and contain evidence, a selector, severity, instructions, and candidate fix IDs. Revisions store selected fix IDs and a link to the previous copy. Retests reference the original run and revision. Undo restores the previous copy and keeps its prior evidence in history. A corrected export requires a current retest with one consistent pass for every width and rule in the current scope. Grammar remains a separate human review.

The payment contract models an accepted review against a frozen scope, revision, and retest. Payment order statuses are `pending`, `paid`, `failed`, and `canceled`. Review acceptance, payment, and release approval are separate.

## 90-second demo

| Time | Action |
| --- | --- |
| 0–15s | Open **Try Gujarati Asset Survey** and run both rules across all four widths. |
| 15–35s | Open the clipping finding and point out the measured and allowed label widths at 360px. |
| 35–55s | Preview **Wrap label** and **Full-width mobile CTA**. Compare each with the original at the same width. |
| 55–75s | Select **Wrap label**, apply it to a copy, and retest. Show the original and corrected results for four widths. |
| 75–90s | Switch to **Present** for the before-and-after, then download **Full handoff** and show that grammar still needs human review. |

## Deployment and billing

Sign in from the home screen to create a workspace and project. The UI uses `/api/workspaces` and `/api/workspaces/{id}/projects` to create and list records. The migration also stores logical pages and locale/state variants under their project. Page intake and automated measurement of those variants still need to be connected to the workspace UI.

The browser demo can be deployed as a Next.js project on Vercel without a browser worker or environment variables. Set the project root to this directory and verify the deployed sample in a fresh browser.

The shared-review API stores the bundled survey's runs, revisions, and retests in Supabase. Apply all migrations in order from `supabase/migrations/` and set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` as server environment variables. Use an access token from the same Supabase Auth project with `GET /api/reviews/{id}` and `PUT /api/reviews/{id}`. Send `If-None-Match: *` to create a review. Send the returned ETag in `If-Match` to save changes. A stale write returns 412. The bundled browser demo continues to use local storage.

For a shared review, use GET /api/reviews/{id}/export?format=md, html, or full for server-generated downloads. Corrected formats require a passing retest. POST /api/reviews/{id}/accept with the current If-Match ETag to freeze the verified review. Repeated acceptance of the same revision and retest returns the same record. To enable workspace sign-in, configure email/password authentication in Supabase Auth and allow the deployed app URL as an authentication redirect. Users can create an account, confirm their email, sign in, and reset a password. In the app, sign in, save the verified review to the shared workspace, accept it, and create a test invoice. Use Refresh payment status after paying in the Stripe test tab. These actions are also available through the API.

To exercise the API in an organizer-owned Stripe sandbox, set the server-only `STRIPE_SECRET_KEY` to a test key and `STRIPE_WEBHOOK_SECRET` to the signing secret. Subscribe the webhook at `/api/stripe/webhook` to `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, and `invoice.marked_uncollectible`.

With the same owner access token used for acceptance, send an empty POST to `/api/acceptances/{id}/invoice`. The server supplies the USD 3 quote and returns a Stripe Hosted Invoice Page URL. Repeat the POST to resume the same order after a transient failure. Use GET on the same endpoint to read the payment status. After paying with a Stripe test card, verify the server returns `paid` following the signed webhook. Show that server status during the payment portion of the demo when sandbox access is available.

No deployment URL or live sandbox payment has been verified.

[Next.js App Router](https://nextjs.org/docs/app) · [Playwright installation](https://playwright.dev/docs/intro) · [Supabase Auth](https://supabase.com/docs/guides/auth/quickstarts/nextjs) · [Stripe Hosted Invoice Page](https://docs.stripe.com/invoicing/hosted-invoice-page) · [Stripe webhooks](https://docs.stripe.com/webhooks) · [Vercel environment variables](https://vercel.com/docs/environment-variables)

## Verification

The production build and Chromium tests cover actual clipping at 360px, a clean desktop width, both fixes across all four widths, copy preservation, Undo, scope changes, all three downloads, opening the handoff preview offline, Present mode, mobile scrolling, and saved-review recovery. API tests exercise review ownership, stale writes, acceptance, and Stripe billing with simulated service responses.

The recovery tests also exercise a finding without an automated fix, unavailable measurements excluded from the pass count, and a forced scan failure followed by a keyboard-operated retry.

A PGlite test applies the migrations to a local Postgres engine. It verifies frozen snapshots, one order per acceptance, amount and currency matching, webhook replay handling, workspace ownership, and database constraints on localized pages. Supabase hosting, Stripe sandbox, and Vercel deployment still require access to the organizer's projects.

