import { createProject, listProjects, readName, workspaceFor } from "../../../../../lib/server/projects";
import { apiError, ownerSession, RequestError } from "../../../../../lib/server/supabase";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const session = await ownerSession(request);
    const workspace = await workspaceFor(session, (await params).id);
    return Response.json(await listProjects(session, workspace.workspace_id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const session = await ownerSession(request);
    const workspace = await workspaceFor(session, (await params).id);
    if (workspace.role !== "owner") throw new RequestError(403, "Only workspace owners can create projects.");
    const project = await createProject(session, workspace.workspace_id, await readName(request));
    return Response.json(project, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
