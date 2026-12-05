import { flushMeterDeliveries } from "../../../../../lib/server/ai-operation";
import { billingSummary } from "../../../../../lib/server/credit-packs";
import { apiError, ownerSession } from "../../../../../lib/server/supabase";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(_request);
    return Response.json(await billingSummary(session, (await params).id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(request);
    const workspaceId = (await params).id;
    await flushMeterDeliveries(session, workspaceId);
    return Response.json(await billingSummary(session, workspaceId), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
