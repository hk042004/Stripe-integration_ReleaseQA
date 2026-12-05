import { ruleVersion, sameScope, verified, type Review } from "./contract";
import { fixtureRevision, fixes } from "./fixture";
import { conflicts } from "./patch";

export function activeEvidence(review?: Review | null) {
  const run = review?.runs.findLast(item => sameScope(item.scope, review.scope) &&
    item.fixtureRevision === fixtureRevision && item.ruleVersion === ruleVersion);
  const revision = review?.activeRevisionId === undefined
    ? review?.revisions.at(-1)
    : review.revisions.find(item => item.id === review.activeRevisionId);
  const retest = run && revision ? review?.retests.findLast(item => item.originalRunId === run.id &&
    item.revisionId === revision.id && sameScope(item.scope, run.scope) &&
    item.ruleVersion === run.ruleVersion && item.fixtureRevision === run.fixtureRevision &&
    (review.activeRetestId === undefined || review.activeRetestId === item.id)) : undefined;
  const applied = fixes.filter(fix => revision?.fixIds.includes(fix.id));
  const passed = !!applied.length && applied.length === revision?.fixIds.length && !conflicts(applied) && verified(retest);
  return { run, revision, retest, applied, passed };
}
