import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { imageIdOf } from "../src/image-store.js";
import { fitFrame, mapFramePoints, convexHull, polygonArea, correctionIsReadable } from "../src/visual/frames.js";
import { apply, invert } from "../src/image/transform.js";

const size = { width: 1200, height: 900 };
// A known tilted-photo homography: data (ns, mV) -> normalized image.
const H = [0.062, 0.011, 0.18, -0.007, 0.058, 0.12, 0.003, 0.0045, 1];
const toImage = (d) => { const q = apply(H, d.x, d.y); return { x: q.x, y: q.y }; };
const corners = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }];
const pairsOf = (pts) => pts.map((d) => ({ data: d, image: toImage(d) }));

test("four grid corners map a data point to the tilted photo and back", () => {
  const cal = fitFrame({ pairs: pairsOf(corners), size });
  assert.equal(cal.confidence, "unverified");
  const d = { x: 3.3, y: 5.1 };
  const [fwd] = mapFramePoints(cal, [d], "data-to-image");
  const want = toImage(d);
  assert.ok(Math.hypot((fwd.to.x - want.x) * size.width, (fwd.to.y - want.y) * size.height) < 0.01);
  assert.equal(fwd.insideCalibrated, true);
  const [back] = mapFramePoints(cal, [fwd.to], "image-to-data");
  assert.ok(Math.hypot(back.to.x - d.x, back.to.y - d.y) < 1e-4);
});

test("extra points give a leave-one-out check and a confidence", () => {
  const pts = [...corners, { x: 5, y: 4 }, { x: 2, y: 6 }, { x: 8, y: 2 }];
  const cal = fitFrame({ pairs: pairsOf(pts), size });
  assert.equal(cal.quality.heldOut.scheme, "leave-one-out");
  assert.ok(cal.quality.heldOut.imagePx.max < 0.05);
  assert.ok(["high", "medium"].includes(cal.confidence));
  // a hand-placed point 40 px off lowers it
  const bad = pairsOf(pts); bad[4].image = { x: bad[4].image.x + 40 / size.width, y: bad[4].image.y };
  const calBad = fitFrame({ pairs: bad, size });
  assert.ok(calBad.quality.heldOut.imagePx.max > 5);
  assert.notEqual(calBad.confidence, "high");
});

test("a centre point on the diagonals cannot be fully checked and is not rated high", () => {
  const cal = fitFrame({ pairs: pairsOf([...corners, { x: 5, y: 4 }]), size });
  assert.equal(cal.quality.heldOut.count, 1);
  assert.equal(cal.confidence, "unverified");
  assert.ok(cal.reasons.some((r) => /line up/.test(r)));
});

test("points outside the calibration are flagged as extrapolated, never clamped", () => {
  const cal = fitFrame({ pairs: pairsOf(corners), size });
  const [far] = mapFramePoints(cal, [{ x: 14, y: 3 }], "data-to-image");
  assert.equal(far.status, "ok");
  assert.equal(far.insideCalibrated, false);
  const [out] = mapFramePoints(cal, [{ x: 0.99, y: 0.99 }], "image-to-data");
  assert.equal(typeof out.to.x, "number");
});

test("a point past the projective horizon is refused, not invented", () => {
  const cal = fitFrame({ pairs: pairsOf(corners), size });
  // the horizon of data-to-image: 0.003x + 0.0045y + 1 = 0
  const [h] = mapFramePoints(cal, [{ x: -200, y: -200 }], "data-to-image");
  assert.equal(h.status, "beyond-horizon");
  assert.equal(h.to, null);
});

