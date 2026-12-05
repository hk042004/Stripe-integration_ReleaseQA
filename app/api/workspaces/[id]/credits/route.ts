import { packCheckoutRequest } from "../../../../../lib/credit-contract";
import { packCheckout } from "../../../../../lib/server/credit-packs";
import { apiError, ownerSession, RequestError } from "../../../../../lib/server/supabase";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(request);
    const body = await request.text();
    if (Buffer.byteLength(body) > 1024) throw new RequestError(413, "The request is too large.");
    let json: unknown;
    try { json = JSON.parse(body); }
    catch { throw new RequestError(400, "Choose a credit pack."); }
    const parsed = packCheckoutRequest.safeParse(json);
    if (!parsed.success) throw new RequestError(400, "Choose a credit pack.");
    return Response.json(await packCheckout(session, (await params).id, parsed.data.packId), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) { return apiError(error); }
}
