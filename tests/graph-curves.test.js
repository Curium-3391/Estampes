// Parametric and implicit curves of the Graph module.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/builtin-modules/graph/index.js";
import { plotContext } from "../src/modules/plot-context.js";
import { applySceneOps, canvasObjects, renderedObjects, widgetObjects } from "../src/scene/scene-ops.js";
import { frameOf, tickText } from "../src/scene/objects.js";

const entry = () => ({ width: 1600, height: 1000, marks: new Map(), objects: new Map(), layers: [] });
const mod = { author: "module", module: "org.estampes.graph" };
const context = (e) => ({ width: e.width, height: e.height, objects: [], plot: plotContext({ objects: canvasObjects(e) }) });
const plot = (e, capability, params) => { applySceneOps(e, run(capability, params, { canvas: context(e) }).operations, mod); return e; };
const drawn = (e) => {
  const list = renderedObjects(e), axes = list.find((r) => r.object.type === "axes-2d").object, frame = frameOf(axes);
  const curve = list.at(-1);
  return { axes: axes.props, info: curve.info, lines: curve.primitives.filter((p) => p.k === "path").map((p) => p.pts.map(([x, y]) => frame.toFrame(x, y))) };
};
const near = (v, expected, tolerance = 0.05) => Math.abs(v - expected) < tolerance;

test("an implicit circle is one closed line, round on equal units", () => {
  const { axes, lines } = drawn(plot(entry(), "plot_implicit", { equation: "x^2 + y^2 = 25" }));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length > 40);
  assert.ok(lines[0].every(([x, y]) => near(Math.hypot(x, y), 5)));
  assert.deepEqual(lines[0][0], lines[0].at(-1));
  const unit = (range, pixels) => (range[1] - range[0]) / pixels;
  assert.ok(near(unit(axes.xRange, 0.88 * 1600) / unit(axes.yRange, 0.83 * 1000), 1, 0.01));
});

test("a sign change across a pole is not drawn as part of the curve", () => {
  const { lines } = drawn(plot(entry(), "plot_implicit", { equation: "y - 1/x", xRange: [-5, 5], yRange: [-5, 5] }));
  assert.equal(lines.length, 2);
  for (const line of lines) assert.ok(line.every(([x, y]) => near(x * y, 1)));
});

test("a parametric curve keeps its expressions and is cut at the axes' edges", () => {
  const e = plot(entry(), "plot_parametric", { x: "t", y: "t^2", tRange: [-5, 5], xRange: [-5, 5], yRange: [-1, 4] });
  const { lines } = drawn(e);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].every(([x, y]) => near(y, x * x) && y <= 4 + 1e-3));
  assert.deepEqual(canvasObjects(e).at(-1).props.tRange, [-5, 5]);
});

test("a jump is a gap, and an asymptote does not decide the new axes", () => {
  const { axes, lines } = drawn(plot(entry(), "plot_parametric", { x: "t", y: "tan(t)", tRange: [-5, 5] }));
  assert.ok(axes.yRange[1] - axes.yRange[0] < 200);
  assert.ok(lines.length >= 3);
});

test("update_plot changes a curve by its own fields and refuses the others", () => {
  const e = plot(entry(), "plot_implicit", { equation: "x^2 + y^2 = 4" });
  const id = canvasObjects(e).at(-1).id;
  assert.throws(() => run("update_plot", { object: id, expression: "x" }, { canvas: context(e) }), /takes equation/);
  plot(e, "update_plot", { object: id, equation: "x^2 + y^2 = 1" });
  assert.ok(drawn(e).lines[0].every(([x, y]) => near(Math.hypot(x, y), 1)));
  assert.deepEqual(widgetObjects(e).at(-1).editable, { equation: "x^2 + y^2 = 1", labelMode: "auto", label: "" });
});

test("a bad equation or expression is refused with a reason", () => {
  assert.throws(() => run("plot_implicit", { equation: "x = y = 1" }, {}), /one = sign/);
  assert.throws(() => run("plot_parametric", { x: "x", y: "t" }, {}), /Unknown name/);
});

test("tick labels show every decimal of the step", () => {
  assert.deepEqual([tickText(-7.5, 2.5), tickText(0.75, 0.25), tickText(20, 10)], ["−7.5", "0.75", "20"]);
});