test("degenerate input is refused with a reason", () => {
  const line = [0, 1, 2, 3].map((i) => ({ x: i, y: i * 2 }));
  assert.throws(() => fitFrame({ pairs: pairsOf(line), size }), /one line/);
  assert.throws(() => fitFrame({ pairs: pairsOf(corners).slice(0, 3), size }), /at least 4/);
  const px = pairsOf(corners); px[0].image = { x: 640, y: 480 };
  assert.throws(() => fitFrame({ pairs: px, size }), /0\.\.1/);
  const dup = pairsOf(corners); dup[1].image = { ...dup[0].image };
  assert.throws(() => fitFrame({ pairs: dup, size }), /same place/);
  const dd = pairsOf(corners); dd[1].data = { ...dd[0].data };
  assert.throws(() => fitFrame({ pairs: dd, size }), /same data/);
  assert.throws(() => fitFrame({ pairs: pairsOf(corners), size: { width: 0, height: 1 } }), /size/);
  assert.throws(() => fitFrame({ pairs: [{ image: { x: NaN, y: 0 }, data: { x: 0, y: 0 } }, ...pairsOf(corners).slice(1)], size }), /finite/);
});

test("swapped pairing that folds the plane is refused", () => {
  const p = pairsOf(corners);
  [p[0].data, p[2].data] = [p[2].data, p[0].data];
  [p[1].data, p[3].data] = [p[3].data, p[1].data];
  // a 180 degree turn is a valid rotation, so only a crossed pairing folds:
  const crossed = pairsOf(corners); [crossed[0].data, crossed[1].data] = [crossed[1].data, crossed[0].data];
  assert.throws(() => fitFrame({ pairs: crossed, size }), /folds|do not determine/);
});

test("affine needs three points and says it is straight-on only", () => {
  const A = (d) => ({ x: 0.1 + 0.07 * d.x, y: 0.9 - 0.08 * d.y });
  const cal = fitFrame({ pairs: corners.map((d) => ({ data: d, image: A(d) })), model: "affine", size });
  assert.ok(cal.reasons.some((r) => /affine/.test(r)));
  const [m] = mapFramePoints(cal, [A({ x: 4, y: 4 })], "image-to-data");
  assert.ok(Math.hypot(m.to.x - 4, m.to.y - 4) < 1e-4);
});

test("hull helpers", () => {
  const h = convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 1, y: 1 }]);
  assert.equal(h.length, 4); assert.equal(polygonArea(h), 4);
  assert.ok(invert(fitFrame({ pairs: pairsOf(corners), size }).imageToData));
});

async function freePort() {
  const s = createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}
async function withServer(dir, run) {
  const port = await freePort(), base = "http://127.0.0.1:" + port;
  const handle = spawn(process.execPath, ["server.js"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), ESTAMPES_STORAGE_DIR: dir, ESTAMPES_ACCESS_KEY: "", ESTAMPES_ALLOW_OPEN: "1" }, stdio: "ignore" });
  const exited = new Promise((resolve) => handle.on("exit", resolve));
  const client = new Client({ name: "frame-test", version: "0" }, { versionNegotiation: { mode: "auto" } });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await sleep(100); }
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
    await run(client);
  } finally { await client.close().catch(() => {}); handle.kill(); await exited; }
}

