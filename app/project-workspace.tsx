import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import type { LanguageCase } from "../lib/contract";
import { sharedRequest } from "../lib/shared-client";
import { GrammarAssist } from "./grammar-assist";

const named = z.object({ id: z.uuid(), name: z.string() });
const member = z.object({ workspace: named, role: z.enum(["owner", "reviewer", "approver"]) });
type Membership = z.infer<typeof member>;
type Project = z.infer<typeof named>;

export function ProjectWorkspace({ token, meteredBilling, languageCases = [], onApplySuggestion }: {
  token: string; meteredBilling: boolean; languageCases?: LanguageCase[];
  onApplySuggestion?: (caseId: string, suggestion: string) => void;
}) {
  const [memberships, setMemberships] = useState<Membership[] | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [workspaceName, setWorkspaceName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [billingMessage, setBillingMessage] = useState("");
  const [reload, setReload] = useState(0);
  const selected = memberships?.find(item => item.workspace.id === workspaceId);
  const projectPath = "/api/workspaces/" + workspaceId + "/projects";

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await sharedRequest("/api/workspaces", token, { signal: controller.signal });
        const items = z.array(member).parse(await response.json());
        if (controller.signal.aborted) return;
        setMemberships(items);
        setWorkspaceId(id => items.some(item => item.workspace.id === id) ? id : items[0]?.workspace.id ?? "");
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Workspaces could not be loaded.");
      }
    }
    void load();
    return () => controller.abort();
  }, [token, reload]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await sharedRequest(projectPath, token, { signal: controller.signal });
        const items = z.array(named).parse(await response.json());
        if (!controller.signal.aborted) setProjects(items);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Projects could not be loaded.");
      }
    }
    void load();
    return () => controller.abort();
  }, [projectPath, reload, token, workspaceId]);

  async function create(event: FormEvent<HTMLFormElement>, kind: "workspace" | "project") {
    event.preventDefault();
    const name = (kind === "workspace" ? workspaceName : projectName).trim();
    if (!name || busy) return;
    setError("");
    setBusy(true);
    try {
      const response = await sharedRequest(kind === "workspace" ? "/api/workspaces" : projectPath, token, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      const created = named.parse(await response.json());
      if (kind === "workspace") {
        setMemberships(items => [...(items ?? []), { workspace: created, role: "owner" }]);
        setWorkspaceName("");
        setProjects(null);
        setWorkspaceId(created.id);
      } else {
        setProjects(items => [...(items ?? []), created]);
        setProjectName("");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The record could not be created.");
    } finally {
      setBusy(false);
    }
  }

  async function openSubscription() {
    if (busy) return;
    setBusy(true);
    setBillingMessage("");
    try {
      const response = await sharedRequest("/api/workspaces/" + workspaceId + "/subscription", token, { method: "POST" });
      const result = z.object({
        status: z.enum(["open", "active", "inactive", "complete", "expired"]),
        url: z.url({ protocol: /^https$/, hostname: /^checkout\.stripe\.com$/ }).nullable(),
        subscriptionStatus: z.string().optional(),
      }).parse(await response.json());
      if (result.status === "open" && result.url) {
        window.location.assign(result.url);
        return;
      }
      const paymentFailed = result.subscriptionStatus === "past_due" || result.subscriptionStatus === "unpaid";
      setBillingMessage(result.status === "active" ? "Your metered subscription is active."
        : result.status === "complete" ? "Checkout is complete. Stripe is confirming the subscription."
        : result.status === "inactive" && paymentFailed ? "The latest payment failed. Update the card in Stripe. A second subscription was not started."
        : result.status === "inactive" ? "This subscription is not active. If it was canceled, choose Set up AI credit billing again."
        : "Checkout is unavailable. Please try again.");
    } catch (cause) {
      setBillingMessage(cause instanceof Error ? cause.message : "Checkout could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="project-workspace" aria-labelledby="projects-heading">
    <h3 id="projects-heading">Projects</h3>
    {memberships === null && !error && <p>Loading workspaces…</p>}
    {memberships !== null && <form className="controls shared-auth" onSubmit={event => void create(event, "workspace")}>
      <label>Workspace name <input value={workspaceName} required maxLength={120} disabled={busy}
        onChange={event => setWorkspaceName(event.target.value)} /></label>
      <button disabled={busy || !workspaceName.trim()}>Create workspace</button>
    </form>}
    {selected && <>
      <label className="workspace-picker">Workspace <select value={workspaceId} disabled={busy} onChange={event => {
        setProjects(null); setProjectName(""); setError(""); setBillingMessage(""); setWorkspaceId(event.target.value);
      }}>
        {memberships?.map(item => <option key={item.workspace.id} value={item.workspace.id}>{item.workspace.name}</option>)}
      </select></label>
      {meteredBilling && selected.role === "owner" && <div className="controls">
        <button type="button" disabled={busy} onClick={() => void openSubscription()}>Set up AI credit billing</button>
        {billingMessage && <p role="status">{billingMessage}</p>}
      </div>}
      {projects === null && !error && <p>Loading projects…</p>}
      {projects?.length === 0 && <p>No projects in this workspace yet.</p>}
      {!!projects?.length && <ul>{projects.map(project => <li key={project.id}>{project.name}</li>)}</ul>}
      {selected.role === "owner" && projects !== null && <form className="controls shared-auth" onSubmit={event => void create(event, "project")}>
        <label>Project name <input value={projectName} required maxLength={120} disabled={busy}
          onChange={event => setProjectName(event.target.value)} /></label>
        <button disabled={busy || !projectName.trim()}>Create project</button>
      </form>}
      <GrammarAssist token={token} workspaceId={workspaceId} role={selected.role} cases={languageCases} onApplySuggestion={onApplySuggestion} />
    </>}
    {error && <div className="controls"><p role="alert" className="message">{error}</p>
      <button disabled={busy} onClick={() => { setError(""); setReload(value => value + 1); }}>Reload projects</button>
    </div>}
  </section>;
}
