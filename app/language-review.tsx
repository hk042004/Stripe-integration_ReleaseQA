import { useState, type FormEvent } from "react";
import { languageCaseSchema, languageCaseStatuses, type LanguageCase } from "../lib/contract";

export function LanguageReview({ cases, locale, onChange, disabled }: {
  cases: LanguageCase[]; locale: string; onChange: (cases: LanguageCase[]) => void; disabled: boolean;
}) {
  const [editing, setEditing] = useState<LanguageCase | null>(null);
  const [error, setError] = useState("");

  function edit(item: LanguageCase) {
    setEditing(item);
    setError("");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || disabled) return;
    const parsed = languageCaseSchema.safeParse(editing);
    if (!parsed.success) {
      setError("Enter a language code such as gu or hi-IN, a case title, and review instructions.");
      return;
    }
    const item = parsed.data;
    onChange(cases.some(previous => previous.id === item.id)
      ? cases.map(previous => previous.id === item.id ? item : previous)
      : [...cases, item]);
    setEditing(null);
  }

  return <section className="panel language-review" aria-labelledby="language-review-title">
    <div className="section-head">
      <h2 id="language-review-title">Language review</h2>
      <button disabled={disabled || !!editing || cases.length >= 50} onClick={() => edit({
        id: crypto.randomUUID(), locale, title: "", copy: "", guidance: "", status: "pending",
      })}>Add language case</button>
    </div>
    <p>Record wording, grammar, and other checks for a human reviewer.</p>
    {cases.map(item => <article key={item.id} className="language-case">
      <div className="section-head">
        <h3>{item.title} <small>· {item.locale}</small></h3>
        <button disabled={disabled || !!editing} aria-label={"Edit " + item.title} onClick={() => edit(item)}>Edit</button>
      </div>
      {item.copy && <p lang={item.locale} className="language-copy">{item.copy}</p>}
      <p className="language-copy">{item.guidance}</p>
      <label>Status <select disabled={disabled || !!editing} value={item.status} aria-label={"Status for " + item.title}
        onChange={event => {
          const status = languageCaseSchema.shape.status.parse(event.target.value);
          onChange(cases.map(previous => previous.id === item.id ? { ...previous, status } : previous));
        }}>
        {Object.entries(languageCaseStatuses).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
      </select></label>
    </article>)}
    {editing && <form onSubmit={submit} className="language-form">
      <label>Language code<input required value={editing.locale} maxLength={40}
        onChange={event => setEditing({ ...editing, locale: event.target.value, status: "pending" })} /></label>
      <label>Case title<input required value={editing.title} maxLength={100}
        onChange={event => setEditing({ ...editing, title: event.target.value })} /></label>
      <label>Expected wording<textarea lang={editing.locale} dir="auto" value={editing.copy} maxLength={4000}
        onChange={event => setEditing({ ...editing, copy: event.target.value, status: "pending" })} /></label>
      <label>Review instructions<textarea required dir="auto" value={editing.guidance} maxLength={2000}
        onChange={event => setEditing({ ...editing, guidance: event.target.value, status: "pending" })} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="controls">
        <button className="primary" disabled={disabled}>Save language case</button>
        <button type="button" onClick={() => setEditing(null)}>Cancel</button>
      </div>
    </form>}
  </section>;
}
