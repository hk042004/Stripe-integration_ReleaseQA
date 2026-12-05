"use client";

import { useState } from "react";
import { rules, widths, type RuleId, type Run, type Scope } from "../lib/contract";
import { scan } from "../lib/measurement";
import { prepareUpload, type PreparedUpload } from "../lib/upload";
import { Preview, Results } from "./workspace";
import { SharedWorkspace } from "./shared-workspace";
import { saveUploadedReview, type SavedUpload } from "../lib/upload-repository";

const names = { gu: "Gujarati", ta: "Tamil" } as const;

export function UploadReview({ onBack, initial, onSaved }: { onBack: () => void; initial?: SavedUpload | null; onSaved: (value: SavedUpload) => void }) {
  const [step, setStep] = useState(initial ? 4 : 1);
  const [upload, setUpload] = useState<PreparedUpload | null>(initial?.upload ?? null);
  const [locale, setLocale] = useState<"gu" | "ta" | "">(initial?.locale ?? "");
  const [chosenWidths, setChosenWidths] = useState<number[]>(initial?.run.scope.widths ?? [360, 390]);
  const [chosenRules, setChosenRules] = useState<RuleId[]>(initial?.run.scope.rules ?? ["clipping", "overflow"]);
  const [name, setName] = useState(initial?.name ?? "");
  const [run, setRun] = useState<Run | null>(initial?.run ?? null);
  const [width, setWidth] = useState(initial?.run.scope.widths[0] ?? 360);
  const [activeId, setActiveId] = useState(initial?.id ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function take(file?: File) {
    if (!file) return;
    setError("");
    try {
      const prepared = await prepareUpload(file);
      setUpload(prepared);
      setLocale(prepared.detected ?? "");
      setName(prepared.title);
      setRun(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The file could not be read."); }
  }

  function next() {
    setError("");
    if (step === 1 && !upload) return setError("Choose an HTML file to continue.");
    if (step === 2 && (!locale || !upload?.counts[locale])) return setError("Choose a language that appears in the uploaded page.");
    if (step === 3 && (!chosenWidths.length || !chosenRules.length)) return setError("Choose at least one width and one rule.");
    setStep(value => value + 1);
  }

  async function start() {
    if (!upload || !locale || !name.trim() || busy) return;
    const scope: Scope = { stateId: "uploaded", locale, widths: [...chosenWidths].sort((a, b) => a - b), rules: chosenRules };
    setBusy(true); setError("");
    try {
      // A static, script-free iframe is measured at each selected width.
      const measured = await scan(upload.html, scope, "upload", () => "html", name.trim(), true);
      setRun(measured);
      setWidth(scope.widths[0]);
      try {
        const saved: SavedUpload = { id: activeId || crypto.randomUUID(), name: name.trim(), locale, upload, run: measured, savedAt: new Date().toISOString() };
        saveUploadedReview(saved);
        setActiveId(saved.id);
        onSaved(saved);
      } catch { setError("Review completed, but browser storage is full or unavailable. Keep this tab open to retain it."); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The review could not be completed."); }
    finally { setBusy(false); }
  }

  const toggleWidth = (value: number) => setChosenWidths(items => items.includes(value) ? items.filter(item => item !== value) : [...items, value]);
  const toggleRule = (value: RuleId) => setChosenRules(items => items.includes(value) ? items.filter(item => item !== value) : [...items, value]);

  return <section className="upload-flow">
    <div className="page-title"><div><p className="eyebrow">New review</p><h1>{run ? name : "Upload an HTML screen"}</h1>
      <p>{run ? `${names[locale as "gu" | "ta"]} · ${run.scope.widths.length} widths` : "Choose a file, language, widths and rules."}</p></div>
      <button onClick={onBack}>Back to sample</button></div>
    {!run ? <div className="panel upload-card">
      <ol className="upload-steps"><li data-active={step === 1}>Upload</li><li data-active={step === 2}>Language</li>
        <li data-active={step === 3}>Checks</li><li data-active={step === 4}>Confirm</li></ol>
      {step === 1 && <><h2>Upload your HTML screen</h2><p>One self-contained .html or .htm file, up to 1 MB.</p>
        <label className="upload-drop">Choose HTML file<input type="file" accept=".html,.htm,text/html" onChange={event => void take(event.target.files?.[0])}/></label>
        {upload && <><p><strong>{upload.name}</strong> · {upload.removed} unsafe or external elements removed</p>
          <Preview widths={[360]} width={360} onWidth={() => {}} mode="Original" onMode={() => {}}
            original={upload.html} proposed={upload.html} hasProposed={false}/></>}</>}
      {step === 2 && <><h2>Which language is this screen in?</h2><p>Gujarati and Tamil are available for this review.</p>
        {(["gu", "ta"] as const).map(item => <label className="option" key={item}><input type="radio" name="locale" checked={locale === item}
          onChange={() => setLocale(item)}/>{names[item]} · {upload?.counts[item] ?? 0} characters</label>)}</>}
      {step === 3 && <><h2>Widths and rules</h2><fieldset><legend>Viewport widths</legend><div className="checks">{widths.map(item =>
        <label key={item}><input type="checkbox" checked={chosenWidths.includes(item)} onChange={() => toggleWidth(item)}/>{item}px</label>)}</div></fieldset>
        <fieldset><legend>Layout rules</legend>{(Object.keys(rules) as RuleId[]).map(item => <label className="option" key={item}>
          <input type="checkbox" checked={chosenRules.includes(item)} onChange={() => toggleRule(item)}/>{rules[item]}</label>)}</fieldset>
        <p>Grammar and tone still require a fluent human reviewer.</p></>}
      {step === 4 && <><h2>Confirm and run</h2><label>Review name <input className="upload-name" value={name} maxLength={100}
        onChange={event => setName(event.target.value)}/></label><p>{upload?.name} · {locale && names[locale]} · {chosenWidths.join(", ")}px</p>
        <p>The original file stays on your computer. The cleaned copy is measured in this browser.</p></>}
      {error && <p className="message" role="alert">{error}</p>}
      <div className="controls upload-actions"><button disabled={step === 1 || busy} onClick={() => { setError(""); setStep(value => value - 1); }}>Back</button>
        {step < 4 ? <button className="primary" onClick={next}>Continue</button> :
          <button className="primary" disabled={busy || !name.trim()} onClick={() => void start()}>{busy ? "Measuring…" : "Run review"}</button>}</div>
    </div> : <><p className="message">Uploaded screens support layout measurements and AI grammar review. Automated fixes and shared saving for uploads are still being connected.</p>
      <div className="upload-results"><Preview widths={run.scope.widths} width={width} onWidth={setWidth} mode="Original" onMode={() => {}}
        original={upload!.html} proposed={upload!.html} hasProposed={false}/>
        <Results run={run} passed={false}/></div>
      <SharedWorkspace review={null} localBusy={busy} onLoad={() => {}} languageCases={[{
        id: "uploaded-screen-copy", locale: locale as "gu" | "ta", title: name,
        copy: upload!.copy, guidance: "Review grammar, tone, and naturalness of the translated interface copy.", status: "pending",
      }]}/>
      <div className="controls"><button onClick={() => { setRun(null); setStep(3); }}>Edit scope and rerun</button>
        <button onClick={() => { setUpload(null); setLocale(""); setName(""); setRun(null); setActiveId(""); setStep(1); }}>Start another upload</button></div></>}
  </section>;
}
