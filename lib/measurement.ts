import { ruleVersion, type RuleId, type Run, type Scope } from "./contract";

export async function scan(html: string, scope: Scope, fixtureRevision: string, target: (rule: RuleId) => string, label: string): Promise<Run> {
  const results: Run["results"] = [];
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: "fixed", left: "-20000px", top: "0", height: "650px", border: "0" });
  frame.style.width = scope.widths[0] + "px";
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("The preview or its fonts did not load.")), 7000);
      frame.onload = async () => {
        try {
          const doc = frame.contentDocument;
          if (!doc?.body) throw new Error("The preview could not be read.");
          await doc.fonts.ready;
          resolve();
        } catch (error) { reject(error); }
        finally { window.clearTimeout(timeout); }
      };
      frame.srcdoc = html;
      try {
        document.body.append(frame);
      } catch (error) {
        window.clearTimeout(timeout);
        reject(error);
      }
    });
    const doc = frame.contentDocument!;
    for (const width of scope.widths) {
      frame.style.width = width + "px";
      await new Promise(requestAnimationFrame);
      if (frame.contentWindow?.innerWidth !== width) throw new Error("Could not set the requested viewport.");
      for (const rule of scope.rules) {
        const selector = target(rule);
        const element = doc.querySelector(selector);
        const measured = element?.scrollWidth ?? null;
        const allowed = element?.clientWidth ?? null;
        results.push({ rule, width, selector, measured, allowed,
          status: measured === null || !allowed ? "unavailable" : measured > allowed ? "fail" : "pass" });
      }
    }
    return { id: crypto.randomUUID(), label, scope, fixtureRevision, ruleVersion, results };
  } finally { frame.remove(); }
}
