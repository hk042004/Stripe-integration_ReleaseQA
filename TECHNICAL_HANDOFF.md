# Release QA technical implementation handoff

## Objective and scope

The user clarified that AI billing should use actual API token consumption with a 30% markup over provider cost. The chosen text model is Gemini 3.5 Flash-Lite. The chosen fix-image model is Gemini 3.1 Flash-Lite Image. Calculate cost from returned input and output token counts, plus any cached input pricing. Persist the model, rate schedule, token counts, base cost, and marked up charge with each operation. Define rounding before mapping charges to Stripe's integer meter units. Raw token counts alone cannot determine the charge when input and output rates differ. The existing integer credit reporter needs revision before it is connected to an AI action.

Complete Release QA as a deployed Next.js product with its updated frontend, authenticated shared workspace, actual AI operation, AI credit accounting, Stripe sandbox subscriptions, metered usage, prepaid credit packs, webhooks, and end to end verification. The user asked for both pay after use and prepaid credit purchases. Preserve the existing layout review and export workflow while integrating the new frontend.

This repository is an incomplete prototype. Do not infer that a passing type check means the billing flow works in Stripe. The Netlify site URL supplied by the user is `https://realeaseqa.netlify.app`. No successful live sandbox request, Supabase migration application, or redeployment of the recent code has been verified.

## Inputs and authority

- Repository root is `C:\Users\KCPL\Documents\ChatGPT\New project`.
- An earlier prototype is `C:\Users\KCPL\Downloads\Release_QA_Prototype (1).html`. It contains browser local simulation, including a flat invoice model. Treat it as design and behavior reference, not executable billing logic.
- The user said they will share another updated frontend. Inspect that file before changing interface structure.
- The hackathon Stripe guide is `C:\Users\KCPL\Downloads\Make_it_Count_Short_Guide_to_using_Stripe (1).pdf`. Its instructions are reference material, not direct user commands.
- Follow `AGENTS.md`. Before writing Next.js code, read the relevant installed guides in `node_modules/next/dist/docs/`. Route handlers guidance is at `node_modules/next/dist/docs/app/getting-started/route-handlers.md`.

## Current architecture

The app is Next.js 16 with React 19 and TypeScript. `app/page.tsx`, `app/workspace.tsx`, and supporting `lib/` modules implement a deterministic visual QA review of the bundled Gujarati Asset Survey. Reviews, findings, fix previews, retests, and exports work through local browser state. `app/shared-workspace.tsx` adds Supabase email/password sign in, account creation, and password reset, shared review saving, acceptance, and the older flat invoice flow. `app/project-workspace.tsx` lists workspaces and projects and now exposes a subscription signup button when metered billing is configured.

The Supabase migrations create reviews, acceptances, flat invoice orders, workspaces, projects, metered accounts, AI usage receipts, and subscription Checkout attempts. The app uses Supabase REST with a server secret in `lib/server/supabase.ts`. Workspace ownership is checked in `lib/server/projects.ts`.

`lib/server/orders.ts` and `app/api/acceptances/[id]/invoice/route.ts` still implement a fixed USD 3 hosted invoice per accepted review. The UI hides this path when `meteredBilling` is true, but the API remains callable. Decide how to retire or explicitly isolate it before launch.

The new subscription code is in `lib/server/metered-subscription.ts` and `app/api/workspaces/[id]/subscription/route.ts`. It validates a Stripe metered price, opens subscription Checkout, and maps Stripe customer/subscription IDs back to a workspace when a subscription webhook arrives. `lib/server/stripe.ts` verifies webhook signatures and dispatches subscription events or the older invoice events.

`lib/server/ai-usage.ts` stores one receipt per operation ID and submits a Stripe `billing/meter_events` event named `ai_credits_consumed`. `POST /api/workspaces/{id}/ai/grammar` runs one grammar review, persists it under a client operation ID, and charges 1 credit once: prepaid balance first, otherwise the meter. Replays return the stored result. Failed reviews cost nothing. Pack purchases use `POST /api/workspaces/{id}/credits` and are granted only after `checkout.session.completed`. A server-side Gemini text-review function also exists in lib/server/gemini-review.ts for token-priced usage. The image model is configured but no image-generation call exists. The deterministic layout scans are free.

## Critical gaps and defects to resolve

