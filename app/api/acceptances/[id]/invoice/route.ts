import { invoiceContext, prepareOrder, publicOrder, readOrder, type InvoiceContext } from "../../../../../lib/server/orders";
import { apiError, RequestError } from "../../../../../lib/server/supabase";

function response(order: Parameters<typeof publicOrder>[0]) {
  return Response.json(publicOrder(order), { headers: { "Cache-Control": "no-store" } });
}
export async function GET(request: Request, context: InvoiceContext) {
  try {
    const { id, session } = await invoiceContext(request, context);
    const order = await readOrder(session, id);
    if (!order) throw new RequestError(404, "Test invoice not found.");
    return response(order);
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, context: InvoiceContext) {
  try {
    if (request.body || new URL(request.url).search) throw new RequestError(400, "The server supplies the quote. Send an empty request.");
    const { id, session, key } = await invoiceContext(request, context);
    return response(await prepareOrder(session, id, key));
  } catch (error) { return apiError(error); }
}
