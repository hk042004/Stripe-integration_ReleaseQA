import type { Finding, FixOption, RuleId, Run, Scope, Workflow } from "./contract";
import { rules, widths } from "./contract";
import { gujaratiFontLicense, gujaratiWoff2 } from "./gujarati-font";
import { patchedHtml } from "./patch";
import { survey } from "./survey";

export const fixtureRevision = "survey-2";
export const workflow: Workflow = {
  id: "asset-survey", title: "Asset Survey", states: [{ id: "review", title: "Survey review", locale: "gu" }],
};
export const defaults: Scope = { stateId: "review", locale: "gu", widths, rules: ["clipping", "overflow"] };
const font = `
/* ${gujaratiFontLicense} */
@font-face {
  font-family: "Noto Sans Gujarati";
  font-weight: 100 900;
  src: url(data:font/woff2;base64,${gujaratiWoff2}) format("woff2");
  unicode-range: U+0951-0952,U+0964-0965,U+0A80-0AFF,U+200C-200D,U+20B9,U+25CC,U+A830-A839;
}
body { font-family: "Noto Sans Gujarati", system-ui, sans-serif; }
`;
export const fixture = {
  html: patchedHtml(survey, font),
  targets: { clipping: ".survey-cta", overflow: "html" },
};
export const manual = [{ id: "grammar", title: "Grammar and wording", status: "Needs human review" }];
const common = {
  width: "auto", "max-width": "100%", "min-height": "44px",
  "white-space": "normal", "overflow-wrap": "anywhere", overflow: "visible",
};
export const fixes: FixOption[] = [
  { id: "wrap", title: "Wrap label", selector: fixture.targets.clipping, properties: common,
    effect: "Shows the entire approved label.", tradeoff: "Keeps the action right-aligned.", recommended: true },
  { id: "wide", title: "Full-width mobile CTA", selector: fixture.targets.clipping, properties: common,
    mobileProperties: { width: "100%" }, effect: "Gives the label the full row below 600px.",
    tradeoff: "Makes the action more visually prominent on mobile." },
];

export function findings(run: Run): Finding[] {
  return run.scope.rules.flatMap(rule => {
    const evidence = run.results.filter(result => result.rule === rule && result.status === "fail");
    if (!evidence.length) return [];
    const clipping = rule === "clipping";
    return [{
      id: rule, rule, severity: "blocker", title: clipping ? "Button label is clipped" : rules[rule],
      selector: evidence[0].selector, evidence, evidenceRef: run.id,
      cause: clipping ? "The button has a fixed mobile width and keeps the label on one line." : "Content extends beyond the viewport.",
      reproduction: "Open the original at an affected width and inspect the element.",
      instructions: clipping ? "Allow the label to wrap. Confirm the full label fits and the page has no horizontal scrolling at every scoped width."
        : "Inspect the widest elements and retest horizontal scrolling at every scoped width.",
      fixIds: clipping ? fixes.map(fix => fix.id) : [],
    }];
  });
}

export function fixtureTarget(rule: RuleId) {
  return fixture.targets[rule];
}
