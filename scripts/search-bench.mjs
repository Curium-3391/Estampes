// Offline quality benchmark for search_capabilities. Deterministic: manifests in, numbers out.
// Usage: node scripts/search-bench.mjs [dev|holdout|all] [--failures] [--json]
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModuleHost } from "../src/modules/index.js";
import { buildIndex, searchCapabilities } from "../src/modules/search.js";

const root = fileURLToPath(new URL("..", import.meta.url));

// Every built-in module plus the example packages, all enabled, so that each has something to lose to.
export async function benchCatalog() {
  const dir = await mkdtemp(join(tmpdir(), "estampes-bench-"));
  const host = await createModuleHost({ storageDir: dir, coreVersion: "0.22.0", canvases: { ensure: async () => {}, create: async () => {}, save: async () => {} } });
  const mods = host.registry.list().map((m) => ({ manifest: m.manifest, record: { ...m.record, state: "enabled" } }));
  for (const name of (await readdir(join(root, "examples/modules"))).sort()) {
    const manifest = JSON.parse(await readFile(join(root, "examples/modules", name, "module.json"), "utf8"));
    mods.push({ manifest, record: { state: "enabled", granted: manifest.permissions } });
  }
  await rm(dir, { recursive: true, force: true });
  return mods;
}

export const loadSet = async (name) => JSON.parse(await readFile(join(root, "tests/fixtures/search-bench", name + ".json"), "utf8"));

const short = (id) => id.split(".").pop().replace(/^keywords$/, "keywords");
const accepts = (accept, r) => accept.some((a) => { const [m, c] = a.split("/"); return short(r.module) === m && (c === "*" || c === r.capability); });

export function evaluate(mods, cases) {
  const index = buildIndex(mods);
  const rows = cases.map((c) => {
    const page = searchCapabilities(index, { query: c.query, limit: 25 });
    const rank = c.accept.length ? page.results.findIndex((r) => accepts(c.accept, r)) + 1 : 0;
    return { ...c, total: page.total, rank, top: page.results.slice(0, 3).map((r) => short(r.module) + "/" + r.capability) };
  });
  const measure = (list) => {
    const pos = list.filter((r) => r.accept.length), neg = list.filter((r) => !r.accept.length);
    const share = (xs, f) => (xs.length ? xs.filter(f).length / xs.length : null);
    return {
      positives: pos.length, top1: share(pos, (r) => r.rank === 1), top3: share(pos, (r) => r.rank >= 1 && r.rank <= 3),
      mrr: pos.length ? pos.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / pos.length : null,
      missed: pos.filter((r) => !r.total).length,
      negatives: neg.length, falsePositive: share(neg, (r) => r.total > 0),
      falseCircuit: share(neg, (r) => r.top.some((t) => t.startsWith("pavane"))),
    };
  };
  const by = (key) => Object.fromEntries([...new Set(rows.map((r) => r[key]))].map((v) => [v, measure(rows.filter((r) => r[key] === v))]));
  return { all: measure(rows), byLang: by("lang"), byType: by("type"), rows };
}

const pct = (x) => (x === null ? "-" : (x * 100).toFixed(1));
const line = (name, m) => `${name.padEnd(10)} pos ${String(m.positives).padStart(3)}  top1 ${pct(m.top1).padStart(5)}  top3 ${pct(m.top3).padStart(5)}  mrr ${m.mrr === null ? "-" : m.mrr.toFixed(3)}  empty ${m.missed}  | neg ${String(m.negatives).padStart(3)}  fp ${pct(m.falsePositive).padStart(5)}  fp-circuit(top3) ${pct(m.falseCircuit)}`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const which = process.argv[2]?.startsWith("--") || !process.argv[2] ? "dev" : process.argv[2];
  const mods = await benchCatalog();
  for (const set of which === "all" ? ["dev", "holdout"] : [which]) {
    const out = evaluate(mods, await loadSet(set));
    if (process.argv.includes("--json")) { console.log(JSON.stringify({ set, ...out })); continue; }
    console.log(`== ${set} (${mods.length} modules)`);
    console.log(line("all", out.all));
    for (const [k, v] of Object.entries({ ...out.byLang, ...out.byType })) console.log(line(k, v));
    if (process.argv.includes("--failures")) {
      for (const r of out.rows) if (r.accept.length ? r.rank !== 1 : r.total) console.log(`  ${r.lang} ${r.type} ${JSON.stringify(r.query)} rank=${r.rank} total=${r.total} top=${r.top.join(" ")}`);
    }
  }
  process.exit(0);
}
