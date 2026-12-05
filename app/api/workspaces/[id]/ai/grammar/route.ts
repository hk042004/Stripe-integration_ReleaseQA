import { grammarRequestSchema } from "../../../../../../lib/credit-contract";
import { readGrammarOperation, runGrammarReview } from "../../../../../../lib/server/ai-operation";
import { apiError, ownerSession, RequestError } from "../../../../../../lib/server/supabase";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(request);
    const operationId = new URL(request.url).searchParams.get("operationId") ?? "";
    return Response.json(await readGrammarOperation(session, (await params).id, operationId), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(request);
    const body = await request.text();
    if (Buffer.byteLength(body) > 64 * 1024) throw new RequestError(413, "The review is too large.");
    let json: unknown;
    try { json = JSON.parse(body); }
    catch { throw new RequestError(400, "Send a valid grammar review request."); }
    const parsed = grammarRequestSchema.safeParse(json);
    if (!parsed.success) throw new RequestError(400, "Send an operation ID and at least one language case with wording.");
    const result = await runGrammarReview(session, (await params).id, parsed.data);
    return Response.json(result.operation, { status: result.httpStatus, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
