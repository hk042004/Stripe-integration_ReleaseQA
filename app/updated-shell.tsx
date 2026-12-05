"use client";

import type { ReactNode } from "react";
import type { Review } from "../lib/contract";
import { fixture, workflow } from "../lib/fixture";
import { patchedHtml } from "../lib/patch";
import { activeEvidence } from "../lib/review-evidence";

export type AppView = "landing" | "overview" | "reviews" | "upload" | "sample" | "handoffs" | "billing" | "organization";

const steps = [
  ["Review", "Measure the translated screen at the widths you select."],
  ["Compare fixes", "Inspect the original and a proposed correction side by side."],
  ["Apply to a copy", "Keep the original intact while you test changes."],
  ["Retest", "Run the same checks again against the corrected copy."],
  ["Export", "Share measurements, instructions, and a verified handoff."],
];

export function Landing({ navigate, startSample }: { navigate: (view: AppView) => void; startSample: () => void }) {
  const after = patchedHtml(fixture.html, ".survey-cta{width:auto;max-width:100%;height:auto;white-space:normal;overflow:visible;overflow-wrap:anywhere}");
  return <div className="new-landing">
    <header className="landing-nav"><button className="landing-brand" onClick={() => navigate("landing")}><span>QA</span> Release QA</button>
      <nav aria-label="Page sections"><a href="#how">How it works</a><a href="#handoff">Handoff</a><a href="#pricing">Pricing</a></nav>
      <div className="controls"><button onClick={() => navigate("organization")}>Sign in</button><button className="primary" onClick={() => navigate("upload")}>Upload your HTML</button></div>
    </header>
    <section className="landing-hero"><div><p className="eyebrow">Multilingual release QA</p>
      <h1>Ship translated screens that people can actually read.</h1>
      <p className="landing-lede">Release QA measures clipped labels and sideways scrolling at real phone and desktop widths. Then it gives your developers the evidence to fix them.</p>
      <div className="controls"><button className="primary" onClick={() => navigate("upload")}>Upload your HTML</button><button onClick={startSample}>Try the Gujarati sample</button></div>
      <p>Gujarati and Tamil uploads can be checked now. More languages are coming.</p>
      <div className="landing-proof"><span><b>2</b> languages</span><span><b>4</b> viewport widths</span><span><b>Real</b> DOM measurements</span><span><b>1</b> handoff</span></div>
    </div><div className="landing-demo panel"><div className="section-head"><strong>Gujarati asset survey · 360px</strong><span>Before / after</span></div>
      <div className="landing-frames"><div><b>Before · clipped</b><iframe title="Original Gujarati survey" sandbox="allow-same-origin" srcDoc={fixture.html} width="360" height="380"/></div>
        <div><b>After · wrapped</b><iframe title="Corrected Gujarati survey" sandbox="allow-same-origin" srcDoc={after} width="360" height="380"/></div></div>
      <p>The bundled sample shows the same Gujarati label before and after a layout fix.</p></div></section>
    <section id="how" className="landing-band"><h2>One review, five steps</h2><div className="landing-steps">{steps.map(([name, detail]) =>
      <article className="panel" key={name}><strong>{name}</strong><p>{detail}</p></article>)}</div></section>
    <section id="handoff" className="landing-band landing-handoff"><div><h2>A handoff developers can act on</h2><p>Each finding includes the selector, measurements, cause, reproduction steps, and retest instructions. Corrected exports unlock after a passing retest.</p></div>
      <pre>{`[Release QA] Gujarati label is cut off\nWidth: 360px · Content: 226px · Box: 150px\nSelector: .survey-cta\nRetest: clipped text and page overflow at every width`}</pre></section>
    <section id="pricing" className="landing-band landing-pricing"><h2>AI usage and billing</h2><p>Layout scans are free. AI grammar reviews use a workspace subscription or prepaid credits in Stripe test mode. Review usage before you start an AI action.</p>
      <button className="primary" onClick={() => navigate("billing")}>Open billing setup</button></section>
    <footer className="landing-footer">Release QA · sandbox prototype</footer>
  </div>;
}

const navigation: [AppView, string][] = [
  ["overview", "Overview"], ["reviews", "Reviews"], ["upload", "New review"],
  ["handoffs", "Handoffs"], ["billing", "Billing"], ["organization", "Organization"],
];

export function DashboardFrame({ view, navigate, children }: { view: AppView; navigate: (view: AppView) => void; children: ReactNode }) {
  return <div className="dashboard-shell"><aside className="dashboard-side" aria-label="Main navigation">
    <button className="landing-brand" onClick={() => navigate("landing")}><span>QA</span> Release QA</button>
    <p className="dashboard-org">Release workspace<br/><small>Sandbox</small></p>
    <button className="primary" onClick={() => navigate("upload")}>+ Upload HTML</button>
    <nav>{navigation.map(([id, label]) => <button key={id} aria-current={view === id ? "page" : undefined}
      onClick={() => navigate(id)}>{label}</button>)}</nav>
    <button className="dashboard-home" onClick={() => navigate("landing")}>Product site</button>
  </aside><div className="dashboard-main"><header className="dashboard-mobile"><button className="landing-brand" onClick={() => navigate("overview")}><span>QA</span> Release QA</button>
    <button className="primary" onClick={() => navigate("upload")}>+ Upload</button></header>
    <main>{children}</main></div></div>;
}

export function Overview({ review, navigate, startSample }: { review: Review | null; navigate: (view: AppView) => void; startSample: () => void }) {
  const { run, retest, passed } = activeEvidence(review);
  const current = retest ?? run;
  const failures = current?.results.filter(item => item.status === "fail").length ?? 0;
  return <div className="dashboard-page"><div className="page-title"><div><p className="eyebrow">Workspace</p><h1>Overview</h1><p>Release readiness across your multilingual screens.</p></div>
    <button className="primary" onClick={() => navigate("upload")}>Upload HTML</button></div>
    <div className="dashboard-metrics"><article className="panel"><strong>{run ? 1 : 0}</strong><span>Reviews run</span></article><article className="panel"><strong>{failures}</strong><span>Current layout failures</span></article>
      <article className="panel"><strong>{run?.scope.widths.length ?? 0}</strong><span>Widths checked</span></article></div>
    <div className="dashboard-panels"><section className="panel"><h2>{passed ? "Verified review" : "Needs attention"}</h2>{run ? <><p>{workflow.title} · {passed ? "all scoped checks passed" : `${failures} current failed checks`}</p><button onClick={() => navigate("sample")}>Open review</button></> :
      <><p>No review has been run in this browser yet.</p><button onClick={startSample}>Try the Gujarati sample</button></>}</section>
      <section className="panel"><h2>Start a review</h2><p>Upload a Gujarati or Tamil HTML screen, choose widths and rules, then run layout checks.</p><button onClick={() => navigate("upload")}>New review</button></section></div>
  </div>;
}
