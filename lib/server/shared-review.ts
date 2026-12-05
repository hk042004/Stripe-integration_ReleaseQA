import { z } from "zod";
import { scopeSchema } from "../contract";
import { activeEvidence } from "../review-evidence";
import { SupabaseReviewRepository } from "./review-repository";
import { dataRequest, ownerSession, RequestError } from "./supabase";

export type Context = { params: Promise<{ id: string }> };

export async function reviewContext(request: Request, { params }: Context) {
  const { id } = await params;
  if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new RequestError(400, "Invalid review ID.");
  const session = await ownerSession(request);
  return { id, session, repository: new SupabaseReviewRepository(session) };
}

export async function acceptReview(request: Request, context: Context) {
  const { id, session, repository } = await reviewContext(request, context);
  const match = /^"([^"]+)"$/.exec(request.headers.get("if-match") ?? "")?.[1];
  const expected = z.uuid().safeParse(match);
  if (!expected.success) throw new RequestError(428, "Send the current ETag in If-Match.");
  const saved = await repository.readVersioned(id);
  if (!saved) throw new RequestError(404, "Shared review not found.");
  if (saved.version !== expected.data) throw new RequestError(412, "The shared review changed. Reload it and retry.");
  const { passed, revision, retest } = activeEvidence(saved.review);
  if (!passed || !revision || !retest) throw new RequestError(409, "Complete a passing retest before accepting this review.");

  const response = await dataRequest(session, "rpc/release_qa_accept", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ p_owner: session.ownerId, p_review: id, p_version: expected.data,
      p_revision: revision.id, p_retest: retest.id }),
  });
  if (!response.ok) throw new RequestError(503, "Review acceptance is currently unavailable.");
  const record = z.array(z.object({ id: z.uuid(), scope: scopeSchema })).max(1).parse(await response.json())[0];
  if (!record) throw new RequestError(412, "The shared review changed. Reload it and retry.");
  return { ...record, reviewId: id, revisionId: revision.id, retestId: retest.id };
}
