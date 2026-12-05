import { expect, test } from "@playwright/test";
import { fixes } from "../lib/fixture";
import { conflicts } from "../lib/patch";
import { verified, type Retest } from "../lib/contract";

test("only combines patches with compatible writes at every breakpoint", () => {
  const [wrap, wide] = fixes;
  const independent = { ...wrap, id: "independent", properties: { "font-weight": "650" } };
  expect(conflicts([wrap, independent])).toBe(false);
  expect(conflicts([wrap, wide])).toBe(true);
  expect(conflicts([wide, { ...wide, id: "same", properties: { ...wide.properties } }])).toBe(false);
});

test("verification requires one consistent passing measurement for every scoped check", () => {
  const retest: Retest = {
    id: "retest", originalRunId: "original", revisionId: "revision", label: "Retest",
    fixtureRevision: "survey-2", ruleVersion: "layout-1",
    scope: { stateId: "review", locale: "gu", widths: [360], rules: ["clipping"] },
    results: [{ rule: "clipping", width: 360, status: "pass", selector: ".survey-cta", measured: 144, allowed: 150 }],
  };
  expect(verified(retest)).toBe(true);
  expect(verified({ ...retest, results: [] })).toBe(false);
  expect(verified({ ...retest, results: [...retest.results, ...retest.results] })).toBe(false);
  expect(verified({ ...retest, results: [{ ...retest.results[0], measured: 151 }] })).toBe(false);
});
