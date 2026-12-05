import { z } from "zod";
import { reviewSchema, type Review } from "./contract";

const configSchema = z.object({
  auth: z.object({ url: z.url(), key: z.string() }).nullable(),
  billing: z.boolean(),
  meteredBilling: z.boolean().optional(),
});
export type WorkspaceConfig = z.infer<typeof configSchema>;
export const acceptedSchema = z.object({ id: z.uuid(), revisionId: z.string(), retestId: z.string() });
export const orderSchema = z.object({
  amount: z.literal(300), currency: z.literal("usd"), status: z.enum(["pending", "paid", "failed", "canceled"]),
  hostedUrl: z.url().nullable(),
});
export type Order = z.infer<typeof orderSchema>;

export async function workspaceConfig() {
  const response = await fetch("/api/workspace", { cache: "no-store" });
  return configSchema.parse(await response.json());
}

const authSession = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1) });
export type AuthSession = z.infer<typeof authSession>;
const authStorageKey = "release-qa-auth";

export function saveAuthSession(session: AuthSession | null) {
  if (session) sessionStorage.setItem(authStorageKey, JSON.stringify(session));
  else sessionStorage.removeItem(authStorageKey);
}

export function storedAuthSession() {
  try { return authSession.parse(JSON.parse(sessionStorage.getItem(authStorageKey) ?? "null")); }
  catch { return null; }
}

async function authRequest(auth: NonNullable<WorkspaceConfig["auth"]>, path: string, body: object) {
  const response = await fetch(new URL(path, auth.url), {
    method: "POST", headers: { "content-type": "application/json", apikey: auth.key },
    body: JSON.stringify(body), cache: "no-store",
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const details = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const code = typeof details.error_code === "string" ? details.error_code : "";
    if (code === "email_not_confirmed") throw new Error("Confirm your email using the link from Supabase, then sign in.");
    if (code === "invalid_credentials") throw new Error("Email or password is incorrect. If you have not created an account, choose Create account.");
    if (code === "signup_disabled") throw new Error("Account creation is disabled in Supabase Auth settings.");
    if (code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
      throw new Error("Too many attempts. Wait a few minutes before trying again.");
    }
    if (response.status === 401 || response.status === 403) throw new Error("Sign-in was rejected. Check your account and email confirmation status.");
    throw new Error("Authentication is unavailable (HTTP " + response.status + "). Check the Supabase Auth configuration.");
  }
  return result;
}

export async function passwordSignIn(auth: NonNullable<WorkspaceConfig["auth"]>, email: string, password: string) {
  return authSession.parse(await authRequest(auth, "/auth/v1/token?grant_type=password", { email, password }));
}

export async function passwordSignUp(auth: NonNullable<WorkspaceConfig["auth"]>, email: string, password: string) {
  const result = await authRequest(auth, "/auth/v1/signup?redirect_to=" + encodeURIComponent(window.location.origin), { email, password });
  const session = authSession.safeParse(result);
  return session.success ? session.data : null;
}

export async function resendConfirmation(auth: NonNullable<WorkspaceConfig["auth"]>, email: string) {
  await authRequest(auth, "/auth/v1/resend?redirect_to=" + encodeURIComponent(window.location.origin), {
    type: "signup", email,
  });
}

export async function refreshAuthSession(auth: NonNullable<WorkspaceConfig["auth"]>, refreshToken: string) {
  return authSession.parse(await authRequest(auth, "/auth/v1/token?grant_type=refresh_token", {
    refresh_token: refreshToken,
  }));
}

export async function requestPasswordReset(auth: NonNullable<WorkspaceConfig["auth"]>, email: string) {
  await authRequest(auth, "/auth/v1/recover?redirect_to=" + encodeURIComponent(window.location.origin), { email });
}

export async function updatePassword(auth: NonNullable<WorkspaceConfig["auth"]>, accessToken: string, password: string) {
  const response = await fetch(new URL("/auth/v1/user", auth.url), {
    method: "PUT",
    headers: { "content-type": "application/json", apikey: auth.key, authorization: "Bearer " + accessToken },
    body: JSON.stringify({ password }), cache: "no-store",
  });
  if (!response.ok) throw new Error("The password could not be updated. Request a new reset link.");
}

export class SharedRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function sharedRequest(path: string, token: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + (storedAuthSession()?.access_token ?? token));
  let response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (response.status === 401) {
    const stored = storedAuthSession();
    const auth = (await workspaceConfig()).auth;
    if (stored && auth) {
      try {
        const refreshed = await refreshAuthSession(auth, stored.refresh_token);
        saveAuthSession(refreshed);
        headers.set("authorization", "Bearer " + refreshed.access_token);
        response = await fetch(path, { ...init, headers, cache: "no-store" });
      } catch { saveAuthSession(null); }
    }
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new SharedRequestError(response.status, typeof error?.error === "string" ? error.error : "The shared workspace is unavailable.");
  }
  return response;
}

export async function sharedReview(id: string, token: string, input?: { review: Review; version: string | null }) {
  const response = await sharedRequest("/api/reviews/" + encodeURIComponent(id), token, input ? {
    method: "PUT",
    headers: { "content-type": "application/json", ...(input.version ? { "if-match": input.version } : { "if-none-match": "*" }) },
    body: JSON.stringify(input.review),
  } : {});
  const version = response.headers.get("etag");
  if (!version) throw new Error("The shared review version is unavailable.");
  return { review: reviewSchema.parse(await response.json()), version };
}
