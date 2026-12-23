import { exportBundle, importBundle } from "../src/bundle.js";
import { createWorkspace, clearWorkspaces } from "../src/workspace.js";
import { intakeImage } from "../src/storage.js";
import { clearImages } from "../src/image-store.js";
import { labelPoints } from "../src/regions/picture.js";
// #116 A2a: region sets as UVA records of their own.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { join } from "node:path";
import { createRegionStore, withoutRejected, summarize, largestSimpleLoop, regionsFromDetections, REGION_LIMITS } from "../src/regions/store.js";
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

test("a pinched or spurred outline is cut to its main loop, and what cannot be kept is counted", () => {
  // a square with a one-pixel spur, and the same square pinched to a small second loop
  const spur = [[0.1, 0.1], [0.5, 0.1], [0.7, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]];
  assert.deepEqual(largestSimpleLoop(spur), [[0.5, 0.1], [0.5, 0.5], [0.1, 0.5], [0.1, 0.1]]);
  const pinched = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.3], [0.6, 0.35], [0.6, 0.25], [0.5, 0.3], [0.5, 0.5], [0.1, 0.5]];
  assert.equal(largestSimpleLoop(pinched).length, 5);
  // three squares touching corner to corner: the 4x4 one wins although the two 3x3 ones together are larger
  const sq = (x, y, side) => [[x / 20, y / 20], [(x + side) / 20, y / 20], [(x + side) / 20, (y + side) / 20], [x / 20, (y + side) / 20]];
  const [a, b, c] = [sq(1, 1, 4), sq(5, 5, 3), sq(8, 8, 3)];
  const chain = [a[0], a[1], a[2], b[1], b[2], c[1], c[2], c[3], b[2], b[3], a[2], a[3]];
  const kept = largestSimpleLoop(chain);
  assert.deepEqual([...kept].sort(), [...a].sort(), JSON.stringify(kept));
  assert.equal(largestSimpleLoop([[0, 0], [1, 1], [1, 0], [0, 1]]), null, "edges that cross are not repaired");
  const poly = (points) => ({ mark: { type: "polyline", points: points.map(([x, y]) => ({ x, y })) } });
  const r = regionsFromDetections([poly(spur), poly([[0, 0], [1, 1], [1, 0], [0, 1]]), { mark: { type: "rect" } }, {}]);
  assert.deepEqual([r.regions.length, r.skipped, r.trimmed], [1, 3, 1]);
});

