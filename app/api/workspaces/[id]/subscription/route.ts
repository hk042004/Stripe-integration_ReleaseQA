import { meteredCheckout } from "../../../../../lib/server/metered-subscription";
import { apiError, ownerSession } from "../../../../../lib/server/supabase";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await ownerSession(request);
    return Response.json(await meteredCheckout(session, (await params).id), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) { return apiError(error); }
}