test("MCP: calibrate a frame, map both ways, keep it across a restart, map from a processed view", { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "estampes-frame-mcp-"));
  const bytes = await sharp({ create: { width: size.width, height: size.height, channels: 3, background: "#456" } }).png().toBuffer();
  const imageId = imageIdOf(bytes), folder = join(dir, "images", imageId.slice(4));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "source"), bytes);
  const pairs = pairsOf([...corners, { x: 3, y: 3 }]);
  const d = { x: 3, y: 5 }, want = toImage(d);
  const call = async (client, name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    return r.structuredContent;
  };
  await withServer(dir, async (client) => {
    const none = await client.callTool({ name: "map_frame_points", arguments: { imageId, points: [d] } });
    assert.match(none.content[0].text, /calibrate_frame first/);
    const cal = await call(client, "calibrate_frame", { imageId, pairs, dataUnits: { x: "ns", y: "mV" } });
    assert.equal(cal.quality.heldOut.count, 5);
    const to = await call(client, "map_frame_points", { imageId, direction: "data-to-image", points: [d] });
    assert.ok(Math.abs(to.points[0].to.x - want.x) < 1e-4 && Math.abs(to.points[0].to.y - want.y) < 1e-4);
    const bad = await client.callTool({ name: "calibrate_frame", arguments: { imageId, frame: "line", pairs: pairsOf([0, 1, 2, 3].map((i) => ({ x: i, y: i }))) } });
    assert.equal(bad.isError, true);
  });
  await withServer(dir, async (client) => {
    // lay Graph axes on the photo with the calibration, then plot on them
    const prepared = await client.callTool({ name: "prepare_module_change", arguments: { action: "enable", module: "org.estampes.graph" } });
    await call(client, "store_commit_plan", { planId: prepared.structuredContent.plan.planId, consent: prepared._meta["estampes/consent"].consent });
    const again = await call(client, "calibrate_frame", { imageId, pairs, dataUnits: { x: "ns", y: "mV" } });
    await call(client, "execute_module", { module: "org.estampes.graph", capability: "set_axes", canvas: imageId, params: again.axes });
    await call(client, "execute_module", { module: "org.estampes.graph", capability: "plot_function", canvas: imageId, params: { expression: "x" } });
    const state = await call(client, "get_visual_state", { imageId });
    assert.ok(JSON.stringify(state).includes('"quad"'), "the canvas keeps the tilted axes");
    const traced = await call(client, "trace_to_data", { imageId, frame: "graph", fit: "linear", points: [1, 2, 3, 4, 5].map((x) => toImage({ x, y: 2 * x - 1 })) });
    assert.ok(Math.abs(traced.fit.parameters.coefficients[1] - 2) < 0.01, traced.fit.expression);
    const noFrame = await call(client, "trace_to_data", { imageId, points: [want, toImage({ x: 1, y: 1 })] });
    assert.equal(noFrame.calibrated, false);
    const back = await call(client, "map_frame_points", { imageId, points: [want] });
    assert.ok(Math.hypot(back.points[0].to.x - d.x, back.points[0].to.y - d.y) < 1e-3);
    assert.deepEqual(back.dataUnits, { x: "ns", y: "mV" });
    const view = await call(client, "process_image", { imageId, geometry: [{ op: "rotate", degrees: 180 }], sampling: { mode: "native" } });
    const inView = await call(client, "map_frame_points", { imageId, derivedViewId: view.derivedViewId, points: [{ x: 1 - want.x, y: 1 - want.y }] });
    assert.ok(Math.hypot(inView.points[0].to.x - d.x, inView.points[0].to.y - d.y) < 0.05, JSON.stringify(inView.points));
  });
});

// The tilted photo seen through a lens that bends it: a few tens of pixels at the corners.
const bend = (d) => {
  const q = toImage(d), x = q.x - 0.5, y = q.y - 0.5, k = 1 + 0.25 * (x * x + (y * size.height / size.width) ** 2);
  return { x: 0.5 + x * k, y: 0.5 + y * k };
};
const grid = (nx, ny) => Array.from({ length: nx * ny }, (_, i) => ({ x: (i % nx) * 10 / (nx - 1), y: Math.floor(i / nx) * 8 / (ny - 1) }));
const pxOff = (cal, d, want) => { const [r] = mapFramePoints(cal, [d], "data-to-image"); return Math.hypot((r.to.x - want.x) * size.width, (r.to.y - want.y) * size.height); };

test("twelve or more points on a curved picture correct the curve, both ways", () => {
  const cal = fitFrame({ pairs: grid(5, 4).map((d) => ({ data: d, image: bend(d) })), size });
  assert.equal(cal.correction.kind, "smooth-1");
  assert.ok(cal.reasons.some((r) => /distortion was corrected/.test(r)));
  assert.ok(cal.quality.heldOut.imagePx.median < 1, "held out " + cal.quality.heldOut.imagePx.median);
  const between = { x: 3.7, y: 2.9 };
  assert.ok(pxOff(cal, between, bend(between)) < 0.5);
  const [back] = mapFramePoints(cal, [bend(between)], "image-to-data");
  assert.ok(Math.hypot(back.to.x - between.x, back.to.y - between.y) < 0.01);
  // Too few points to tell: the same picture stays a plain homography and says what would help.
  const few = fitFrame({ pairs: grid(3, 3).map((d) => ({ data: d, image: bend(d) })), size });
  assert.equal(few.correction, undefined);
  assert.ok(few.reasons.some((r) => /12 or more points/.test(r)));
});

