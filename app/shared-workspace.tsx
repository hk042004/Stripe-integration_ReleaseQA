"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LanguageCase, Review } from "../lib/contract";
import { ProjectWorkspace } from "./project-workspace";
import { activeEvidence } from "../lib/review-evidence";
import { acceptedSchema, orderSchema, passwordSignIn, passwordSignUp, refreshAuthSession, resendConfirmation, requestPasswordReset, updatePassword,
  saveAuthSession, storedAuthSession, sharedRequest, sharedReview, SharedRequestError, workspaceConfig,
  type Order, type WorkspaceConfig } from "../lib/shared-client";

type Acceptance = { id: string; revisionId: string; retestId: string };

export function SharedWorkspace({ review, onLoad, localBusy, languageCases = [], onApplySuggestion }: {
  review: Review | null; onLoad: (review: Review) => void; localBusy: boolean;
  languageCases?: LanguageCase[]; onApplySuggestion?: (caseId: string, suggestion: string) => void;
}) {
  const [config, setConfig] = useState<WorkspaceConfig | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"signin" | "signup" | "reset" | "new-password">("signin");
  const [recoveryToken, setRecoveryToken] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [synced, setSynced] = useState<Review | null>(null);
  const [accepted, setAccepted] = useState<Acceptance | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const pending = useRef(false);
  const { retest, revision, passed } = activeEvidence(review);
  const current = synced === review;
  const activeAcceptance = accepted && accepted.retestId === retest?.id && accepted.revisionId === revision?.id ? accepted : null;
  const locked = !!busy || localBusy;
  const invoiceBilling = config?.billing && !config.meteredBilling;
  const reviewPath = review ? "/api/reviews/" + encodeURIComponent(review.id) : "";

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    if (fragment.get("error_code") === "otp_expired") {
      setError("That email link has expired or was already used. Request a new confirmation email below.");
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    if (fragment.get("type") === "recovery" && fragment.get("access_token")) {
      setRecoveryToken(fragment.get("access_token")!);
      setAuthMode("new-password");
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    workspaceConfig().then(async value => {
      setConfig(value);
      const stored = storedAuthSession();
      if (value.auth && stored) {
        try {
          const refreshed = await refreshAuthSession(value.auth, stored.refresh_token);
          saveAuthSession(refreshed);
          setToken(refreshed.access_token);
        } catch { saveAuthSession(null); }
      }
    }).catch(() => setConfig({ auth: null, billing: false }));
  }, []);

  function resetSession() {
    setToken(""); setPassword(""); saveAuthSession(null);
    setVersion(null); setSynced(null); setAccepted(null); setOrder(null);
  }

  async function perform(label: string, operation: () => Promise<void>) {
    if (pending.current || localBusy) return;
    pending.current = true;
    setBusy(label);
    setError("");
    setStatus("");
    try { await operation(); }
    catch (cause) {
      if (cause instanceof SharedRequestError && cause.status === 401) resetSession();
      setError(cause instanceof Error ? cause.message : "The action could not be completed.");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const auth = config?.auth;
    if (!auth) return;
    void perform(authMode === "signin" ? "Signing in…" : authMode === "signup" ? "Creating account…" : "Updating password…", async () => {
      if (authMode === "new-password") {
        await updatePassword(auth, recoveryToken, password);
        setRecoveryToken(""); setPassword(""); setAuthMode("signin");
        setStatus("Password updated. Sign in with your new password.");
        return;
      }
      if (authMode === "reset") {
        await requestPasswordReset(auth, email.trim());
        setStatus("If an account exists, a reset email is on its way.");
        return;
      }
      const result = authMode === "signin"
        ? await passwordSignIn(auth, email.trim(), password)
        : await passwordSignUp(auth, email.trim(), password);
      setPassword("");
      if (result) {
        saveAuthSession(result);
        setToken(result.access_token);
        setStatus("Signed in.");
      } else {
        setAuthMode("signin");
        setStatus("Check your email to confirm the account, then sign in.");
      }
    });
  }

  function load() {
    if (!review) return;
    void perform("Loading shared review…", async () => {
      const result = await sharedReview(review.id, token);
      setVersion(result.version); setSynced(result.review); setAccepted(null); setOrder(null);
      onLoad(result.review);
      setStatus("Shared review loaded.");
    });
  }

  function sync() {
    if (!review) return;
    void perform("Saving shared review…", async () => {
      const result = await sharedReview(review.id, token, { review, version });
      setVersion(result.version); setSynced(review);
      setStatus("Saved to the shared workspace.");
    });
  }

  function accept() {
    if (!version || !current || !passed) return;
    void perform("Accepting review…", async () => {
      const response = await sharedRequest(reviewPath + "/accept", token, { method: "POST", headers: { "if-match": version } });
      const next = acceptedSchema.parse(await response.json());
      setAccepted(next); setOrder(null); setStatus("Review accepted.");
      if (invoiceBilling) {
        try {
          const existing = await sharedRequest("/api/acceptances/" + next.id + "/invoice", token);
          setOrder(orderSchema.parse(await existing.json()));
        } catch (cause) {
          if (!(cause instanceof SharedRequestError && cause.status === 404)) throw cause;
        }
      }
    });
  }

  function invoice(method: "GET" | "POST") {
    if (!activeAcceptance) return;
    void perform(method === "POST" ? "Preparing test invoice…" : "Checking payment status…", async () => {
      const response = await sharedRequest("/api/acceptances/" + activeAcceptance.id + "/invoice", token, { method });
      const next = orderSchema.parse(await response.json());
      setOrder(next);
      setStatus(method === "POST" ? "Test invoice ready." : "Payment status refreshed.");
    });
  }

  return <section className="panel shared-workspace" aria-label="Shared workspace and billing">
    <div className="section-head"><h2>Shared workspace</h2>{token && <button disabled={locked} onClick={() => {
      resetSession(); setError(""); setStatus("Signed out.");
    }}>Sign out</button>}</div>
    {config === null && <p>Checking shared workspace availability…</p>}
    {config && !config.auth && <p>Shared review setup pending.</p>}
    {config?.auth && !token && <form className="controls shared-auth" onSubmit={signIn}>
      <h3>{authMode === "signup" ? "Create account" : authMode === "reset" ? "Reset password" : authMode === "new-password" ? "Choose a new password" : "Sign in"}</h3>
      {authMode !== "new-password" && <label>Email <input required type="email" autoComplete="email" value={email} disabled={locked} onChange={event => setEmail(event.target.value)} /></label>}
      {authMode !== "reset" && <label>Password <input required type="password" minLength={8}
        autoComplete={authMode === "signup" ? "new-password" : "current-password"}
        value={password} disabled={locked} onChange={event => setPassword(event.target.value)} /></label>}
      <button disabled={locked}>{authMode === "signup" ? "Create account" : authMode === "reset" ? "Send reset email" : authMode === "new-password" ? "Save new password" : "Sign in"}</button>
      <div className="controls">
        {authMode !== "signin" && <button type="button" disabled={locked} onClick={() => setAuthMode("signin")}>Back to sign in</button>}
        {authMode !== "signup" && <button type="button" disabled={locked} onClick={() => setAuthMode("signup")}>Create account</button>}
        {authMode !== "reset" && <button type="button" disabled={locked} onClick={() => setAuthMode("reset")}>Forgot password?</button>}
        {authMode === "signin" && <button type="button" disabled={locked || !email.trim()} onClick={() => {
          if (!config.auth) return;
          void perform("Sending confirmation email…", async () => {
            await resendConfirmation(config.auth!, email.trim());
            setStatus("A new confirmation email is on its way. Use the newest link.");
          });
        }}>Resend confirmation email</button>}
      </div>
    </form>}
    {token && <ProjectWorkspace token={token} meteredBilling={config?.meteredBilling === true}
      languageCases={languageCases} onApplySuggestion={onApplySuggestion} />}
    {token && review && <div className="controls">
      <button disabled={locked} onClick={load}>Load shared review</button>
      <button disabled={locked || current} onClick={sync}>Save to shared workspace</button>
      <button disabled={locked || !current || !passed || !!activeAcceptance} onClick={accept}>Accept verified review</button>
    </div>}
    {activeAcceptance && <p>Review accepted. Release approval remains pending.</p>}
    {config && review && !config.meteredBilling && <p>{invoiceBilling ? "Stripe test invoice · USD 3 per accepted review" : "Stripe sandbox setup pending · Illustrative price USD 3 per accepted review"}</p>}
    {activeAcceptance && invoiceBilling && <div className="controls">
      {(!order || (!order.hostedUrl && order.status === "pending")) && <button disabled={locked} onClick={() => invoice("POST")}>{order ? "Resume test invoice" : "Create test invoice"}</button>}
      {order && <>
        <strong>Payment status: {order.status}</strong>
        {order.hostedUrl && (order.status === "pending" || order.status === "failed") && <a href={order.hostedUrl} target="_blank" rel="noopener noreferrer">Open Stripe test invoice</a>}
        <button disabled={locked} onClick={() => invoice("GET")}>Refresh payment status</button>
      </>}
    </div>}
    <p role="status">{busy || status}</p>
    {error && <p role="alert" className="message">{error}</p>}
  </section>;
}
