// #242 part 2: scratch image marks live in a scratch layer. Private until published; same ids after.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack } from "./helpers/widget-host.js";
import { unzipFiles } from "../src/zip.js";
import { legacy, context } from "./fixtures/uva-pr1a.mjs";
import { mapLegacyCanvas } from "../src/documents/legacy-shadow.js";
import { projectCanvas } from "../src/uva/canvas-projection.js";

const G = "org.estampes.graph";
const rect = (id, x) => ({ id, type: "rect", x, y: 0.2, x2: x + 0.1, y2: 0.4, label: id });

test("a scratch layer survives the document mapping and projects back", () => {
  const source = legacy();
  source.layers.push({ id: "L3", author: "assistant", name: "Draft", scratch: true });
  source.marks.push({ id: "try1", type: "rect", author: "assistant", grounding: "unverified", layer: "L3", x: .5, y: .5, x2: .6, y2: .6 });
  const UN = "layer:00000000-0000-4000-8000-0000000000ff";
  const mapped = mapLegacyCanvas(source, { ...context(), unlayeredLayerId: UN });
  assert.equal(mapped.status, "mapped", JSON.stringify(mapped.report.issues));
  assert.equal(mapped.document.scenes[0].layers.filter((l) => l.scratch).length, 1);
  const back = projectCanvas(mapped.document, { unlayeredLayerId: UN });
  assert.equal(back.layers.find((l) => l.id === "L3").scratch, true);
  assert.equal(back.layers.find((l) => l.id === "L1").scratch, undefined, "only a scratch layer carries the flag");
});

test("scratch marks: private until published; ids, geometry and notes stay; discard removes", { timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const prepared = await s.call("prepare_module_change", { action: "enable", module: G });
    await s.call("store_commit_plan", { planId: prepared.structuredContent.plan.planId, consent: prepared._meta["estampes/consent"].consent });
    const made = await s.call("execute_module", { module: G, capability: "plot_function", params: { expression: "x" }, newCanvas: { kind: "image" }, present: false });
    const imageId = made.structuredContent.imageId;
    const pub = await s.call("present_visual", { imageId, annotations: [rect("pub", 0.1)], verify: false });
    assert.ok(!pub.isError, JSON.stringify(pub.content));

    const scr = await s.call("present_visual", { imageId, scratch: true, annotations: [rect("s1", 0.3), rect("s2", 0.5)], verify: false });
    assert.ok(!scr.isError, JSON.stringify(scr.content));
    assert.equal(scr._meta["estampes/presentation"], "background", "the canvas is not reopened");
    assert.match(scr.content[0].text, /SCRATCH marks/);
    assert.deepEqual(scr._meta["estampes/annotations"].map((m) => m.id), ["pub"], "the widget gets public marks only");

    // The user's views leave them out; the assistant's own render can include them.
    const plain = await s.call("render_canvas", { imageId });
    assert.deepEqual(plain.structuredContent.included.marks, ["pub"]);
    const withScratch = await s.call("render_canvas", { imageId, includeScratch: true });
    assert.deepEqual([...withScratch.structuredContent.included.marks].sort(), ["pub", "s1", "s2"]);
    const polled = await s.call("documents_get_changes", { documents: [{ documentId: imageId }] });
    assert.deepEqual(polled.structuredContent.documents[0].snapshot.annotations.map((m) => m.id), ["pub"]);
    assert.equal(polled.structuredContent.documents[0].snapshot.layers.some((l) => l.scratch), false);

    // The model sees them in the state, flagged.
    const state = (await s.call("get_visual_state", { imageId })).structuredContent;
    assert.equal(JSON.stringify(state).includes('"s1"'), true);
    assert.equal(JSON.stringify(state).includes('"scratch":true'), true);

    // A scratch call never turns a public mark into scratch; a layer move never publishes one.
    const bad = await s.call("present_visual", { imageId, scratch: true, annotations: [rect("pub", 0.2)], verify: false });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /public/);
    const bad2 = await s.call("present_visual", { imageId, layer: "Moved", annotations: [rect("s1", 0.35)], verify: false });
    assert.equal(bad2.isError, true);
    assert.match(bad2.content[0].text, /scratch/);
    // Updating a scratch mark by id keeps it scratch.
    await s.call("present_visual", { imageId, scratch: true, annotations: [rect("s1", 0.31)], verify: false });
    assert.deepEqual((await s.call("render_canvas", { imageId })).structuredContent.included.marks, ["pub"]);

    const listed = await s.call("manage_scratch_objects", { canvas: imageId, action: "list" });
    assert.deepEqual(listed.structuredContent.marks.map((m) => m.id).sort(), ["s1", "s2"]);

    // Public marks are refused.
    const refused = await s.call("manage_scratch_objects", { canvas: imageId, action: "discard", markIds: ["pub"] });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /public/);

    // Publish s1: same id and geometry, now public.
    const published = await s.call("manage_scratch_objects", { canvas: imageId, action: "publish", markIds: ["s1"], layer: "Evidence", preview: false });
    assert.ok(!published.isError, JSON.stringify(published.content));
    assert.deepEqual(published.structuredContent.published, ["s1"]);
    const after = await s.call("render_canvas", { imageId });
    assert.deepEqual([...after.structuredContent.included.marks].sort(), ["pub", "s1"]);
    const kept = (await s.call("get_visual_state", { imageId })).structuredContent;
    assert.match(JSON.stringify(kept), /Evidence/);

    // Discard s2; the public marks are untouched and the scratch layer goes away with its last mark.
    const gone = await s.call("manage_scratch_objects", { canvas: imageId, action: "discard", markIds: ["s2"], preview: false });
    assert.deepEqual(gone.structuredContent.deleted, ["s2"]);
    assert.deepEqual((await s.call("manage_scratch_objects", { canvas: imageId, action: "list" })).structuredContent.marks, []);
    assert.deepEqual([...(await s.call("render_canvas", { imageId, includeScratch: true })).structuredContent.included.marks].sort(), ["pub", "s1"]);
    const noMore = JSON.stringify((await s.call("get_visual_state", { imageId })).structuredContent);
    assert.equal(noMore.includes('"scratch":true'), false);
  } finally { await s.close(); }
});

