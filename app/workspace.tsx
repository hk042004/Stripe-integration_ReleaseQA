import { rules, type Finding, type FixOption, type Retest, type Run } from "../lib/contract";

type Mode = "Original" | "Proposed" | "Compare";

export function Preview({ widths, width, onWidth, mode, onMode, original, proposed, hasProposed, selector }: {
  widths: number[]; width: number; onWidth: (width: number) => void; mode: Mode; onMode: (mode: Mode) => void;
  original: string; proposed: string; hasProposed: boolean; selector?: string;
}) {
  const shown = mode === "Compare" && hasProposed ? ["Original", "Proposed"] : [hasProposed ? mode : "Original"];
  return <section className="panel preview">
    <div className="section-head"><h2>Screen preview</h2><select aria-label="Preview width" value={width} onChange={event => onWidth(Number(event.target.value))}>
      {widths.map(item => <option key={item} value={item}>{item}px</option>)}
    </select></div>
    <div className="controls modes" aria-label="Preview mode">{(["Original", "Proposed", "Compare"] as const).map(item =>
      <button key={item} disabled={item !== "Original" && !hasProposed} aria-pressed={shown.length === 2 ? item === "Compare" : shown[0] === item}
        onClick={() => onMode(item)}>{item}</button>)}</div>
    <div className="canvas" tabIndex={0} aria-label="Scrollable screen previews">
      <div className="frames">{shown.map(item => <div key={item} className="device">
        <div>{item} <span>{width} × 540</span></div>
        <iframe key={item === "Original" ? selector : item} title={item + " screen"} sandbox="allow-same-origin" srcDoc={item === "Original" ? original : proposed}
          width={width} height={540} onLoad={event => {
            if (!selector || item !== "Original") return;
            const element = event.currentTarget.contentDocument?.querySelector<HTMLElement>(selector);
            if (element) { element.style.outline = "3px solid #d35828"; element.style.outlineOffset = "3px"; }
          }}/>
      </div>)}</div>
    </div>
  </section>;
}

export function Inspector({ finding, fixes, chosen, busy, conflict, onChoose, onApply, onUndo, onRetest, hasRevision, hasRun, css, onNotice }: {
  finding?: Finding; fixes: FixOption[]; chosen: string[]; busy: boolean; conflict: boolean;
  onChoose: (id: string) => void; onApply: () => void; onUndo: () => void; onRetest: () => void;
  hasRevision: boolean; hasRun: boolean; css: string; onNotice: (text: string) => void;
}) {
  const options = fixes.filter(option => finding?.fixIds.includes(option.id));
  const measurements = finding?.evidence.map(item =>
    item.width + "px viewport · " + item.measured + "px measured / " + item.allowed + "px allowed") ?? [];
  async function copy(value: string, title: string) {
    try { await navigator.clipboard.writeText(value); onNotice(title + " copied."); }
    catch { onNotice("Clipboard unavailable. Select and copy the text from the inspector."); }
  }
  return <aside className="panel inspector">
    <h2>Inspector</h2>
    {finding ? <>
      <h3>{finding.title}</h3><p>{finding.cause}</p><code>{finding.selector}</code>
      <ul className="evidence">{measurements.map(item => <li key={item}>{item}</li>)}</ul>
      {options.length ? <fieldset disabled={busy}><legend>Compare fixes</legend>{options.map(option =>
        <label className="option" key={option.id}><input type="radio" name={"fix-" + finding.id} checked={chosen.includes(option.id)} onChange={() => onChoose(option.id)}/>
          <span><strong>{option.title}</strong>{option.recommended && <small> · Recommended</small>}<br/>{option.effect} {option.tradeoff}</span>
        </label>)}</fieldset> : <p>Needs manual investigation. Use the reproduction and retest steps below.</p>}
      {conflict && <p role="alert">Selected fixes conflict. Choose another option before applying.</p>}
      <details><summary>Engineering instructions</summary><p>{finding.reproduction}</p><p>{finding.instructions}</p>{css && <pre>{css}</pre>}</details>
      <div className="controls">
        <button onClick={() => void copy([
          finding.title,
          rules[finding.rule] + " · " + finding.severity,
          "Selector " + finding.selector,
          "Run " + finding.evidenceRef,
          ...measurements,
          finding.cause,
          "Reproduce: " + finding.reproduction,
          "Retest: " + finding.instructions,
        ].join("\n"), "Ticket")}>Copy ticket</button>
        {css && <button onClick={() => void copy(css, "Patch")}>Copy patch</button>}
      </div>
    </> : <p>{hasRun ? "There are no measured findings to inspect." : "Findings and fixes appear after a scan."}</p>}
    {(options.length > 0 || hasRevision) && <div className="controls actions">
      {options.length > 0 && <button className="primary" disabled={!chosen.length || busy || conflict} onClick={onApply}>Apply to a copy</button>}
      {hasRevision && <><button disabled={busy} onClick={onUndo}>Undo</button><button className="primary" disabled={busy || !hasRun} onClick={onRetest}>{busy ? "Measuring…" : "Retest fix"}</button></>}
    </div>}
  </aside>;
}

export function Results({ run, retest, passed, archive }: { run: Run; retest?: Retest; passed: boolean; archive?: boolean }) {
  const relevant = retest ?? run;
  const count = relevant.results.filter(item => item.status === "pass").length;
  const evidence = (item: Run["results"][number] | undefined) => item ?
    <><span className="status" data-status={item.status}>{item.status}</span> {item.measured === null || item.allowed === null ? "—" : item.measured + " / " + item.allowed + "px"}</> : "—";
  return <section className={archive ? "archived-results" : "panel results"}>
    <div className="section-head"><h2>{archive ? run.label : "Measurement results"}</h2><strong>{count} / {relevant.results.length} passed</strong></div>
    {retest && <p>{passed ? "All scoped objective checks passed." : "Remaining blockers or unavailable checks require review."}</p>}
    <div className="table-scroll"><table><thead><tr><th>Width</th><th>Check</th><th>{archive ? "Result" : "Original"}</th>{retest && <th>Corrected</th>}</tr></thead>
      <tbody>{run.results.map(item => <tr key={item.width + item.rule}>
        <td>{item.width}px</td><td>{rules[item.rule]}</td><td>{evidence(item)}</td>
        {retest && <td>{evidence(retest.results.find(result => result.rule === item.rule && result.width === item.width))}</td>}
      </tr>)}</tbody></table></div>
  </section>;
}
