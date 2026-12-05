import type { FixOption } from "./contract";

export function conflicts(options: FixOption[]) {
  const writes = new Map<string, string>();
  for (const option of options) {
    const mobile = { ...option.properties, ...option.mobileProperties };
    for (const [scope, properties] of [["desktop", option.properties], ["mobile", mobile]] as const) {
      for (const [property, value] of Object.entries(properties)) {
        const key = [scope, option.selector, property].join("|");
        if (writes.has(key) && writes.get(key) !== value) return true;
        writes.set(key, value);
      }
    }
  }
  return false;
}

export function patch(options: FixOption[]) {
  const block = (selector: string, properties: Record<string, string>) =>
    [selector + " {", ...Object.entries(properties).map(([key, value]) => "  " + key + ": " + value + ";"), "}"].join("\n");
  return options.flatMap(option => [
    block(option.selector, option.properties),
    ...(option.mobileProperties ? ["@media (max-width: 599px) {\n" + block(option.selector, option.mobileProperties) + "\n}"] : []),
  ]).join("\n");
}

export function patchedHtml(html: string, css: string) {
  return css ? html.replace("</head>", () => "<style>\n" + css + "\n</style></head>") : html;
}