test("scratch does not apply to workspaces, paired views or scenes", { timeout: 60000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const r = await s.call("present_visual", { workspaceId: "ws:0123456789abcdef", scratch: true, annotations: [rect("a", 0.1)] });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /scratch works on one image/);
  } finally { await s.close(); }
});

test("on a Graph, scratch marks survive a restart, stay private, and can then be published", { timeout: 180000 }, async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { startCanvasStoreServer } = await import("./helpers/canvas-store-server.js");
  const storage = await mkdtemp(join(tmpdir(), "scratch-legacy-")), beta = await mkdtemp(join(tmpdir(), "scratch-uva-"));
  let s = await startCanvasStoreServer(storage, beta, { idle: "0" });
  // One hook, in this order: stop the server first, then remove its folders.
  t.after(async () => {
    await s.kill();
    await Promise.all([rm(storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), rm(beta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })]);
  });
  await s.enable(G);
  const made = await s.call("execute_module", { module: G, capability: "plot_function", params: { expression: "sin(x)" }, newCanvas: { kind: "graph" }, present: false });
  const id = (JSON.stringify(made.structuredContent).match(/gph:[0-9a-f]{16}/) ?? [])[0];
  assert.match(id, /^gph:/);
  await s.call("present_visual", { imageId: id, annotations: [{ id: "peak", type: "point", x: .3, y: .25, label: "peak" }], verify: false });
  const scr = await s.call("present_visual", { imageId: id, scratch: true, annotations: [{ id: "guess", type: "point", x: .6, y: .5, label: "guess" }], verify: false });
  assert.ok(!scr.isError, JSON.stringify(scr.content));
  await s.stop();
  s = await startCanvasStoreServer(storage, beta, { idle: "0" });
  assert.deepEqual((await s.call("render_canvas", { imageId: id })).structuredContent.included.marks, ["peak"], "still private after a restart");
  assert.deepEqual([...(await s.call("render_canvas", { imageId: id, includeScratch: true })).structuredContent.included.marks].sort(), ["guess", "peak"]);
  const pub = await s.call("manage_scratch_objects", { canvas: id, action: "publish", markIds: ["guess"], preview: false });
  assert.ok(!pub.isError, JSON.stringify(pub.content));
  assert.deepEqual([...(await s.call("render_canvas", { imageId: id })).structuredContent.included.marks].sort(), ["guess", "peak"]);
  await s.stop();
});

test("a bundle and the workspace view never carry scratch marks", { timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    await s.enable([G]);
    const made = await s.call("execute_module", { module: G, capability: "plot_function", params: { expression: "x" }, newCanvas: { kind: "image" }, present: false });
    const imageId = made.structuredContent.imageId;
    await s.call("present_visual", { imageId, annotations: [rect("kept-mark", 0.1)], verify: false });
    await s.call("present_visual", { imageId, scratch: true, annotations: [rect("hidden-try", 0.5)], verify: false });
    const ws = await s.call("create_workspace", { canvases: [imageId] });
    assert.notEqual(ws.isError, true, ws.content?.[0]?.text);
    const shown = await s.call("present_visual", { workspaceId: ws.structuredContent.workspaceId });
    assert.equal(JSON.stringify(shown._meta ?? {}).includes("hidden-try"), false, "the workspace view does not carry it");
    const exp = await s.call("export_workspace_bundle", { workspace: ws.structuredContent.workspaceId });
    assert.notEqual(exp.isError, true, exp.content?.[0]?.text);
    const link = new URL(exp.structuredContent.downloadUrl);
    const res = await fetch("http://127.0.0.1:" + s.port + link.pathname + link.search);
    assert.equal(res.status, 200);
    const files = unzipFiles(Buffer.from(await res.arrayBuffer()));
    const text = [...files.values()].map((b) => b.toString("utf8")).join("\n");
    assert.equal(text.includes("kept-mark"), true, "the public mark is in the bundle (the scan can see marks)");
    const found = text.includes("hidden-try");
    assert.equal(found, false, "no file in the bundle mentions the scratch mark");
  } finally { await s.close(); }
});
