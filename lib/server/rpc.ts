import { z } from "zod";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

function mapRpcError(message: string) {
  if (message.includes("insufficient_credits")) {
    return new RequestError(402, "This workspace needs prepaid credits or an active AI subscription before a grammar review can run.");
  }
  if (message.includes("operation_conflict")) {
    return new RequestError(409, "This operation ID was already used for a different review.");
  }
  if (message.includes("not_a_member")) return new RequestError(403, "You do not have access to this workspace.");
  return new RequestError(503, "AI review storage is temporarily unavailable.");
}

async function call(session: Pick<OwnerSession, "url" | "secret">, name: string, body: object) {
  const response = await dataRequest(session, "rpc/" + name, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { message?: string } | null;
    throw mapRpcError(payload?.message ?? "");
  }
  return response;
}

export async function rpc<T>(session: Pick<OwnerSession, "url" | "secret">, name: string, body: object, schema: z.ZodType<T>) {
  return schema.parse(await (await call(session, name, body)).json());
}

export async function rpcVoid(session: Pick<OwnerSession, "url" | "secret">, name: string, body: object) {
  await call(session, name, body);
}
