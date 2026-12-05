"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  aiOperationSchema, billingSummarySchema, grammarCreditCost, type AiOperation, type BillingSummary,
} from "../lib/credit-contract";
import type { LanguageCase } from "../lib/contract";
import { sharedRequest } from "../lib/shared-client";

const checkoutResult = z.object({
  status: z.enum(["open", "complete", "expired"]),
  url: z.url({ protocol: /^https$/, hostname: /^checkout\.stripe\.com$/ }).nullable(),
});

const statusLabel: Record<BillingSummary["subscriptionStatus"], string> = {
  none: "No subscription",
  active: "Active",
  trialing: "Trialing",
  past_due: "Payment past due",
  unpaid: "Unpaid",
  canceled: "Canceled",
  incomplete: "Incomplete",
  incomplete_expired: "Expired",
  paused: "Paused",
};

export function GrammarAssist({ token, workspaceId, role, cases, onApplySuggestion }: {
  token: string;
  workspaceId: string;
  role: "owner" | "reviewer" | "approver";
  cases: LanguageCase[];
  onApplySuggestion?: (caseId: string, suggestion: string) => void;
}) {
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [operation, setOperation] = useState<AiOperation | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const operationId = useRef<string | null>(null);
  const ready = cases.filter(item => item.copy.trim() && item.title.trim() && item.guidance.trim()).slice(0, 20);
  const billingPath = "/api/workspaces/" + workspaceId + "/billing";

  useEffect(() => {
    const controller = new AbortController();
    setBilling(null);
    setOperation(null);
    setError("");
    setNotice("");
    operationId.current = null;
    sharedRequest(billingPath, token, { signal: controller.signal })
      .then(response => response.json())
      .then(body => { if (!controller.signal.aborted) setBilling(billingSummarySchema.parse(body)); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Billing could not be loaded."); });
    return () => controller.abort();
  }, [billingPath, token]);

  async function refreshBilling() {
    const response = await sharedRequest(billingPath, token);
    setBilling(billingSummarySchema.parse(await response.json()));
  }

  async function run(forceNew = false) {
    if (busy || !ready.length) return;
    if (forceNew) operationId.current = null;
    operationId.current ??= crypto.randomUUID();
    const currentId = operationId.current;
    setBusy("Reviewing wording…");
    setError("");
    setNotice("Reserving " + grammarCreditCost + " credit. Layout checks stay free.");
    try {
      let response = await sharedRequest("/api/workspaces/" + workspaceId + "/ai/grammar", token, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationId: currentId,
          cases: ready.map(item => ({ id: item.id, locale: item.locale, title: item.title, copy: item.copy, guidance: item.guidance })),
        }),
      });
      let next = aiOperationSchema.parse(await response.json());
      for (let attempt = 0; next.status === "running" && attempt < 15; attempt += 1) {
        setNotice("The grammar review is still running.");
        await new Promise(resolve => setTimeout(resolve, 2000));
        response = await sharedRequest("/api/workspaces/" + workspaceId + "/ai/grammar?operationId=" + currentId, token);
        next = aiOperationSchema.parse(await response.json());
      }
      setOperation(next);
      if (next.status === "succeeded" && next.billingStatus === "pending_delivery") {
        setNotice("Review saved. Usage is waiting to reach Stripe and is not free.");
      } else if (next.status === "succeeded" && next.billingStatus === "needs_reconciliation") {
        setNotice("Review saved. Stripe needs a usage reconciliation before this credit is billed.");
      } else if (next.status === "succeeded") {
        setNotice(next.billingPath === "prepaid"
          ? "Review saved. " + next.creditCost + " prepaid credit was spent."
          : "Review saved. " + next.creditCost + " credit was added to this month's meter.");
      } else if (next.status === "failed") {
        setNotice("The review failed and no credit was spent.");
        setError(next.error ?? "The AI review failed.");
      } else setNotice("The review is still running. Retry this same request.");
      await refreshBilling();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The grammar review could not be started.");
    } finally {
      setBusy("");
    }
  }

  async function buy(packId: "pack_100" | "pack_500") {
    if (busy) return;
    setBusy("Opening checkout…");
    setError("");
    try {
      const response = await sharedRequest("/api/workspaces/" + workspaceId + "/credits", token, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId }),
      });
      const result = checkoutResult.parse(await response.json());
      if (result.status === "open" && result.url) {
        window.location.assign(result.url);
        return;
      }
      setNotice(result.status === "complete" ? "Payment received. Credits appear after Stripe confirms checkout." : "Checkout expired. Try the purchase again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Credit checkout could not be opened.");
    } finally {
      setBusy("");
    }
  }

  async function reconcile() {
    if (busy) return;
    setBusy("Retrying usage delivery…");
    setError("");
    try {
      const response = await sharedRequest(billingPath, token, { method: "POST" });
      setBilling(billingSummarySchema.parse(await response.json()));
      setNotice("Usage delivery was retried.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Usage delivery could not be retried.");
    } finally {
      setBusy("");
    }
  }

  return <section className="grammar-assist" aria-labelledby="grammar-assist-title">
    <h3 id="grammar-assist-title">AI grammar review</h3>
    <p>A completed review of the language cases costs {grammarCreditCost} credit. A failed review costs nothing. Repeating the same review does not charge again. A person still approves the wording.</p>
    {billing && <p>
      Prepaid credits: {billing.availableCredits}{billing.heldCredits ? " (" + billing.heldCredits + " held)" : ""}.
      {" "}Subscription: {statusLabel[billing.subscriptionStatus]}.
      {!billing.aiConfigured && " AI processing setup is pending a Gemini API key."}
    </p>}
    {!billing && !error && <p>Loading credit balance…</p>}
    <div className="controls">
      <button type="button" disabled={!!busy || !ready.length || billing?.aiConfigured === false} onClick={() => void run(false)}>
        {busy === "Reviewing wording…" ? "Reviewing wording…" : "Run AI grammar review"}
      </button>
      {operation?.status === "failed" && <button type="button" disabled={!!busy} onClick={() => void run(true)}>Run again</button>}
      {(billing?.pendingDeliveries ?? 0) > 0 && <button type="button" disabled={!!busy} onClick={() => void reconcile()}>Retry usage delivery</button>}
      {role === "owner" && billing?.packs.filter(pack => pack.configured).map(pack =>
        <button type="button" key={pack.id} disabled={!!busy} onClick={() => void buy(pack.id)}>Buy {pack.credits} credits</button>)}
    </div>
    {!!cases.length && !ready.length && <p>Add wording and review instructions to a language case before running AI.</p>}
    {cases.length > 20 && <p>Only the first 20 language cases are sent in one review.</p>}
    {operation?.result && <div>
      <p>{operation.result.summary}</p>
      <ul>{operation.result.cases.map(item => {
        const source = ready.find(entry => entry.id === item.id);
        return <li key={item.id}>
          <strong>{source?.title ?? item.id}</strong> · {item.assessment}
          <div>{item.notes}</div>
          {source && item.suggestion !== source.copy && onApplySuggestion &&
            <button type="button" disabled={!!busy} onClick={() => onApplySuggestion(item.id, item.suggestion)}>
              Use suggestion for {source.title}
            </button>}
        </li>;
      })}</ul>
    </div>}
    <p role="status">{busy || notice}</p>
    {error && <p role="alert" className="message">{error}</p>}
  </section>;
}