test("scatter in the points of a flat picture is not taken for a curve", () => {
  let seed = 7;
  const noise = () => (((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5) * 8;
  for (let run = 0; run < 20; run++) {
    const pairs = grid(5, 4).map((d) => { const q = toImage(d); return { data: d, image: { x: q.x + noise() / size.width, y: q.y + noise() / size.height } }; });
    assert.equal(fitFrame({ pairs, size }).correction, undefined, "run " + run);
  }
});

test("MCP: a corrected frame survives a restart and is stored where an older build reports no frame", { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "estampes-curve-mcp-"));
  const bytes = await sharp({ create: { width: size.width, height: size.height, channels: 3, background: "#654" } }).png().toBuffer();
  const imageId = imageIdOf(bytes), folder = join(dir, "images", imageId.slice(4));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "source"), bytes);
  const d = { x: 3.7, y: 2.9 };
  const where = async (client) => (await client.callTool({ name: "map_frame_points", arguments: { imageId, direction: "data-to-image", points: [d] } })).structuredContent.points[0].to;
  let first;
  await withServer(dir, async (client) => {
    const r = await client.callTool({ name: "calibrate_frame", arguments: { imageId, pairs: grid(5, 4).map((p) => ({ data: p, image: bend(p) })) } });
    assert.match(r.content[0].text, /with curve correction/);
    const bentPoints = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => bend({ x, y: 1 + 0.6 * x }));
    const traced = await client.callTool({ name: "trace_to_data", arguments: { imageId, frame: "graph", fit: "linear", points: bentPoints } });
    const curve = traced.structuredContent.fit.imagePoints;
    assert.equal(curve.length, 128);
    assert.ok(Math.hypot((curve[0][0] - bentPoints[0].x) * size.width, (curve[0][1] - bentPoints[0].y) * size.height) < 2, "drawn where the picture has it");
    first = await where(client);
  });
  const found = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".json")).map((f) => readFileSync(join(dir, String(f)), "utf8")).filter((t) => t.includes("curvedFrames"));
  assert.ok(found.length, "stored under curvedFrames");
  assert.ok(found.every((t) => !t.includes('"frames"')), "not where an older build would read it");
  await withServer(dir, async (client) => { assert.deepEqual(await where(client), first); });
});

test("uneven bending with 20 or more points takes the thin-plate spline, and the frame keeps its points", () => {
  const warp = (d) => { const q = toImage(d); return { x: q.x + 0.012 * Math.sin(5 * q.y) * q.x, y: q.y + 0.012 * Math.sin(6 * q.x) }; };
  const cal = fitFrame({ pairs: grid(6, 4).map((d) => ({ data: d, image: warp(d) })), size });
  assert.equal(cal.correction.kind, "tps-1");
  assert.equal(cal.correction.centres.length, 24);
  assert.equal(cal.points.length, 24);
  assert.ok(cal.points.every((p) => p.residualPx < 1));
  const between = { x: 4.3, y: 3.1 };
  assert.ok(pxOff(cal, between, warp(between)) < 1.5, "off by " + pxOff(cal, between, warp(between)));
  const [back] = mapFramePoints(cal, [warp(between)], "image-to-data");
  assert.ok(Math.hypot(back.to.x - between.x, back.to.y - between.y) < 0.05);
  assert.equal(correctionIsReadable(cal.correction), true);
  assert.equal(correctionIsReadable({ ...cal.correction, kind: "tps-2" }), false, "a kind this build does not know");
});
