// #116 A2a: region sets as UVA records of their own.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegionStore, summarize, REGION_LIMITS } from "../src/regions/store.js";
import { startCanvasStoreServer } from "./helpers/canvas-store-server.js";

const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const fakeRecords = () => {
  const map = new Map();
  return { map, read: async (k, id) => (map.has(id) ? structuredClone(map.get(id)) : null), list: async () => [...map.keys()], write: async (k, id, v) => { map.set(id, structuredClone(v)); } };
};
const source = { imageId: "img:0123456789abcdef", sourceAssetSha256: "a".repeat(64) };
const make = (store, extra = {}) => store.create({ source, provenance: { engine: "manual" }, regions: [{ outline: square(0.1, 0.1, 0.2), class: "grain" }], ...extra });

test("a set is created unverified, with stable ids and a summary", async () => {
  const store = createRegionStore({ records: fakeRecords() });
  const record = await make(store, { regions: [{ outline: square(0.1, 0.1, 0.2), class: "grain", holes: [square(0.15, 0.15, 0.05)] }, { outline: square(0.5, 0.5, 0.1), confidence: 0.4 }] });
  assert.deepEqual(record.regions.map((r) => [r.id, r.verification, r.origin]), [["r1", "unverified", "assistant"], ["r2", "unverified", "assistant"]]);
  const s = summarize(record);
  assert.equal(s.regions, 2);
  assert.deepEqual(s.classes, { grain: 1 });
  assert.ok(Math.abs(s.summedAreaFraction - (0.04 - 0.0025 + 0.01)) < 1e-6);
  assert.deepEqual(await store.list({ imageId: source.imageId }), [s]);
  assert.deepEqual(await store.list({ imageId: "img:ffffffffffffffff" }), []);
});

test("bad regions and limits are refused, never clamped", async () => {
  const records = fakeRecords(), store = createRegionStore({ records, total: 1 });
  const refused = (regions, pattern) => assert.rejects(make(store, { regions }), pattern);
  await refused([], /at least one/);
  await refused([{ outline: square(0.9, 0.9, 0.2) }], /outside the image/);
  await refused([{ outline: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }] }], /at least 3/);
  await refused([{ outline: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] }], /no area/);
  await refused([{ outline: square(0, 0, 0.5), confidence: 2 }], /confidence/);
  await refused([{ outline: [{ x: 0, y: 0 }, { x: 0.6, y: 0.4 }, { x: 0.6, y: 0 }, { x: 0, y: 0.2 }] }], /itself/);
  const pts = (list) => list.map(([x, y]) => ({ x, y }));
  await refused([{ outline: pts([[0, 0], [1, 1], [0, 1], [0.5, 0.5], [1, 0.2]]) }], /itself/);
  await refused([{ outline: pts([[0, 0], [0.5, 0], [0.2, 0], [0.2, 0.3]]) }], /itself/);
  await refused([{ outline: pts([[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.1]]) }], /itself/);
  const outer = square(0.1, 0.1, 0.5);
  await refused([{ outline: square(0, 0, 0.1), holes: [square(0.5, 0.5, 0.4)] }], /not inside/);
  await refused([{ outline: outer, holes: [square(0.4, 0.4, 0.4)] }], /not inside/);
  await refused([{ outline: outer, holes: [outer] }], /not inside/);
  await refused([{ outline: outer, holes: [square(0.2, 0.2, 0.2), square(0.3, 0.3, 0.2)] }], /holes overlap/);
  await refused([{ outline: outer, holes: [square(0.2, 0.2, 0.3), square(0.3, 0.3, 0.1)] }], /holes overlap/);
  await refused(Array.from({ length: REGION_LIMITS.regions + 1 }, () => ({ outline: square(0, 0, 0.5) })), /at most 1000/);
  assert.equal(records.map.size, 0);
  await make(store);
  await assert.rejects(make(store), /most region sets/);
});

test("any class name is counted, and collinear points are not a fault", async () => {
  const store = createRegionStore({ records: fakeRecords() });
  const names = ["constructor", "toString", "__proto__", "__proto__"];
  const record = await make(store, { regions: names.map((name) => ({ class: name, outline: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.1 }, { x: 0.3, y: 0.1 }, { x: 0.3, y: 0.3 }, { x: 0.1, y: 0.3 }] })) });
  assert.deepEqual(Object.entries(summarize(record).classes), [["constructor", 1], ["toString", 1], ["__proto__", 2]]);
});

test("a repeated commandId answers with the first set", async () => {
  const records = fakeRecords(), store = createRegionStore({ records });
  const a = await make(store, { commandId: "c1" }), b = await make(store, { commandId: "c1" });
  assert.equal(a.id, b.id);
  assert.equal(records.map.size, 1);
  await assert.rejects(make(store, { commandId: "c1", regions: [{ outline: square(0, 0, 0.3) }] }), /different change/);
});

test("MCP: save 1000 regions, page them, keep them across restarts", { timeout: 180000 }, async (t) => {
  const storage = await mkdtemp(join(tmpdir(), "region-legacy-")), beta = await mkdtemp(join(tmpdir(), "region-uva-"));
  t.after(() => Promise.all([rm(storage, { recursive: true, force: true }), rm(beta, { recursive: true, force: true })]));
  let s = await startCanvasStoreServer(storage, beta, { idle: "1" });
  const imageId = await s.upload("#335577");
  // 1000 regions of 16 points each: the largest set the tool is meant for.
  const regions = Array.from({ length: 1000 }, (_, i) => ({ outline: Array.from({ length: 16 }, (_, k) => ({ x: (i % 40) / 40 + 0.0123 + 0.01 * Math.cos(k / 16 * 2 * Math.PI), y: Math.floor(i / 40) / 26 + 0.0123 + 0.01 * Math.sin(k / 16 * 2 * Math.PI) })), class: "grain" }));
  const made = (await s.call("create_region_set", { imageId, regions, commandId: "bulk" })).structuredContent;
  assert.equal(made.regions, 1000);
  const view = (await s.call("process_image", { imageId, geometry: [{ op: "rotate", degrees: 180 }], sampling: { mode: "native" } })).structuredContent;
  const turned = (await s.call("create_region_set", { imageId, derivedViewId: view.derivedViewId, regions: [{ outline: square(0.1, 0.1, 0.2) }] })).structuredContent;
  await s.stop();

  s = await startCanvasStoreServer(storage, beta, { idle: "1" });
  t.after(() => s.kill());
  const last = (await s.call("get_region_set", { regionSetId: made.regionSetId, offset: 990 })).structuredContent;
  assert.equal(last.items.length, 10);
  assert.equal(last.items.at(-1).id, "r1000");
  assert.equal(last.nextOffset, null);
  const mapped = (await s.call("get_region_set", { regionSetId: turned.regionSetId })).structuredContent;
  assert.ok(mapped.items[0].outline.every(([x, y]) => x > 0.69 && y > 0.69), "a region read off a turned view lands on the source image: " + JSON.stringify(mapped.items[0].outline));
  assert.equal(mapped.source.derivedViewId, view.derivedViewId);
  assert.equal((await s.call("get_region_set", { imageId })).structuredContent.sets.length, 2);
  const missing = await s.raw("get_region_set", { regionSetId: "rs:0000000000000000" });
  assert.equal(missing.isError, true);
});
