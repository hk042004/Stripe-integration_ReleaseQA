export type PreparedUpload = {
  name: string; html: string; title: string; detected: "gu" | "ta" | null;
  counts: { gu: number; ta: number }; removed: number; copy: string;
};

const external = /(?:https?:)?\/\//i;

export async function prepareUpload(file: File): Promise<PreparedUpload> {
  if (!/\.html?$/i.test(file.name)) throw new Error("Choose an .html or .htm file.");
  if (!file.size || file.size > 1024 * 1024) throw new Error("The HTML file must be between 1 byte and 1 MB.");
  const source = await file.text();
  if (!/<\s*(html|body|main|section|div|p|button|h1)\b/i.test(source)) throw new Error("This file does not look like an HTML page.");
  const doc = new DOMParser().parseFromString(source, "text/html");
  let removed = 0;
  doc.querySelectorAll("script,noscript,iframe,frame,frameset,object,embed,applet,portal,base,meta[http-equiv],form").forEach(node => { node.remove(); removed++; });
  doc.querySelectorAll("link").forEach(node => { node.remove(); removed++; });
  for (const element of doc.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      const key = attribute.name.toLowerCase();
      const value = attribute.value;
      if (key.startsWith("on") || ["src", "href", "srcset", "poster", "action", "formaction", "xlink:href", "background", "data"].includes(key) &&
        (external.test(value) || /^\s*(javascript|vbscript|data:text\/html):/i.test(value))) {
        element.removeAttribute(attribute.name); removed++;
      }
      if (key === "style" && /@import|url\s*\(/i.test(value)) { element.removeAttribute(attribute.name); removed++; }
    }
  }
  doc.querySelectorAll("style").forEach(node => {
    const before = node.textContent ?? "";
    const after = before.replace(/@import[^;]*;/gi, "").replace(/url\s*\([^)]*\)/gi, "none");
    if (before !== after) { node.textContent = after; removed++; }
  });
  doc.querySelectorAll("svg,math").forEach(node => { node.remove(); removed++; });
  const text = (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("This page has no visible text to review.");
  const gu = (text.match(/[\u0A80-\u0AFF]/g) ?? []).length;
  const ta = (text.match(/[\u0B80-\u0BFF]/g) ?? []).length;
  const language = doc.documentElement.lang.toLowerCase();
  const detected = language.startsWith("gu") && gu ? "gu" : language.startsWith("ta") && ta ? "ta" : gu >= 6 && gu >= ta ? "gu" : ta >= 6 ? "ta" : null;
  const title = (doc.title || file.name.replace(/\.html?$/i, "")).trim().slice(0, 80);
  return { name: file.name, html: "<!doctype html>\n" + doc.documentElement.outerHTML, title, detected, counts: { gu, ta }, removed, copy: text.slice(0, 4000) };
}
