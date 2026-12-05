import { recordStripeEvent } from "../../../../lib/server/stripe";
import { apiError } from "../../../../lib/server/supabase";

export async function POST(request: Request) {
  try {
    return Response.json({ received: true, updated: await recordStripeEvent(request) });
  } catch (error) { return apiError(error); }
}
