import { expect, test } from "@playwright/test";
import { handoff, report } from "../lib/export";
import type { Run } from "../lib/contract";

test("handoff reports keep review labels and patch fences literal", () => {
  const run: Run = {
    id: "scan", label: "Scan <em>label</em>\n[details](https://example.com)",
    scope: { stateId: "review", locale: "gu", widths: [360], rules: ["clipping"] },
    fixtureRevision: "survey-2", ruleVersion: "layout-1", results: [],
  };
  const css = "/* Example fence\n" + "`".repeat(3) + "\n*/";
  const markdown = report(run, [], [{ title: "*Check wording*", status: "Pending" }], css);
  expect(markdown).toContain("## Scan &lt;em&gt;label&lt;/em&gt; \\[details\\](https://example.com)");
  expect(markdown).toContain("\\*Check wording\\*");
  expect(markdown).toContain("`".repeat(4) + "css\n" + css + "\n" + "`".repeat(4));
  const html = handoff(markdown, '<html lang="gu"><p>સર્વે</p></html>', 360);
  expect(html).not.toContain("<em>");
  expect(html).toContain("&amp;lt;em&amp;gt;");
  expect(html).toContain('sandbox width="360"');
  expect(html).toContain("srcdoc=\"&lt;html lang=&quot;gu&quot;&gt;");
});
