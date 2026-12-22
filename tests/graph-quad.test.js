import { autoLabel } from "../src/scene/objects.js";
import { placedObjects } from "../src/scene/scene-ops.js";
import { placeCurveLabels, labelBox } from "../src/scene/curve-labels.js";
import test from "node:test";
import assert from "node:assert/strict";
import { frameOf, renderObject, validateProps } from "../src/scene/objects.js";
import { fitFrame, axesPlacement, mapFramePoints } from "../src/visual/frames.js";
import { serializeObjects, restoreObjects } from "../src/scene/scene-ops.js";
import { run } from "../src/builtin-modules/graph/index.js";
import { apply } from "../src/image/transform.js";

// A tilted screen: data (time, volts) -> image 0..1.
const H = [0.09, 0.012, 0.2, -0.008, -0.075, 0.75, 0.005, 0.004, 1];
const img = (x, y) => apply(H, x, y);
const corners = [[0, 0], [8, 0], [8, 6], [0, 6]];
const cal = fitFrame({ pairs: corners.map(([x, y]) => ({ data: { x, y }, image: { x: img(x, y).x, y: img(x, y).y } })), size: { width: 1600, height: 1200 } });
const placement = axesPlacement(cal);
const axes = { id: "o1", type: "axes-2d", props: { ...placement } };
const near = ([x, y], p, eps = 1e-4) => Math.hypot(x - p.x, y - p.y) < eps;

test("axes laid with a calibration put every data point where the photo has it", () => {
  assert.deepEqual([placement.xRange, placement.yRange], [[0, 8], [0, 6]]);
  const frame = frameOf(axes);
  for (const [x, y] of [[0, 0], [4, 3], [6.5, 1.25], [8, 6]]) {
    assert.ok(near(frame.toCanvas(x, y), img(x, y)), "point " + x + "," + y);
    const [bx, by] = frame.toFrame(...frame.toCanvas(x, y));
    assert.ok(Math.hypot(bx - x, by - y) < 1e-6);
  }
  const [m] = mapFramePoints(cal, [{ x: 4, y: 3 }], "data-to-image");
  assert.ok(near(frame.toCanvas(4, 3), m.to));
});

test("a plot on tilted axes follows the calibrated curve, and stays editable", () => {
  const plot = { id: "o2", type: "function-plot", props: { expression: "3+2*sin(x)", frame: "o1" } };
  const { primitives } = renderObject(plot, { lookup: () => axes });
  const path = primitives.find((p) => p.k === "path");
  const frame = frameOf(axes);
  for (const [cx, cy] of path.pts.filter((_, i) => i % 7 === 0)) {
    const [x, y] = frame.toFrame(cx, cy);
    assert.ok(Math.abs(y - (3 + 2 * Math.sin(x))) < 0.02, x + " " + y);
  }
  const grid = renderObject(axes, { lookup: () => null }).primitives;
  assert.ok(near(grid.find((p) => p.closed).pts[0], img(0, 6)));
});

test("a rect and a circle on tilted axes are projected, not boxed", () => {
  const shape = (props) => renderObject({ id: "o3", type: "shape", props: { space: "frame", frame: "o1", ...props } }, { lookup: () => axes }).primitives[0];
  const rect = shape({ kind: "rect", x: 1, y: 1, x2: 5, y2: 4 });
  [[1, 1], [5, 1], [5, 4], [1, 4]].forEach((c, i) => assert.ok(near(rect.pts[i], img(...c))));
  const circle = shape({ kind: "circle", x: 4, y: 3, r: 1 });
  assert.equal(circle.k, "path");
  assert.ok(near(circle.pts[0], img(5, 3)));
});

test("set_axes and plot_function take quad; a crossed quad is refused", () => {
  const canvas = { objects: [] };
  const made = run("plot_function", { expression: "x", ...placement }, { canvas });
  assert.deepEqual(made.operations[0].props.quad, placement.quad);
  const moved = run("set_axes", { quad: placement.quad }, { canvas: { objects: [{ ...axes, visibility: "public" }] } });
  assert.deepEqual(moved.operations[0].props.quad, placement.quad);
  const [a, b, c, d] = placement.quad;
  assert.throws(() => validateProps("axes-2d", { xRange: [0, 1], yRange: [0, 1], quad: [a, c, b, d] }), /convex/);
  assert.equal(validateProps("axes-2d", { xRange: [0, 1], yRange: [0, 1], quad: [a, b, c, d] }).quad.length, 4);
});

