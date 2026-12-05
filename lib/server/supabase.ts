import { z } from "zod";

export class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function apiError(error: unknown) {
  const known = error instanceof RequestError;
  return Response.json(
    { error: known ? error.message : "Shared review storage is currently unavailable." },
    { status: known ? error.status : 503, headers: { "Cache-Control": "no-store" } },
  );
}

export async function ownerSession(request: Request) {
  const url = process.env.SUPABASE_URL;
  const publishable = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !publishable || !secret) throw new RequestError(503, "Shared review setup pending.");

  const authorization = request.headers.get("authorization");
  if (!authorization?.match(/^Bearer [^\s]+$/i)) throw new RequestError(401, "Sign in to access shared reviews.");

  const response = await fetch(new URL("/auth/v1/user", url), {
    headers: { apikey: publishable, authorization },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401 || response.status === 403) throw new RequestError(401, "Sign in to access shared reviews.");
  if (!response.ok) throw new RequestError(503, "Shared review sign-in is temporarily unavailable.");
  const user = z.object({ id: z.uuid(), email: z.email().optional() }).parse(await response.json());
  return { url, secret, ownerId: user.id, email: user.email };
}
export type OwnerSession = Awaited<ReturnType<typeof ownerSession>>;

export function dataRequest(session: Pick<OwnerSession, "url" | "secret">, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("apikey", session.secret);
  if (!session.secret.startsWith("sb_secret_")) headers.set("authorization", "Bearer " + session.secret);
  return fetch(new URL("/rest/v1/" + path, session.url), {
    ...init, headers, cache: "no-store", signal: AbortSignal.timeout(8000),
  });
}
