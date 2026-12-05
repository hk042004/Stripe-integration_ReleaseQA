import { ruleVersion, type RuleId, type Run, type Scope } from "./contract";

function elementSelector(element: Element): string {
  if (element.id) return "#" + CSS.escape(element.id);
  const parts: string[] = [];
  for (let node: Element | null = element; node && node.tagName.toLowerCase() !== "html"; node = node.parentElement) {
    const tag = node.tagName.toLowerCase();
    const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.tagName === node!.tagName) : [];
    parts.unshift(tag + (siblings.length > 1 ? ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")" : ""));
    if (parts.length >= 5) break;
  }
  return parts.join(" > ");
}

function visibleClipping(doc: Document) {
  let worst: Element | null = null;
  let excess = 0;
  for (const element of doc.body.querySelectorAll("*")) {
    if (!element.textContent?.trim() || !element.getClientRects().length) continue;
    const style = doc.defaultView!.getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" ||
      !["hidden", "clip"].includes(style.overflowX) && !["hidden", "clip"].includes(style.overflowY)) continue;
    const difference = element.scrollWidth - element.clientWidth;
    if (difference > excess + 1 && element.clientWidth > 0) { worst = element; excess = difference; }
  }
  return worst;
}

export async function scan(html: string, scope: Scope, fixtureRevision: string, target: (rule: RuleId) => string, label: string,
  discoverClipping = false): Promise<Run> {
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
        const discovered = discoverClipping && rule === "clipping" ? visibleClipping(doc) : null;
        const element = discovered ?? (discoverClipping && rule === "clipping" ? doc.documentElement : doc.querySelector(target(rule)));
        const selector = discovered ? elementSelector(discovered) : discoverClipping && rule === "clipping" ? "html" : target(rule);
        const measured = element?.scrollWidth ?? null;
        const allowed = element?.clientWidth ?? null;
        results.push({ rule, width, selector, measured, allowed,
          status: measured === null || !allowed ? "unavailable" : measured > allowed ? "fail" : "pass" });
      }
    }
    return { id: crypto.randomUUID(), label, scope, fixtureRevision, ruleVersion, results };
  } finally { frame.remove(); }
}