test("stored axes keep quad beside props, so an older build keeps the axes", () => {
  const entry = { objects: new Map([["o1", { ...axes, props: validateProps("axes-2d", axes.props) }]]) };
  const [stored] = serializeObjects(entry);
  assert.equal(stored.props.quad, undefined);
  assert.deepEqual(stored.placement.quad, placement.quad);
  // what an older build validates: props only
  assert.doesNotThrow(() => validateProps("axes-2d", stored.props));
  const back = restoreObjects({}, [stored]).objects.get("o1");
  assert.deepEqual(back.props.quad, placement.quad);
  assert.equal(back.placement, undefined);
  // a damaged placement costs the tilt, not the axes
  const upright = restoreObjects({}, [{ ...stored, placement: { quad: [[0, 0], [1, 1], [1, 0], [0, 1]] } }]).objects.get("o1");
  assert.equal(upright.props.quad, undefined);
});

test("a long fitted formula gets a short label, a short one is kept", () => {
  assert.equal(autoLabel("x^2"), "y = x^2");
  const long = autoLabel("0.0135176+1.64647*sin(0.0123858*(x+492))+0.3656*cos(0.0123858*(x+492))");
  assert.ok(long.length <= 32 && long.startsWith("y ≈ 0.0135+1.65*sin(0.0124*") && long.endsWith("…"), long);
});

test("curve labels keep off each other and off the curves", () => {
  // two decaying curves that both end near y = 0.5, like a damped oscillation and its derivative
  const curve = (phase) => Array.from({ length: 200 }, (_, i) => [0.1 + (i / 199) * 0.85, 0.5 + Math.sin(i / 8 + phase) * 0.3 * Math.exp(-i / 60)]);
  const plot = (id, text, points) => ({ object: { id, type: "function-plot" }, primitives: [
    { k: "path", pts: points }, { k: "text", x: points.at(-1)[0], y: points.at(-1)[1] - 0.025, text, size: 14, anchor: "end" }] });
  const out = placeCurveLabels([plot("a", "f(x)", curve(0)), plot("b", "y = -2*exp(-x/5)*sin(2*x) - ex…", curve(2))], 0.625);
  const labels = out.map((r) => r.primitives[1]), boxes = labels.map((t) => labelBox(t.text, t.size, t.x, t.y, 0.625));
  const [a, b] = boxes;
  assert.ok(!(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1), "labels apart");
  for (const box of boxes) for (const r of out) {
    assert.ok(!r.primitives[0].pts.some(([x, y]) => x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1), "off the curves");
  }
});

test("the gap between a curve's branches is not treated as curve", () => {
  const branch = (from, to, y) => Array.from({ length: 20 }, (_, i) => [from + ((to - from) * i) / 19, y]);
  const out = placeCurveLabels([
    { object: { id: "a", type: "function-plot" }, primitives: [{ k: "path", pts: branch(0.1, 0.3, 0.8) }, { k: "path", pts: branch(0.7, 0.95, 0.2) }] },
    // b's label sits where a line joining a's two branches would pass
    { object: { id: "b", type: "function-plot" }, primitives: [{ k: "path", pts: branch(0.4, 0.55, 0.9) }, { k: "text", x: 0.55, y: 0.44, text: "g(x)", size: 14, anchor: "end" }] },
  ], 0.625);
  assert.deepEqual([out[1].primitives[1].x, out[1].primitives[1].y], [0.55, 0.44]);
});

test("a hidden or scratch plot takes no room from a shown label", () => {
  const entry = { width: 1600, height: 1000, layers: [], objects: new Map() };
  const add = (id, type, props, visibility = "public") => entry.objects.set(id, { id, type, props, visibility, layer: null });
  add("x", "axes-2d", { xRange: [0, 10], yRange: [-2, 2] });
  add("a", "function-plot", { frame: "x", expression: "0" });
  const labelOf = () => placedObjects(entry, (r) => r.object.visibility === "public").find((r) => r.object.id === "a").primitives.at(-1);
  const alone = labelOf();
  add("b", "function-plot", { frame: "x", expression: "0.12" }, "scratch");
  assert.deepEqual(labelOf(), alone);
});
