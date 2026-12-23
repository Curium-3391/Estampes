// 3D plots of the Graph module.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/builtin-modules/graph/index.js";
import { plotContext } from "../src/modules/plot-context.js";
import { applySceneOps, canvasObjects, renderedObjects, widgetObjects } from "../src/scene/scene-ops.js";
import { startStack } from "./helpers/widget-host.js";

const entry = () => ({ width: 1600, height: 1000, marks: new Map(), objects: new Map(), layers: [] });
const mod = { author: "module", module: "org.estampes.graph" };
const context = (e) => ({ objects: [], plot: plotContext({ objects: canvasObjects(e) }) });
const plot = (e, capability, params) => { applySceneOps(e, run(capability, params, { canvas: context(e) }).operations, mod); return e; };
const drawn = (e) => renderedObjects(e).at(-1);
const faces = (r) => r.primitives.filter((p) => p.fill && p.closed);

test("a surface is drawn as faces inside the canvas, and turning it redraws it", () => {
  const e = plot(entry(), "plot_3d", { z: "x^2 - y^2" });
  const first = drawn(e);
  assert.equal(first.info.kind, "surface");
  assert.equal(faces(first).length, 256);
  assert.ok(first.primitives.flatMap((p) => p.pts ?? []).every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1));
  const id = canvasObjects(e).at(-1).id;
  plot(e, "update_plot", { object: id, azimuth: 30 });
  assert.notDeepEqual(faces(drawn(e)), faces(first));
  assert.equal(widgetObjects(e).at(-1).editable.azimuth, 30);
});

test("a curve and a parametric surface; faces where z is undefined are left out", () => {
  const e = plot(entry(), "plot_3d", { x: "cos(t)", y: "sin(t)", z: "t/6", tRange: [0, 12] });
  assert.equal(drawn(e).info.kind, "curve");
  const sphere = plot(entry(), "plot_3d", { x: "cos(u)sin(v)", y: "sin(u)sin(v)", z: "cos(v)", uRange: [0, 6.2832], vRange: [0, 3.1416] });
  assert.equal(drawn(sphere).info.kind, "parametric");
  const half = drawn(plot(entry(), "plot_3d", { z: "sqrt(x)" }));
  assert.equal(faces(half).length, 128);
});

test("mixed or incomplete inputs are refused, also by update_plot", () => {
  assert.throws(() => run("plot_3d", { x: "t", z: "t" }, {}), /x and y together/);
  assert.throws(() => run("plot_3d", { z: "x", tRange: [0, 1] }, {}), /xRange and yRange/);
  const e = plot(entry(), "plot_3d", { z: "x" });
  assert.throws(() => run("update_plot", { object: canvasObjects(e).at(-1).id, tRange: [0, 1] }, { canvas: context(e) }), /not tRange/);
});

test("a canvas holds only as many faces as a card can be sent", () => {
  const e = plot(entry(), "plot_3d", { z: "x" });
  plot(e, "plot_3d", { z: "y", region: { x: 0, y: 0, x2: 0.5, y2: 0.5 } });
  assert.throws(() => run("plot_3d", { z: "x+y" }, { canvas: context(e) }), /too much 3D surface/);
  assert.throws(() => run("update_plot", { object: canvasObjects(e).at(-1).id, samples: 22 }, { canvas: context(e) }), /too much 3D surface/);
});

test("plot_3d through the server: the result fits the host limit and the card can turn it", { timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    await s.enable(["org.estampes.graph"]);
    const made = await s.call("execute_module", { module: "org.estampes.graph", capability: "plot_3d", params: { z: "sin(x)cos(y)" }, newCanvas: { kind: "graph" } });
    assert.ok(!made.isError, JSON.stringify(made.content).slice(0, 300));
    assert.ok(JSON.stringify(made).length <= 145000);
    const object = made.structuredContent.objects.find((o) => o.type === "plot-3d");
    const imageId = JSON.stringify(made.structuredContent).match(/gph:[0-9a-f]{16}/)[0];
    const turned = await s.call("edit_scene_object", { imageId, id: object.id, props: { azimuth: 15 } });
    assert.ok(!turned.isError, JSON.stringify(turned.content).slice(0, 300));
  } finally { await s.close(); }
});
