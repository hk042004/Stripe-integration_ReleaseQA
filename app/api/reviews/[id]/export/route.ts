import { handoff, report } from "../../../../../lib/export";
import { findings, fixture, manual } from "../../../../../lib/fixture";
import { patch, patchedHtml } from "../../../../../lib/patch";
import { activeEvidence } from "../../../../../lib/review-evidence";
import { reviewContext, type Context } from "../../../../../lib/server/shared-review";
import { apiError, RequestError } from "../../../../../lib/server/supabase";

export async function GET(request: Request, context: Context) {
  try {
    const { id, repository } = await reviewContext(request, context);
    const format = new URL(request.url).searchParams.get("format") ?? "md";
    if (!["md", "html", "full"].includes(format)) throw new RequestError(400, "Choose md, html, or full.");
    const review = await repository.read(id);
    if (!review) throw new RequestError(404, "Shared review not found.");
    const { run, retest, applied, passed } = activeEvidence(review);
    if (!run) throw new RequestError(409, "Run a scan before exporting.");
    if (format !== "md" && !passed) throw new RequestError(409, "Complete a passing retest before exporting the corrected copy.");

    const css = patch(applied);
    const markdown = report(run, findings(run), manual, css, retest, passed, review.languageCases);
    const corrected = patchedHtml(fixture.html, css);
    const content = format === "md" ? markdown : format === "full" ? handoff(markdown, corrected, run.scope.widths[0]) : corrected;
    const filename = format === "md" ? "release-qa-review.md" : format === "full" ? "release-qa-handoff.html" : "release-qa-corrected.html";
    return new Response(content, { headers: {
      "Content-Type": (format === "md" ? "text/markdown" : "text/html") + "; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + filename + '"',
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    } });
  } catch (error) { return apiError(error); }
}
