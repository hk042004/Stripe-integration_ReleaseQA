"use client";

import { useEffect, useRef, useState } from "react";
import { rules, scopeSchema, widths, type Review, type RuleId, type Scope } from "../lib/contract";
import { defaults, findings, fixture, fixtureRevision, fixtureTarget, fixes, manual, workflow } from "../lib/fixture";
import { SharedWorkspace } from "./shared-workspace";
import { LanguageReview } from "./language-review";
import { activeEvidence } from "../lib/review-evidence";
import { scan } from "../lib/measurement";
import { conflicts, patch, patchedHtml } from "../lib/patch";
import { BrowserReviewRepository } from "../lib/repository";
import { download, handoff, report } from "../lib/export";
import { Inspector, Preview, Results } from "./workspace";
import { UploadReview } from "./upload-review";
import { DashboardFrame, Landing, Overview, type AppView } from "./updated-shell";
import { readUploadedReviews, type SavedUpload } from "../lib/upload-repository";

const repository = new BrowserReviewRepository();
const sampleId = "gujarati-asset-survey";
const newReview = (): Review => ({ version: 1, id: sampleId, scope: defaults, runs: [], revisions: [], retests: [] });

export default function Page() {
  const [view, setView] = useState<AppView>("landing");
  const [uploadedReviews, setUploadedReviews] = useState<SavedUpload[]>([]);
  const [selectedUpload, setSelectedUpload] = useState<SavedUpload | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [recent, setRecent] = useState<Review | null>(null);
  const [draft, setDraft] = useState(defaults);
  const [chosen, setChosen] = useState<string[]>([]);
  const [findingId, setFindingId] = useState("");
  const [width, setWidth] = useState(widths[0]);
  const [mode, setMode] = useState<"Original" | "Proposed" | "Compare">("Original");
  const [present, setPresent] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [storage, setStorage] = useState("");
  const [notice, setNotice] = useState("");
  const [format, setFormat] = useState("md");
  const scopeDialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    repository.read(sampleId).then(setRecent).catch(() =>
      setStorage("The saved review could not be read. You can start a fresh sample."));
    try { setUploadedReviews(readUploadedReviews()); }
    catch { setStorage("Saved uploads could not be read. You can start a fresh review."); }
  }, []);

  const navigate = (next: AppView) => { if (next === "upload") setSelectedUpload(null); setView(next); };

  const { run, revision, retest, applied, passed } = activeEvidence(review);
  const issues = run ? findings(run) : [];
  const activeFinding = issues.find(item => item.id === findingId) ?? issues[0];
  const scope = review?.scope ?? defaults;
  const activeWidth = scope.widths.includes(width) ? width : scope.widths[0];
  const selected = fixes.filter(fix => chosen.includes(fix.id));
  const invalidFix = conflicts(selected);
  const candidate = chosen.length && !invalidFix ? selected : applied;
  const originalHtml = fixture.html;
  const correctedHtml = patchedHtml(originalHtml, patch(applied));
  const proposedHtml = patchedHtml(originalHtml, patch(candidate));

  function save(value: Review) {
    setReview(value);
    setRecent(value);
    repository.save(value).catch(() => setStorage("Browser storage is unavailable. Keep this tab open to continue."));
  }

  function openScope(value: Scope) {
    setError("");
    setDraft(value);
    scopeDialog.current?.showModal();
  }

  async function measure(phase: "scan" | "retest") {
    if (pending.current || (phase === "retest" && (!revision || !run || !review))) return;
    const parsed = scopeSchema.safeParse(phase === "scan" ? draft : review?.scope);
    if (!parsed.success) { setError("Choose at least one viewport width and one layout rule."); return; }
    const value = review ?? newReview();
    pending.current = true;
    setBusy(phase);
    setError("");
    setNotice(phase === "scan" ? "Measuring the original screen…" : "Measuring the corrected copy…");
    try {
      const measured = await scan(phase === "scan" ? originalHtml : correctedHtml, parsed.data, fixtureRevision, fixtureTarget,
        phase === "scan" ? "Original scan " + (value.runs.length + 1) : "Retest " + (value.retests.length + 1));
      if (phase === "scan") {
        save({ ...value, scope: parsed.data, runs: [...value.runs, measured], activeRetestId: null });
        setWidth(measured.results.find(result => result.status === "fail")?.width ?? parsed.data.widths[0]);
        setFindingId("");
        setMode("Original");
        scopeDialog.current?.close();
      } else if (revision && run) {
        save({ ...value, activeRetestId: measured.id,
          retests: [...value.retests, { ...measured, revisionId: revision.id, originalRunId: run.id }] });
      }
      setNotice(measured.label + " complete.");
    } catch (cause) {
      setError((cause instanceof Error ? cause.message : "The measurement failed.") + " You can retry.");
      setNotice("");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  function apply() {
    if (!review || !selected.length || invalidFix) return;
    const next = { id: crypto.randomUUID(), fixIds: [...chosen], previousRevisionId: revision?.id ?? null };
    save({ ...review, revisions: [...review.revisions, next], activeRevisionId: next.id, activeRetestId: null });
    setChosen([]);
    setMode("Compare");
    setNotice("Applied to a copy. Retest to verify this revision.");
  }

  function exportReview() {
    if (!run || (format !== "md" && !passed)) return;
    const markdown = report(run, issues, manual, patch(applied), retest, passed, review?.languageCases);
    if (format === "md") download("release-qa-review.md", markdown, "text/markdown");
    if (format === "html") download("release-qa-corrected.html", correctedHtml, "text/html");
    if (format === "full") download("release-qa-handoff.html", handoff(markdown, correctedHtml, activeWidth), "text/html");
  }

  const startSample = () => { setView("sample"); if (!review) { setReview(newReview()); openScope(defaults); } };

  return <>
    {view === "landing" ? <Landing navigate={navigate} startSample={startSample} /> :
    <DashboardFrame view={view} navigate={navigate}>
      {view === "upload" ? <UploadReview key={selectedUpload?.id ?? "new"} initial={selectedUpload} onBack={() => setView("reviews")}
        onSaved={value => setUploadedReviews(items => [value, ...items.filter(item => item.id !== value.id)].slice(0, 3))} /> :
      view === "overview" ? <Overview review={review} navigate={setView} startSample={startSample} /> :
      view === "reviews" ? <section className="dashboard-page"><div className="page-title"><div><h1>Reviews</h1><p>Open a review or start with an HTML screen.</p></div><button className="primary" onClick={() => navigate("upload")}>Upload HTML</button></div>
        <div className="panel"><h2>{workflow.title} · Gujarati sample</h2><p>{run ? `${(retest ?? run).results.filter(item => item.status === "pass").length} of ${(retest ?? run).results.length} current checks passed${passed ? " · verified" : ""}` : "Not run yet"}</p>
          <button onClick={() => { setView("sample"); if (!review) setReview(newReview()); }}>Open sample review</button></div>
        {uploadedReviews.map(item => <div className="panel uploaded-list-item" key={item.id}><h2>{item.name}</h2><p>{item.locale === "gu" ? "Gujarati" : "Tamil"} · {item.run.scope.widths.join(", ")}px · {item.run.results.filter(result => result.status === "pass").length}/{item.run.results.length} checks passed</p>
          <button onClick={() => { setSelectedUpload(item); setView("upload"); }}>Open uploaded review</button></div>)}</section> :
      view === "handoffs" ? <section className="dashboard-page"><h1>Handoffs</h1><p>Export files from a completed review.</p>
        <div className="panel"><h2>{workflow.title}</h2><p>{run ? passed ? "Verified retest available." : "Review instructions available. Corrected exports need a passing retest." : "Run the sample review to create a handoff."}</p>
          {run ? <button onClick={() => setView("sample")}>Open export options</button> : <button onClick={startSample}>Run sample review</button>}</div></section> :
      view === "billing" || view === "organization" ? <section className="dashboard-page"><h1>{view === "billing" ? "Billing" : "Organization"}</h1>
        <p>{view === "billing" ? "Manage the workspace, subscription, prepaid credits, and AI usage." : "Sign in to manage your shared workspace."}</p>
        <SharedWorkspace review={null} localBusy={false} onLoad={() => {}} /></section> : <>
      <div className="sample-toolbar"><button onClick={() => setView("reviews")}>← All reviews</button>
        {run && <button disabled={!!busy} onClick={() => { setPresent(!present); setMode(revision || chosen.length ? "Compare" : "Original"); }}>
          {present ? "Exit present mode" : "Present"}</button>}</div>
      <div role="status" className="sr-only">{notice}</div>
      {storage && <p className="message">{storage}</p>}
      {!review ? <section className="welcome">
        <span className="badge">Bundled HTML sample</span>
        <h1>Review multilingual screens before release.</h1>
        <p>Measure layout, compare fixes, and share a verified handoff.</p>
        <button className="primary" onClick={() => { setReview(newReview()); openScope(defaults); }}>Try Gujarati Asset Survey</button>
        {recent && <button onClick={() => { setReview(recent); setDraft(recent.scope); }}>Resume {workflow.title}</button>}
      </section> : <>
        <section className="page-title">
          <div><p className="eyebrow">Bundled HTML sample</p><h1>{workflow.title}</h1>
            <p>{workflow.states.find(state => state.id === scope.stateId)?.title} · {scope.locale === "gu" ? "Gujarati" : scope.locale} · {scope.widths.length} widths</p>
          </div>
          {!present && <button className={run ? "" : "primary"} disabled={!!busy} onClick={() => openScope(scope)}>{run ? "Edit scope" : "Set scope and run"}</button>}
        </section>
        {!present && <div className="stages" aria-label="Review progress">
          <span data-done={!!run}>Review</span><span data-done={!!chosen.length || !!revision}>Compare fixes</span>
          <span data-done={!!revision}>Apply to a copy</span><span data-done={passed}>Retest</span><span data-done={passed}>Export</span>
        </div>}
        {error && busy !== "scan" && <p role="alert" className="message">{error}</p>}
        <div className={present ? "present" : "workspace"}>
          {!present && <aside className="panel rail" aria-label="Findings">
            <h2>Findings <span className="count">{issues.length}</span></h2>
            {!run && <p>Run the scoped checks to find layout issues.</p>}
            {run && !issues.length && <p>{run.results.every(result => result.status === "pass") ? "No layout issues found." : "No failures found. Check for unavailable results."}</p>}
            {issues.map(item => <button key={item.id} className="finding" aria-pressed={item.id === activeFinding?.id} onClick={() => {
              setFindingId(item.id); setWidth(item.evidence[0].width); setMode("Original");
            }}><strong>{item.title}</strong><small>{item.evidence.map(result => result.width).join(", ")}px · {item.severity}</small></button>)}
            <div className="manual"><h3>Manual review</h3>{manual.map(item => <p key={item.id}>{item.title}<br/><small>{item.status}</small></p>)}</div>
          </aside>}
          <Preview widths={scope.widths} width={activeWidth} onWidth={setWidth} mode={mode} onMode={setMode}
            original={originalHtml} proposed={present && revision ? correctedHtml : proposedHtml}
            hasProposed={!!candidate.length} selector={activeFinding?.selector} />
          {!present && <Inspector finding={activeFinding} fixes={fixes} chosen={chosen} busy={!!busy} conflict={invalidFix}
            onChoose={id => { setChosen(previous => {
              const option = fixes.find(fix => fix.id === id);
              return previous.includes(id) ? previous.filter(item => item !== id) :
                [...previous.filter(item => !activeFinding?.fixIds.includes(item)), ...(option ? [id] : [])];
            }); setMode("Compare"); }}
            onApply={apply} onUndo={() => {
              if (!review || !revision) return;
              const index = review.revisions.indexOf(revision);
              const previous = revision.previousRevisionId === undefined
                ? review.revisions[index - 1]?.id ?? null
                : revision.previousRevisionId;
              save({ ...review, activeRevisionId: previous, activeRetestId: null });
              setChosen([]); setMode(previous ? "Compare" : "Original");
              setNotice(previous ? "Previous revision restored. Retest to verify it." : "Original restored.");
            }} onRetest={() => void measure("retest")} hasRevision={!!revision} hasRun={!!run} css={patch(candidate)} onNotice={setNotice} />}
        </div>
        {run && !present && <>
          <Results run={run} retest={retest} passed={passed} />
        </>}
        {!present && review.runs.length + review.retests.length > (run ? 1 : 0) &&
          <details className="panel history"><summary>Measurement history</summary>
            {[...review.runs, ...review.retests].map(item => <details key={item.id}>
              <summary>{item.label} · {item.scope.widths.join(", ")}px · {item.fixtureRevision} / {item.ruleVersion}</summary>
              <Results run={item} passed={false} archive />
            </details>)}
          </details>}
        {run && !present && <>
          <footer className="panel export">
            <div><h2>Export handoff</h2><p>{passed ? "Objective layout checks verified. Human review is still pending." : "Corrected outputs unlock after a passing retest."}</p></div>
            <div className="controls"><select aria-label="Export format" value={format} onChange={event => setFormat(event.target.value)}>
              <option value="md">Review instructions</option><option value="html" disabled={!passed}>Corrected HTML</option><option value="full" disabled={!passed}>Full handoff</option>
            </select><button className="primary" disabled={format !== "md" && !passed} onClick={exportReview}>Download</button></div>
          </footer>
        </>}
        {!present && <LanguageReview cases={review.languageCases ?? []} locale={scope.locale} disabled={!!busy}
          onChange={languageCases => save({ ...review, languageCases })} />}
      </>}
      <div hidden={present}>
        <SharedWorkspace review={run ? review : null} languageCases={review?.languageCases ?? []} localBusy={!!busy}
          onLoad={value => { save(value); setChosen([]); setFindingId(""); setMode("Original"); }}
          onApplySuggestion={review ? (caseId, suggestion) => {
            save({ ...review, languageCases: (review.languageCases ?? []).map(item =>
              item.id === caseId && item.copy !== suggestion ? { ...item, copy: suggestion, status: "pending" } : item) });
            setNotice("Suggestion applied. A person still needs to approve the wording.");
          } : undefined} />
      </div>
      </>}
    </DashboardFrame>}
    <dialog ref={scopeDialog} onCancel={event => { if (pending.current) event.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void measure("scan"); }}>
        <div className="section-head"><h2>Review scope</h2><button type="button" disabled={!!busy} onClick={() => scopeDialog.current?.close()}>Close</button></div>
        <p>{workflow.states.find(state => state.id === draft.stateId)?.title} · Gujarati</p>
        <button type="button" disabled={!!busy} onClick={() => setDraft(defaults)}>Mobile readability preset</button>
        <fieldset disabled={!!busy}><legend>Viewport widths</legend><div className="checks">{widths.map(item =>
          <label key={item}><input type="checkbox" checked={draft.widths.includes(item)} onChange={event => {
            const checked = event.target.checked;
            setDraft(value => ({ ...value, widths: checked ? [...value.widths, item].sort((a, b) => a - b) : value.widths.filter(width => width !== item) }));
          }}/>{item}px</label>)}</div></fieldset>
        <fieldset disabled={!!busy}><legend>Layout rules</legend>{(Object.keys(rules) as RuleId[]).map(id =>
          <label key={id}><input type="checkbox" checked={draft.rules.includes(id)} onChange={event => {
            const checked = event.target.checked;
            setDraft(value => ({ ...value, rules: checked ? [...value.rules, id] : value.rules.filter(rule => rule !== id) }));
          }}/>{rules[id]}</label>)}</fieldset>
        <p>Grammar · Needs human review</p>
        {error && <p role="alert" className="message">{error}</p>}
        <button className="primary" disabled={!!busy}>{busy === "scan" ? "Measuring…" : error ? "Retry scan" : "Run QA"}</button>
      </form>
    </dialog>
  </>;
}