test("MCP: detect regions and save them as a set", { timeout: 180000 }, async (t) => {
  const storage = await mkdtemp(join(tmpdir(), "region-legacy-")), beta = await mkdtemp(join(tmpdir(), "region-uva-"));
  t.after(() => Promise.all([rm(storage, { recursive: true, force: true }), rm(beta, { recursive: true, force: true })]));
  const s = await startCanvasStoreServer(storage, beta);
  t.after(() => s.kill());
  // 120 dark squares on white: more than detect_features lists by default.
  const dots = Array.from({ length: 120 }, (_, i) => `<rect x="${10 + (i % 12) * 30}" y="${10 + Math.floor(i / 12) * 30}" width="16" height="16" fill="#000"/>`).join("");
  const data = (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="380" height="320"><rect width="380" height="320" fill="#fff"/>${dots}</svg>`)).png().toBuffer()).toString("base64");
  const imageId = (await s.call("upload_visual_image", { total: data.length, offset: 0, data, fileName: "dots.png" })).structuredContent.imageId;
  const made = (await s.call("create_region_set", { imageId, detect: { params: { polarity: "dark" } }, commandId: "d1" })).structuredContent;
  assert.deepEqual([made.regions, made.detection.saved, made.detection.skipped, made.detection.overLimit], [120, 120, 0, 0]);
  const again = (await s.call("create_region_set", { imageId, detect: { params: { polarity: "dark" } }, commandId: "d1" })).structuredContent;
  assert.equal(again.regionSetId, made.regionSetId);
  const page = (await s.call("get_region_set", { regionSetId: made.regionSetId, limit: 1 })).structuredContent;
  assert.equal(page.items[0].origin, "engine");
  assert.equal(page.provenance.engine, "regions");
  const drawn = await s.call("get_region_set", { regionSetId: made.regionSetId, limit: 1, picture: true });
  const picture = drawn.content.find((c) => c.type === "image");
  assert.ok(picture.data.length <= 100_000);
  const { data: pixels, info } = await sharp(Buffer.from(picture.data, "base64")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  // the first square's left edge is outlined in yellow
  const at = (x, y) => { const i = (Math.round(y * info.height) * info.width + Math.round(x * info.width)) * 3; return [pixels[i], pixels[i + 1], pixels[i + 2]]; };
  // the picture is black and white, so any coloured pixel across the first square's left edge is the outline
  assert.ok(Array.from({ length: 41 }, (_, i) => at((8 + i / 10) / 380, 18 / 320)).some(([r, , b]) => r - b > 30), "outline drawn");
  assert.equal((await s.raw("create_region_set", { imageId })).isError, true);
});

test("edits apply together under the expected revision, keep ids unique and can be undone step by step", async () => {
  const records = fakeRecords(), store = createRegionStore({ records });
  const made = await make(store, { regions: [{ outline: square(0.1, 0.1, 0.1), class: "a", confidence: 0.5 }, { outline: square(0.3, 0.1, 0.1), class: "a" }, { outline: square(0.5, 0.5, 0.2) }] });
  const edit = (rev, commandId, operations) => store.edit({ id: made.id, expectedRevision: rev, commandId, operations });
  const merged = await edit(1, "e1", [{ op: "merge", ids: ["r1", "r2"], region: { outline: square(0.1, 0.1, 0.3) } }]);
  assert.deepEqual(merged.record.regions.map((r) => [r.id, r.class, r.parents]), [["r3", undefined, undefined], ["r4", "a", ["r1", "r2"]]]);
  const split = await edit(2, "e2", [{ op: "split", id: "r4", regions: [{ outline: square(0.1, 0.1, 0.1) }, { outline: square(0.3, 0.1, 0.1) }] }, { op: "update", id: "r3", class: "b", outline: square(0.6, 0.6, 0.1) }]);
  assert.deepEqual(split.added, ["r5", "r6"]);
  const replay = await edit(2, "e2", [{ op: "split", id: "r4", regions: [{ outline: square(0.1, 0.1, 0.1) }, { outline: square(0.3, 0.1, 0.1) }] }, { op: "update", id: "r3", class: "b", outline: square(0.6, 0.6, 0.1) }]);
  assert.deepEqual([replay.status, replay.added], ["already-applied", ["r5", "r6"]]);
  await assert.rejects(edit(2, "e3", [{ op: "delete", ids: ["r5"] }]), /revision 3/);
  // all or none: the second operation fails, so the first does not happen
  await assert.rejects(edit(3, "e4", [{ op: "delete", ids: ["r5"] }, { op: "delete", ids: ["r99"] }]), /no region r99/);
  await assert.rejects(edit(3, "e2", [{ op: "delete", ids: ["r5"] }]), /different change/);
  assert.equal((await store.read(made.id)).revision, 3);
  const u1 = await store.undo({ id: made.id, expectedRevision: 3, commandId: "u1" });
  assert.equal(u1.undid, "e2");
  assert.deepEqual(u1.record.regions, merged.record.regions);
  const u2 = await store.undo({ id: made.id, expectedRevision: 4, commandId: "u2" });
  assert.deepEqual(u2.record.regions, made.regions);
  await assert.rejects(store.undo({ id: made.id, expectedRevision: 5, commandId: "u3" }), /no change left/);
  const again = await edit(5, "e5", [{ op: "add", region: { outline: square(0.8, 0.8, 0.1) } }]);
  assert.deepEqual(again.added, ["r7"], "an undone id is not given out again");
  assert.equal((await make(store, { commandId: undefined })).revision, 1);
});

test("history never pushes a set past its size limit", async () => {
  const records = fakeRecords(), store = createRegionStore({ records });
  const big = (shift) => Array.from({ length: 1000 }, (_, i) => ({ outline: Array.from({ length: 16 }, (_, k) => ({ x: 0.5 + (0.3 + shift) * Math.cos(k / 16 * 2 * Math.PI) + i * 1e-6, y: 0.5 + (0.3 + shift) * Math.sin(k / 16 * 2 * Math.PI) })) }));
  const made = await make(store, { regions: big(0), commandId: "c" });
  let revision = 1;
  for (let n = 1; n <= 3; n++) {
    const operations = made.regions.slice(0, 100 * n).map((r, i) => ({ op: "update", id: r.id, outline: big(n / 100)[i].outline }));
    ({ record: { revision } } = await store.edit({ id: made.id, expectedRevision: revision, commandId: "e" + n, operations }));
    assert.ok(JSON.stringify(records.map.get(made.id)).length <= REGION_LIMITS.recordBytes);
  }
  const record = records.map.get(made.id);
  assert.equal(record.history[0].kind, "create");
  assert.equal(record.history.at(-1).commandId, "e3");
  assert.equal((await make(store, { regions: big(0), commandId: "c" })).id, made.id);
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
  const changed = (await s.call("edit_region_set", { regionSetId: turned.regionSetId, expectedRevision: 1, commandId: "m1", derivedViewId: view.derivedViewId, operations: [{ op: "add", region: { outline: square(0.5, 0.5, 0.1) } }] })).structuredContent;
  assert.deepEqual([changed.revision, changed.added], [2, ["r2"]]);
  const stale = await s.raw("edit_region_set", { regionSetId: turned.regionSetId, expectedRevision: 1, commandId: "m2", operations: [{ op: "delete", ids: ["r1"] }] });
  assert.match(stale.content[0].text, /revision 2/);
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
  assert.equal(mapped.items.length, 2);
  const undone = (await s.call("edit_region_set", { regionSetId: turned.regionSetId, expectedRevision: 2, commandId: "m3", operations: [{ op: "undo" }] })).structuredContent;
  assert.deepEqual([undone.revision, undone.regions], [3, 1]);
  assert.equal((await s.call("get_region_set", { imageId })).structuredContent.sets.length, 2);
  const missing = await s.raw("get_region_set", { regionSetId: "rs:0000000000000000" });
  assert.equal(missing.isError, true);
});

test("a region's number sits inside that region, not on another number", () => {
  const square = (a, b) => [[a, a], [b, a], [b, b], [a, b]];
  const [ring, inner] = labelPoints([{ outline: square(0.1, 0.9), holes: [square(0.3, 0.7)] }, { outline: square(0.4, 0.6) }], 1, () => [0.02, 0.02]);
  const within = ([x, y], a, b) => x > a && x < b && y > a && y < b;
  assert.ok(within(ring, 0.1, 0.9) && !within(ring, 0.3, 0.7), String(ring));
  assert.ok(within(inner, 0.4, 0.6), String(inner));
  // two regions covering the same place still get two places
  const [a, b] = labelPoints([{ outline: square(0.1, 0.9) }, { outline: square(0.1, 0.9) }], 1, () => [0.02, 0.02]);
  assert.ok(Math.abs(a[0] - b[0]) >= 0.04 || Math.abs(a[1] - b[1]) >= 0.04, String([a, b]));
});

test("a person's verdicts need the current revision, apply once and survive an undo of another change", async () => {
  const store = createRegionStore({ records: fakeRecords() });
  const made = await make(store, { regions: [{ outline: square(0.1, 0.1, 0.1) }, { outline: square(0.3, 0.1, 0.1) }] });
  await store.edit({ id: made.id, expectedRevision: 1, commandId: "e1", operations: [{ op: "update", id: "r1", class: "a" }] });
  const review = (rev, commandId, verdicts) => store.review({ id: made.id, expectedRevision: rev, commandId, verdicts });
  await assert.rejects(review(1, "v0", [{ id: "r2", verdict: "confirmed" }]), /revision 2/);
  await assert.rejects(review(2, "v0", [{ id: "r9", verdict: "confirmed" }]), /no region r9/);
  const done = await review(2, "v1", [{ id: "r2", verdict: "confirmed" }]);
  assert.deepEqual([done.record.revision, done.record.regions.map((r) => r.verification)], [3, ["unverified", "confirmed"]]);
  assert.equal((await review(2, "v1", [{ id: "r2", verdict: "confirmed" }])).status, "already-applied");
  await assert.rejects(review(3, "v1", [{ id: "r2", verdict: "rejected" }]), /different change/);
  const undone = await store.undo({ id: made.id, expectedRevision: 3, commandId: "u1" });
  assert.equal(undone.undid, "e1");
  assert.equal(undone.record.regions[1].verification, "confirmed");
  const changed = await store.edit({ id: made.id, expectedRevision: 4, commandId: "e2", operations: [{ op: "update", id: "r2", class: "b" }] });
  assert.equal(changed.record.regions[1].verification, "unverified");
});

test("a bundle carries the region sets of its images; importing checks them again and does not double them", async () => {
  const data = (await sharp({ create: { width: 320, height: 200, channels: 3, background: "#228844" } }).png().toBuffer());
  const entry = await intakeImage(data, { source: "test" });
  const store = createRegionStore({ records: fakeRecords() });
  const made = await store.create({ source: { imageId: entry.imageId, sourceAssetSha256: "a".repeat(64), derivedViewId: "dv:0123456789abcdef" }, provenance: { engine: "manual" },
    regions: [{ outline: square(0.1, 0.1, 0.2), class: "grain" }, { outline: square(0.5, 0.5, 0.2) }] });
  await store.review({ id: made.id, expectedRevision: 1, commandId: "v1", verdicts: [{ id: "r1", verdict: "confirmed" }] });
  await store.edit({ id: made.id, expectedRevision: 2, commandId: "e1", operations: [{ op: "delete", ids: ["r2"] }] });
  const ws = (await createWorkspace({ items: [{ set: entry.imageId }] })).workspace.id;
  const built = await exportBundle(ws, { regionSets: (ids) => store.exportSets(ids) });
  assert.equal(built.manifest.extras.regionSets.length, 1);

  clearImages(); clearWorkspaces();
  const got = await importBundle(built.buffer);
  assert.equal(got.extras.regionSets.length, 1);
  const [set] = got.extras.regionSets;
  assert.equal(set.imageId, entry.imageId);
  assert.deepEqual(set.view, { derivedViewId: "dv:0123456789abcdef" });
  const again = await importBundle(built.buffer);
  assert.deepEqual([again.repeated, again.extras.regionSets], [true, got.extras.regionSets], "a repeated import can still store sets that failed the first time");
  const there = createRegionStore({ records: fakeRecords() });
  const restore = () => there.restore({ source: { imageId: set.imageId, sourceAssetSha256: set.sourceAssetSha256 }, regions: set.regions, nextRegion: set.nextRegion, provenance: set.provenance });
  const first = await restore();
  assert.deepEqual(first.record.regions.map((r) => [r.id, r.verification, r.class]), [["r1", "confirmed", "grain"]]);
  assert.equal(first.record.nextRegion, 3, "a deleted id is not given out again");
  assert.equal((await restore()).existed, true);
  // the same outlines with another id, value or next id are another set
  const variant = (change) => there.restore({ source: { imageId: set.imageId, sourceAssetSha256: set.sourceAssetSha256 }, provenance: set.provenance, nextRegion: set.nextRegion, regions: set.regions, ...change });
  for (const change of [{ regions: [{ ...set.regions[0], id: "r7" }] }, { regions: [{ ...set.regions[0], confidence: 0.9 }] }, { nextRegion: 9 }]) assert.equal((await variant(change)).existed, false, JSON.stringify(change));
  // a retry of the same bundle finds its own set again, even after an edit
  const from = { ...set.provenance, importedFrom: { bundleId: "b1", regionSetId: "s1" } };
  const made1 = await variant({ provenance: from, nextRegion: 20 });
  assert.equal((await variant({ provenance: from, nextRegion: 21, retry: true })).record.id, made1.record.id);
  // a set that was only found equal remembers the bundle too, and another original is another set
  const other = { ...set.provenance, importedFrom: { bundleId: "b2", regionSetId: "s1" } };
  const reused = await variant({ provenance: other });
  assert.equal(reused.existed, true);
  await there.edit({ id: reused.record.id, expectedRevision: reused.record.revision, commandId: "c-reused", operations: [{ op: "update", id: "r1", class: "void" }] });
  assert.equal((await variant({ provenance: other, retry: true })).record.id, reused.record.id);
  assert.equal((await there.restore({ source: { imageId: set.imageId, sourceAssetSha256: "b".repeat(64), ...set.view }, provenance: set.provenance, nextRegion: set.nextRegion, regions: [{ ...set.regions[0], confidence: 0.5 }] })).existed, false);
  // an edit that lands while an import is noting the set is not written over
  const before = await there.read(reused.record.id);
  const [, noted] = await Promise.all([
    there.edit({ id: before.id, expectedRevision: before.revision, commandId: "c-meanwhile", operations: [{ op: "update", id: "r1", class: "crack" }] }),
    variant({ provenance: { ...set.provenance, importedFrom: { bundleId: "b3", regionSetId: "s1" } }, regions: before.regions, nextRegion: before.nextRegion }),
  ]);
  assert.equal(noted.existed, true);
  const after = await there.read(before.id);
  assert.deepEqual([after.revision, after.regions[0].class, after.imports.length], [before.revision + 1, "crack", 2]);
  // every region deleted: still a set, and it travels
  const empty = await variant({ regions: [], nextRegion: 4 });
  assert.deepEqual([empty.existed, empty.record.regions, empty.record.nextRegion], [false, [], 4]);
  await assert.rejects(there.restore({ source: first.record.source, provenance: {}, regions: [{ id: "r1", outline: square(0.9, 0.9, 0.5) }] }), /outside the image/);
  await assert.rejects(there.restore({ source: first.record.source, provenance: {}, regions: [{ id: "x", outline: square(0.1, 0.1, 0.1) }] }), /region id/);
});

test("what a person rejected is remembered, through edits, and does not come back from a rerun", async () => {
  const store = createRegionStore({ records: fakeRecords() });
  const made = await make(store, { regions: [{ outline: square(0.1, 0.1, 0.2) }, { outline: square(0.5, 0.5, 0.2) }] });
  await store.review({ id: made.id, expectedRevision: 1, commandId: "v1", verdicts: [{ id: "r1", verdict: "rejected" }] });
  // as the engine gives outlines: [x, y] pairs
  const again = [square(0.105, 0.1, 0.2), square(0.5, 0.5, 0.2), square(0.1, 0.1, 0.1)].map((o) => ({ outline: o.map((p) => [p.x, p.y]) }));
  const rerun = async () => withoutRejected(again, await store.rejectedOutlines(source.imageId));
  assert.deepEqual([(await rerun()).dropped, (await rerun()).kept.length], [1, 2], "nearly the same outline is the same one; a much smaller one is not");
  await store.edit({ id: made.id, expectedRevision: 2, commandId: "e1", operations: [{ op: "delete", ids: ["r1"] }] });
  assert.equal((await rerun()).dropped, 1, "deleting it does not forget it");
  const [carried] = await store.exportSets([source.imageId]);
  const there = createRegionStore({ records: fakeRecords() });
  await there.restore(carried);
  assert.equal((await there.rejectedOutlines(source.imageId)).length, 1);
  await make(there, { regions: [{ outline: square(0.1, 0.1, 0.2) }] }).then((m) => there.review({ id: m.id, expectedRevision: 1, commandId: "v2", verdicts: [{ id: "r1", verdict: "confirmed" }] }));
  assert.equal((await there.rejectedOutlines(source.imageId)).length, 0, "a later confirmation of the shape wins");
});

test("undoing the change that drew a rejected region does not forget the rejection", async () => {
  const store = createRegionStore({ records: fakeRecords() });
  const made = await make(store, { regions: [{ outline: square(0.1, 0.1, 0.2) }] });
  await store.edit({ id: made.id, expectedRevision: 1, commandId: "e1", operations: [{ op: "add", region: { outline: square(0.5, 0.5, 0.2) } }] });
  await store.review({ id: made.id, expectedRevision: 2, commandId: "v1", verdicts: [{ id: "r2", verdict: "rejected" }] });
  await store.undo({ id: made.id, expectedRevision: 3, commandId: "u1" });
  assert.equal((await store.read(made.id)).regions.length, 1);
  assert.equal((await store.rejectedOutlines(source.imageId)).length, 1);
});
