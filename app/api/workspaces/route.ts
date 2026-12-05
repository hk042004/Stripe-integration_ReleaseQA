import { createWorkspace, memberships, readName } from "../../../lib/server/projects";
import { apiError, ownerSession } from "../../../lib/server/supabase";

export async function GET(request: Request) {
  try {
    return Response.json(await memberships(await ownerSession(request)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const session = await ownerSession(request);
    const workspace = await createWorkspace(session, await readName(request));
    return Response.json(workspace, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
