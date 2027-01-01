// Ranking quality of search_capabilities over the real built-in and example
// manifests. The floors are regression guards a little under what the ranking
// scored when they were set (see docs/SEARCH-BENCHMARK.md); they say nothing
// about how often a model picks the right tool.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { benchCatalog, evaluate, loadSet } from "../scripts/search-bench.mjs";
import { buildIndex, searchCapabilities, tokens } from "../src/modules/search.js";

const mods = await benchCatalog();

for (const [set, floor] of [["dev", { top1: 0.88, top3: 0.92, mrr: 0.91, falsePositive: 0.07 }], ["holdout", { top1: 0.8, top3: 0.87, mrr: 0.84, falsePositive: 0.14 }]]) {
  test(`search benchmark, ${set} set: ranking and false matches stay within bounds`, async (t) => {
    const { all } = evaluate(mods, await loadSet(set));
    t.diagnostic(JSON.stringify(all));
    for (const key of ["top1", "top3", "mrr"]) assert.ok(all[key] >= floor[key], `${key} ${all[key]} < ${floor[key]}`);
    assert.ok(all.falsePositive <= floor.falsePositive, `false matches ${all.falsePositive} > ${floor.falsePositive}`);
  });
}

test("words: scripts are split, widths and traditional/simplified folded, function words dropped", () => {
  assert.deepEqual(tokens("用ngspice"), tokens("用 ngspice"));
  assert.ok(tokens("９Ｖ分出３Ｖ").includes("9v"), "full width is folded and a number-unit run stays one word");
  assert.deepEqual(tokens("並聯電路"), tokens("并联电路"));
  assert.deepEqual(tokens("畫一個圓"), tokens("畫圓"));
  assert.deepEqual(tokens("the resistors"), ["resistor"]);
});

test("one shared character, a generic word or a single description word among others is not a match", () => {
  const index = buildIndex(mods);
  const total = (query) => searchCapabilities(index, { query }).total;
  for (const query of ["今天天氣如何", "寫一封信給朋友", "幫我訂晚餐", "order a pizza"]) assert.equal(total(query), 0, query);
  assert.ok(total("圓") > 0, "a one-character query still searches for that character");
  assert.ok(total("照片") > 0, "a generic word alone still searches for it");
});

test("the ranking code names no module or capability", async () => {
  const code = (await readFile(new URL("../src/modules/search.js", import.meta.url), "utf8")).replace(/\/\/.*$/gm, "").toLowerCase();
  for (const mod of mods) {
    const names = [mod.manifest.id.toLowerCase(), ...mod.manifest.capabilities.map((c) => c.id).filter((id) => id.includes("_"))];
    for (const name of names) assert.ok(!code.includes(name), name);
  }
});