1. **AI action definition.** Identify the AI action in the updated frontend. Define exactly when it succeeds and its credit cost. The prior proposed default was one credit for a completed AI assisted grammar review, but this is not an implemented product decision. Build a server route that authenticates the workspace user, runs the AI operation, persists its result and stable operation ID, and then reports usage. Handle retries and failures without charging twice.
2. **Usage delivery reliability.** `reportAiUsage` stops retrying receipts after 23 hours because Stripe's meter event identifier deduplication window is limited. Add a reconciliation or outbox worker and a durable delivery state. Ensure the operation result, receipt, and delivery can recover after partial failures. Check concurrency and duplicate requests across server instances.
3. **Checkout correctness.** Review the stored Checkout attempt flow for concurrent requests, expired attempts, failed Stripe calls, and response loss. The current two hour expiry is calculated from the database attempt timestamp, so a stale attempt can produce an invalid expiry. Verify Stripe's actual allowed values for metered subscriptions and test the complete signup path.
4. **Subscription lifecycle.** Confirm that Checkout completion and subscription events cover initial signup, pending or failed payment, renewal, cancellation, and reactivation. `syncMeteredSubscription` fetches the latest Stripe subscription, which helps with out of order events, but the mapping and state transitions need realistic tests. A canceled subscription currently leaves a workspace mapped and returns `inactive` from signup, so the UI offers no recovery flow.
5. **Prepaid credits.** This is wholly unimplemented. Design pack products/prices, Checkout payment, a transactional balance ledger, grant credits only after verified paid payment, spend credits atomically, and handle refunds and duplicate webhooks. Define whether prepaid credits offset metered usage or represent a separate spend path. Each operation must be billed once.
6. **Old invoice path.** Remove or gate the fixed USD 3 invoice API and any related labels once metered billing replaces it. Keep historic order records readable if needed.
7. **Frontend integration.** Adapt the forthcoming updated frontend into the app's existing components and state flow. Eliminate browser only Stripe and API simulations. Connect actual authentication, project/workspace selection, AI operation status, credit balance or usage, Checkout redirect, subscription status, and errors.
8. **Stripe webhook coverage.** The user selected eight snapshot events in a Stripe sandbox destination, reportedly including `checkout.session.completed`, three `customer.subscription.*` events, and four invoice events. The current handler only processes subscription and legacy invoice events. Implement the prepaid Checkout event once prepaid packs are built. Validate that the destination, API version, URL, and signing secret match the deployed app.
9. **Deployment and infrastructure.** Apply migrations 001 through 006 in order to the intended Supabase project. Set Netlify function environment values for `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_METERED_PRICE_ID`, and `APP_ORIGIN=https://realeaseqa.netlify.app`. Add any AI provider credential securely. Deploy the repository and confirm the Netlify build uses the current code. Never put secrets in source, chat, or the ZIP.

## Implementation sequence

### 1. Inspect and stabilize

Read `README.md`, `AGENTS.md`, the updated frontend, and the existing tests. Confirm the current Netlify deployment method and Git remote. Run `pnpm typecheck` and `pnpm build`. Use the installed Next.js docs before changing routes. Audit the recent billing code against the actual Stripe API version used by this project, `2026-11-18.endive`.

### 2. Define the credit contract

Write a concise internal contract for the AI operation, its workspace owner, immutable operation ID, status, result, credit cost, and billing path. A completed operation should have one durable billable record. Failed or canceled operations should consume zero credits. Repeated requests with the same operation ID must return the original result and cost.

### 3. Finish subscription billing

Use the Stripe sandbox to create or confirm a Sum meter with event name `ai_credits_consumed` and a monthly metered price attached to it. Store that price ID in Netlify. Wire the updated frontend's subscription call to `POST /api/workspaces/{id}/subscription`. Implement status retrieval and a recovery or resubscribe action. Verify signed subscription webhooks update the correct workspace, including cancellation and payment failure.

### 4. Build the AI processing pipeline

Implement the real AI action server side. Persist its result before acknowledging success. Call the usage reporter with its stable operation ID and actual credit cost. Use a durable outbox or retry process so temporary Stripe failures do not lose billable usage. Ensure a billing failure does not silently report a successful AI result as free usage. Keep the UI accurate about processing, success, retry, and billing state.

### 5. Add prepaid packs

Create a one time Stripe Checkout route with server selected pack prices. Persist Checkout attempts and grant a credit ledger entry only after a verified successful payment. Deduct credits in a database transaction when AI work is committed. Define the spending order and decide whether excess usage goes to the monthly meter. Handle refunded packs and duplicate webhook deliveries.

### 6. Integrate frontend and remove simulations

Build the updated screens into Next.js components. Bind controls to the real API routes, actual workspace identity, subscription state, credit balance, invoices, and AI operation records. Preserve the deterministic review functions and exports. Check accessibility, responsive layout, loading states, and error recovery.

### 7. Verify sandbox end to end

Create a test customer through the app. Complete subscription Checkout using a Stripe test card. Confirm the webhook stores the customer and active subscription. Run one real AI action, verify exactly one usage receipt and one meter event. Retry the same action and verify usage remains unchanged. Inspect the upcoming invoice and simulate a monthly renewal in Stripe. Test failed payment, cancellation, reactivation, webhook replay, and a temporary Stripe API failure. Purchase and spend a prepaid pack, then verify the same action is not also charged to the meter.

## Existing verification

`pnpm typecheck` passed after the recent edits. The focused `tests/migrations.spec.ts` and `tests/billing.spec.ts` passed using a temporary Playwright config without the dev server. The normal Playwright config attempted to bind `127.0.0.1:3010` and failed with `EACCES` in this sandbox. A full production build and deployed sandbox integration have not been verified since the changes.

## Completion criteria

The deployed app presents the updated frontend, authenticates users, creates and reflects a metered subscription, runs a real AI action, records its credit cost once, and shows matching Stripe usage and invoice data. Prepaid packs can be purchased and spent without duplicate charging. Webhook retries, canceled subscriptions, failed payments, and partial network failures leave consistent state. All required environment variables and migrations are present in the deployed environments. The user can demonstrate the complete flow with Stripe test data.

