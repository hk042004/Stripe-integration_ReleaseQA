import { z } from "zod";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

const name = z.string().trim().min(1).max(120);
export const workspaceSchema = z.object({ id: z.uuid(), name });
const projectSchema = workspaceSchema.extend({ workspace_id: z.uuid() });

export async function readName(request: Request) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 1024) throw new RequestError(413, "The request is too large.");
  const body = await request.text();
  if (Buffer.byteLength(body) > 1024) throw new RequestError(413, "The request is too large.");
  let input: unknown;
  try { input = JSON.parse(body); }
  catch { throw new RequestError(400, "Send a valid name."); }
  const found = z.object({ name }).strict().safeParse(input);
  if (!found.success) throw new RequestError(400, "Enter a name from 1 to 120 characters.");
  return found.data.name;
}

async function data<T>(session: OwnerSession, path: string, schema: z.ZodType<T>, body?: object) {
  const response = await dataRequest(session, path, body ? {
    method: "POST", headers: { "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify(body),
  } : undefined);
  if (!response.ok) throw new RequestError(503, "Workspace storage is temporarily unavailable.");
  return schema.parse(await response.json());
}

export async function memberships(session: OwnerSession, workspaceId?: string) {
  const query = new URLSearchParams({
    user_id: "eq." + session.ownerId,
    select: "workspace_id,role,workspace:release_qa_workspaces(id,name)",
    order: "workspace_id.asc",
  });
  if (workspaceId) query.set("workspace_id", "eq." + workspaceId);
  return data(session, "release_qa_workspace_members?" + query, z.array(z.object({
    workspace_id: z.uuid(), role: z.enum(["owner", "reviewer", "approver"]), workspace: workspaceSchema,
  })));
}

export async function workspaceFor(session: OwnerSession, id: string) {
  if (!z.uuid().safeParse(id).success) throw new RequestError(400, "Invalid workspace ID.");
  const [member] = await memberships(session, id);
  if (!member) throw new RequestError(404, "Workspace not found.");
  return member;
}

export function createWorkspace(session: OwnerSession, name: string) {
  return data(session, "rpc/release_qa_create_workspace", workspaceSchema, { p_user: session.ownerId, p_name: name });
}

export function listProjects(session: OwnerSession, id: string) {
  const query = new URLSearchParams({ workspace_id: "eq." + id, select: "id,workspace_id,name", order: "name.asc,id.asc" });
  return data(session, "release_qa_projects?" + query, z.array(projectSchema));
}

export async function createProject(session: OwnerSession, id: string, name: string) {
  const [project] = await data(session, "release_qa_projects?select=id,workspace_id,name", z.array(projectSchema).length(1), {
    workspace_id: id, name,
  });
  return project;
}
