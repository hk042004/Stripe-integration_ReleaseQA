import { z } from "zod";
import { reviewSchema } from "../../../../lib/contract";
import { defaults, fixes } from "../../../../lib/fixture";
import { reviewContext, type Context } from "../../../../lib/server/shared-review";
import { apiError, RequestError } from "../../../../lib/server/supabase";

function response(value: unknown, status: number, version: string) {
  return Response.json(value, { status, headers: { ETag: '"' + version + '"', "Cache-Control": "no-store" } });
}

export async function GET(request: Request, route: Context) {
  try {
    const { id, repository } = await reviewContext(request, route);
    const saved = await repository.readVersioned(id);
    if (!saved) throw new RequestError(404, "Shared review not found.");
    return response(saved.review, 200, saved.version);
  } catch (error) { return apiError(error); }
}

export async function PUT(request: Request, route: Context) {
  try {
    const { id, repository } = await reviewContext(request, route);
    const ifMatch = request.headers.get("if-match");
    const create = request.headers.get("if-none-match") === "*" && ifMatch === null;
    const match = /^"([^"]+)"$/.exec(ifMatch ?? "")?.[1];
    const expected = z.uuid().safeParse(match);
    if (!create && !expected.success) throw new RequestError(428, "Send the current ETag or create with If-None-Match: *.");

    const body = await request.text();
    if (Buffer.byteLength(body) > 256 * 1024) throw new RequestError(413, "Review is too large.");
    let json: unknown;
    try { json = JSON.parse(body); } catch { throw new RequestError(400, "Send a valid review document."); }
    const parsed = reviewSchema.safeParse(json);
    const supportsScope = (scope: typeof defaults) => scope.stateId === defaults.stateId &&
      scope.locale === defaults.locale && scope.widths.every(width => defaults.widths.includes(width));
    if (!parsed.success || parsed.data.id !== id || !supportsScope(parsed.data.scope) ||
      [...parsed.data.runs, ...parsed.data.retests].some(run => !supportsScope(run.scope)) ||
      parsed.data.revisions.some(revision => revision.fixIds.some(id => !fixes.some(fix => fix.id === id)))) {
      throw new RequestError(400, "Send a valid review for the bundled survey.");
    }
    const saved = await repository.saveVersioned(parsed.data, create ? null : expected.data!);
    return response(saved.review, create ? 201 : 200, saved.version);
  } catch (error) { return apiError(error); }
}
