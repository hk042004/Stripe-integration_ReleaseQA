import { acceptReview, type Context } from "../../../../../lib/server/shared-review";
import { apiError } from "../../../../../lib/server/supabase";

export async function POST(request: Request, context: Context) {
  try {
    return Response.json(await acceptReview(request, context), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
