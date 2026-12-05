import { rules, languageCaseStatuses, type Finding, type LanguageCase, type Retest, type Run } from "./contract";

function markdownText(value: string) {
  return value.replace(/\s+/g, " ").trim()
    .replace(/[&<>]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]!)
    .replace(/[\\`*_\[\]~|]/g, "\\$&");
}

function codeBlock(css: string) {
  const longest = (css.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 2);
  const fence = "`".repeat(longest + 1);
  return "## CSS patch\n" + fence + "css\n" + css + "\n" + fence;
}

export function report(run: Run, findings: Finding[], manual: { title: string; status: string }[], css: string, retest?: Retest, passed = false, languageCases: LanguageCase[] = []) {
  return [
    "# Release QA handoff",
    "Scope: " + markdownText(run.scope.stateId) + " · " + markdownText(run.scope.locale) + " · " + run.scope.widths.join(", ") + "px",
    "Rules: " + run.scope.rules.map(rule => rules[rule]).join(", "),
    "Fixture and rules: " + markdownText(run.fixtureRevision) + " / " + markdownText(run.ruleVersion),
    "Verification: " + (passed ? "Objective checks passed" : retest ? "Remaining blockers" : "Pending retest"),
    "Release approval: Pending",
    ...findings.map(finding => [
      "## " + markdownText(finding.title), "Selector: " + markdownText(finding.selector), "Evidence: " + markdownText(finding.evidenceRef),
      ...[finding.cause, finding.reproduction, finding.instructions].map(markdownText),
    ].join("\n\n")),
    ...[run, ...(retest ? [retest] : [])].map(item => [
      "## " + markdownText(item.label),
      ...item.results.map(result => "- " + rules[result.rule] + " at " + result.width + "px: " + result.status +
        " (" + (result.measured ?? "—") + "px measured / " + (result.allowed ?? "—") + "px allowed)"),
    ].join("\n")),
    "## Manual review\n" + manual.map(item => "- " + markdownText(item.title) + ": " + markdownText(item.status)).join("\n"),
    ...(languageCases.length ? ["## Language review cases", ...languageCases.map(item => [
      "### " + markdownText(item.title) + " · " + markdownText(item.locale),
      languageCaseStatuses[item.status],
      ...(item.copy ? ["Expected wording: " + markdownText(item.copy)] : []),
      "Review instructions: " + markdownText(item.guidance),
    ].join("\n\n"))] : []),
    ...(css ? [codeBlock(css)] : []),
  ].join("\n\n");
}

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function handoff(markdown: string, html: string, width: number) {
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Release QA handoff</title><style>body{font:16px system-ui;margin:2rem}pre{white-space:pre-wrap}section{overflow:auto}iframe{border:1px solid #ccc}</style><h1>Release QA handoff</h1><pre>' +
    escape(markdown) + '</pre><section><h2>Corrected screen</h2><iframe title="Corrected screen" sandbox width="' + width +
    '" height="540" srcdoc="' + escape(html) + '"></iframe></section></html>';
}

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type: type + ";charset=utf-8" }));
  const link = document.createElement("a");
  link.download = name;
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
