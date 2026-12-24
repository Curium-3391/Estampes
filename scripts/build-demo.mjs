#!/usr/bin/env node
// Builds the static online demo (demo/) into a folder any static host can
// serve, such as GitHub Pages: the real canvas widget, the server modules the
// demo's in-page backend imports, and zod. No bundler and no new dependency.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inlineWorkbench } from "../src/surface/widget-source.js";
import { CATALOGS } from "../src/i18n/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(process.argv[2] ?? join(ROOT, "dist", "demo"));
const write = (path, text) => { mkdirSync(dirname(join(OUT, path)), { recursive: true }); writeFileSync(join(OUT, path), text); };

rmSync(OUT, { recursive: true, force: true });
cpSync(join(ROOT, "demo"), OUT, { recursive: true });

const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const widget = inlineWorkbench(readFileSync(join(ROOT, "public", "visual-surface.html"), "utf8").replaceAll("__ESTAMPES_VERSION__", version));
// The workbench, shape tools, image layers, regions and uploads need the real server: the demo hides them.
write("widget.html", widget.replace("</head>", () => "<style>#wb-bar,#purpose,#draw-tools,#objects,#regions,#upload{display:none!important}</style></head>"));

// Two server modules read the environment or the disk; the demo gets small
// stand-ins. Everything else is copied as it is.
const STAND_INS = {
  "src/config.js": "export const config = { defaultLocale: \"\", localeFromHost: true };\n",
  "src/i18n/index.js": [
    "import { createI18n } from \"./runtime.js\";",
    "import { matchLocale as matchIn } from \"./widget-runtime.js\";",
    "export const CATALOGS = " + JSON.stringify(CATALOGS) + ";",
    "export const LOCALES = Object.keys(CATALOGS);",
    "export const matchLocale = (tag) => matchIn(tag, LOCALES);",
    "export const DEFAULT_LOCALE = matchLocale(globalThis.DEMO_LOCALE) ?? \"en\";",
    "const made = new Map();",
    "export function i18nFor(locale = DEFAULT_LOCALE) {",
    "  const l = matchLocale(locale) ?? DEFAULT_LOCALE;",
    "  if (!made.has(l)) made.set(l, createI18n(CATALOGS, l, l === \"en\" ? [] : [\"en\"]));",
    "  return made.get(l);",
    "}",
    "export const t = (key, params, locale = DEFAULT_LOCALE) => i18nFor(locale).t(key, params);",
    "",
  ].join("\n"),
};

// Copy the modules the demo's own scripts reach, following relative imports.
const IMPORT = /^(?:import|export)\b[^"'`;()=]*?\bfrom\s*["']([^"']+)["']|^import\s*["']([^"']+)["']/gm;
const seen = new Set();
function follow(path, text) {
  for (const [, from, bare] of text.matchAll(IMPORT)) {
    const spec = from ?? bare;
    if (!spec.startsWith(".")) {
      if (spec !== "zod" && spec !== "node:crypto") throw new Error("demo cannot run " + path + ": it imports " + spec);
      continue;
    }
    const target = relative(OUT, resolve(OUT, dirname(path), spec)).replaceAll("\\", "/");
    if (!target.startsWith("src/") || seen.has(target)) continue;
    seen.add(target);
    const source = STAND_INS[target] ?? readFileSync(join(ROOT, target), "utf8");
    write(target, source);
    follow(target, source);
  }
}
for (const file of readdirSync(join(ROOT, "demo"))) if (file.endsWith(".js")) follow(file, readFileSync(join(ROOT, "demo", file), "utf8"));

cpSync(join(ROOT, "node_modules", "zod"), join(OUT, "vendor", "zod"), {
  recursive: true,
  filter: (path) => !/\.(cjs|cts|ts|map|md)$/.test(path) && !path.endsWith(join("zod", "src")),
});
cpSync(join(ROOT, "public", "estampes-icon.png"), join(OUT, "icon.png"));
write(".nojekyll", "");
console.log("demo built in " + relative(process.cwd(), OUT) + " (" + seen.size + " server modules)");
