// Graph: function plots and data on cartesian axes. It only describes what
// to draw (axes-2d, function-plot and shape objects); the Core validates,
// stores and renders them, and evaluates expressions with its own parser.
import { readFileSync } from "node:fs";
import { compileExpression } from "../../scene/expression.js";
import { plotContextOf } from "../../modules/plot-context.js";
import { drawOperations } from "../../scene/draw.js";
import { compile3d, facesOf, kindOf3d, MAX_FACES } from "../../scene/space.js";
import { compileEquation, compileParametric, traceImplicit } from "../../scene/curves.js";

export const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));

const TWO_PI = 2 * Math.PI;
// Axes and plots come from the plot context (UVA 4A-3), the same for a Graph
// document and an image canvas; never from the raw object list.
const axesOn = (canvas) => plotContextOf(canvas).frames;

function pickAxes(canvas, frame) {
  const all = axesOn(canvas);
  if (frame) {
    const found = all.find((o) => o.id === frame);
    if (!found) throw new Error("frame " + frame + " is not an axes object on this canvas" + (all.length ? " (axes: " + all.map((o) => o.id).join(", ") + ")" : ""));
    return found;
  }
  return all.at(-1) ?? null;
}

// A y range that shows the curve: the 2nd to 98th percentile of sampled
// values with a margin, so one asymptote does not flatten everything.
export function fitRange(fn, [x0, x1]) {
  const ys = [];
  for (let i = 0; i <= 400; i++) { const y = fn(x0 + ((x1 - x0) * i) / 400); if (Number.isFinite(y)) ys.push(y); }
  if (ys.length < 10) return [-10, 10];
  ys.sort((a, b) => a - b);
  let lo = ys[Math.floor(ys.length * 0.02)], hi = ys[Math.ceil(ys.length * 0.98) - 1];
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12;
  return [round(lo - pad), round(hi + pad)];
}
const round = (v) => { const p = 10 ** (Math.floor(Math.log10(Math.abs(v) || 1)) - 2); return Math.round(v / p) * p; };
const isPiMultiple = ([a, b]) => [a, b].every((v) => Math.abs(v / Math.PI - Math.round(v / Math.PI)) < 1e-6) && b - a <= 16 * Math.PI;

function newAxes(params, fn) {
  const xRange = params.xRange ?? params.domain ?? (fn?.usesTrig ? [-TWO_PI, TWO_PI] : [-10, 10]);
  const yRange = params.yRange ?? (fn ? fitRange(fn, xRange) : [-10, 10]);
  return {
    op: "object.create", ref: "axes", type: "axes-2d",
    props: { xRange, yRange, ...(fn?.usesTrig && isPiMultiple(xRange) ? { xTicks: "pi" } : {}), ...(params.title ? { title: params.title } : {}), ...(params.quad ? { quad: params.quad } : {}) },
  };
}

// New axes for a curve in the plane use the same length for one unit of x and
// of y, so a circle looks like a circle. `box` is [[xMin, xMax], [yMin, yMax]].
function equalRanges(box, canvas, given) {
  // The default plot area takes 0.88 of the canvas width and 0.83 of its height.
  const shape = canvas?.width && canvas?.height ? (0.88 * canvas.width) / (0.83 * canvas.height) : 1.7;
  const mid = box.map(([a, b]) => (a + b) / 2), half = box.map(([a, b]) => ((b - a) / 2 || 1) * 1.15);
  const unit = Math.max(half[0] / shape, half[1]);
  const [xRange, yRange] = [unit * shape, unit].map((h, i) => [round(mid[i] - h), round(mid[i] + h)]);
  return { xRange: given.xRange ?? xRange, yRange: given.yRange ?? yRange };
}
const extent = (values) => values.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]);

// The span of the values, without the far end of an asymptote: when the whole
// span is many times the middle 96%, only the middle is shown.
function robustExtent(values) {
  const sorted = [...values].sort((a, b) => a - b), all = [sorted[0], sorted.at(-1)];
  const mid = [sorted[Math.floor(sorted.length * 0.02)], sorted[Math.ceil(sorted.length * 0.98) - 1]];
  return all[1] - all[0] > 4 * (mid[1] - mid[0]) && mid[1] > mid[0] ? mid : all;
}
// Only points inside a range the caller gave decide the other axis.
function parametricBox(fn, [t0, t1], { xRange, yRange }) {
  const xs = [], ys = [];
  const within = (v, range) => !range || (v >= range[0] && v <= range[1]);
  for (let i = 0; i <= 600; i++) {
    const t = t0 + ((t1 - t0) * i) / 600, x = fn.x(t), y = fn.y(t);
    if (Number.isFinite(x) && Number.isFinite(y) && within(x, xRange) && within(y, yRange)) { xs.push(x); ys.push(y); }
  }
  if (xs.length < 2) return [[-10, 10], [-10, 10]];
  return [robustExtent(xs), robustExtent(ys)];
}
// Where an equation's curve lies, looking within ±10; a curve that reaches the
// edge (a line, a parabola) keeps that view.
function implicitBox(fn) {
  const all = [[-10, 10], [-10, 10]];
  const frame = { xRange: all[0], yRange: all[1], region: { x: 0, y: 0, x2: 1, y2: 1 }, toCanvas: (x, y) => [(x + 10) / 20, (10 - y) / 20] };
  const points = traceImplicit(fn, frame).segments.flat();
  if (!points.length || points.some(([x, y]) => x < 0.01 || x > 0.99 || y < 0.01 || y > 0.99)) return all;
  const [u, v] = [extent(points.map((p) => p[0])), extent(points.map((p) => p[1]))];
  return [[u[0] * 20 - 10, u[1] * 20 - 10], [10 - v[1] * 20, 10 - v[0] * 20]];
}

// plot_parametric and plot_implicit: a curve on the canvas's axes, or on new ones.
function planeCurve(params, canvas, type, props, box, summary) {
  const axes = pickAxes(canvas, params.frame);
  const ops = axes ? [] : [{ op: "object.create", ref: "axes", type: "axes-2d",
    props: { ...equalRanges(box(), canvas, params), ...(params.title ? { title: params.title } : {}) } }];
  ops.push({ op: "object.create", type, props: { ...props, frame: axes ? axes.id : "$axes",
    ...(params.label !== undefined ? { label: params.label } : {}), ...(params.labelMode !== undefined ? { labelMode: params.labelMode } : {}), ...style(params.color) } });
  return { operations: ops, summary: summary + (axes ? " on axes " + axes.id : " on new axes") };
}

const style = (color) => (color ? { style: { color } } : {});

// One plain figure (draw_circle, draw_point, draw_line), with its label as a
// text object beside it. Inputs are single numbers so that a flow can fill them.
function drawFigure(capability, params, canvas) {
  const axes = params.frame ? pickAxes(canvas, params.frame) : null;
  const look = Object.fromEntries(["frame", "color", "width", "dash"].filter((k) => params[k] !== undefined).map((k) => [k, params[k]]));
  let shape, anchor;
  if (capability === "draw_circle") {
    const { cx, cy, radius } = params;
    shape = { kind: "circle", x: cx, y: cy, r: radius };
    anchor = [cx + radius, cy];
  } else if (capability === "draw_point") {
    shape = { kind: "point", x: params.x, y: params.y };
    anchor = [params.x, params.y];
  } else {
    const { x, y, x2, y2 } = params, controls = [params.c1x, params.c1y, params.c2x, params.c2y];
    const given = controls.filter((v) => v !== undefined).length;
    if (given && given < 4) throw new Error("a curve needs all of c1x, c1y, c2x, c2y");
    shape = given ? { kind: "path", points: [[x, y], controls.slice(0, 2), controls.slice(2), [x2, y2]] } : { kind: "line", x, y, x2, y2 };
    anchor = [x2, y2];
  }
  const shapes = [{ ...shape, ...look }];
  if (params.label) {
    const step = axes ? (axes.xRange[1] - axes.xRange[0]) * 0.012 : 0.012;
    shapes.push({ kind: "text", x: anchor[0] + step, y: anchor[1], text: params.label, ...look });
  }
  // Nothing here depends on the canvas's aspect: only arcs do.
  const operations = drawOperations(shapes, [], { aspect: 1 }).map(({ visibility, ...op }) => (params.label ? { ...op, label: params.label } : op));
  return { operations, summary: capability.slice("draw_".length) + (params.label ? " " + params.label : "") };
}

// Refuses before saving what the card could not be sent.
function checkFaces(canvas, props, replacing) {
  const others = (plotContextOf(canvas).curves ?? []).filter((o) => o.z !== undefined && o.id !== replacing);
  const total = others.reduce((n, o) => n + facesOf(o), facesOf(props));
  if (total > MAX_FACES) throw new Error("too much 3D surface for one canvas (" + total + " faces, at most " + MAX_FACES + "): use fewer samples or a new canvas");
}

export function run(capability, params, { canvas }) {
  if (capability.startsWith("draw_")) return drawFigure(capability, params, canvas);
  if (capability === "plot_function") {
    const fn = compileExpression(params.expression);
    const axes = pickAxes(canvas, params.frame);
    // The same quad as the axes have asks for no change (a step run again on the axes it made).
    if (axes && params.quad && JSON.stringify(params.quad) !== JSON.stringify(axes.quad)) throw new Error("this canvas already has axes; move them with set_axes { quad }");
    const ops = axes ? [] : [newAxes(params, fn)];
    ops.push({
      op: "object.create", type: "function-plot",
      props: { expression: fn.source, frame: axes ? axes.id : "$axes", ...(params.domain ? { domain: params.domain } : {}),
        ...(params.label !== undefined ? { label: params.label } : {}),
        ...(params.labelMode !== undefined ? { labelMode: params.labelMode } : {}), ...style(params.color) },
    });
    return { operations: ops, method: "adaptive sampling of the parsed expression", summary: "y = " + fn.source + (axes ? " on axes " + axes.id : " on new axes") };
  }
  if (capability === "plot_parametric") {
    const fn = compileParametric(params), tRange = params.tRange ?? [0, TWO_PI];
    return { ...planeCurve(params, canvas, "parametric-plot", { x: fn.x.source, y: fn.y.source, tRange }, () => parametricBox(fn, tRange, params),
      "(" + fn.x.source + ", " + fn.y.source + ")"), method: "adaptive sampling over t" };
  }
  if (capability === "plot_implicit") {
    const fn = compileEquation(params.equation);
    return { ...planeCurve(params, canvas, "implicit-plot", { equation: fn.source }, () => implicitBox(fn), fn.source),
      method: "marching squares on a grid; a curve that touches zero without changing sign is not found" };
  }
  if (capability === "plot_3d") {
    const keys = ["x", "y", "z", "xRange", "yRange", "zRange", "uRange", "vRange", "tRange", "azimuth", "elevation", "samples", "region", "title", "label"];
    const props = { ...Object.fromEntries(keys.filter((k) => params[k] !== undefined).map((k) => [k, params[k]])), ...style(params.color) };
    // x, y, z without a range: a curve over t.
    if (props.x !== undefined && !props.tRange && !props.uRange && !props.vRange) props.tRange = [0, TWO_PI];
    compile3d(props);
    checkFaces(canvas, props);
    return { operations: [{ op: "object.create", type: "plot-3d", props }], summary: "3D " + kindOf3d(props) + " z = " + props.z,
      method: "orthographic projection of sampled points, far faces drawn first" };
  }
  if (capability === "update_plot") {
    const plots = plotContextOf(canvas);
    const target = [...plots.plots, ...(plots.curves ?? [])].find((o) => o.id === params.object);
    if (!target) throw new Error(params.object + " is not a function plot or curve on this canvas");
    // Each kind of plot takes its own formula fields.
    const view = ["azimuth", "elevation", "zRange", "samples"];
    const kind = target.equation !== undefined ? ["equation"] : target.z !== undefined ? {
      surface: ["z", "xRange", "yRange", ...view], parametric: ["x", "y", "z", "uRange", "vRange", ...view], curve: ["x", "y", "z", "tRange", ...view],
    }[kindOf3d(target)] : target.x !== undefined ? ["x", "y", "tRange"] : ["expression", "domain"];
    const fields = ["expression", "domain", "equation", "x", "y", "z", "xRange", "yRange", "uRange", "vRange", "tRange", ...view];
    const wrong = fields.filter((k) => params[k] !== undefined && !kind.includes(k));
    if (wrong.length) throw new Error(target.id + " takes " + kind.join(", ") + ", not " + wrong.join(", "));
    if (params.expression) compileExpression(params.expression);
    const props = {
      ...Object.fromEntries(kind.filter((k) => !["expression", "domain"].includes(k) && params[k] !== undefined).map((k) => [k, params[k]])),
      ...(params.expression ? { expression: params.expression } : {}), ...(params.domain ? { domain: params.domain } : {}),
      ...(params.label !== undefined ? { label: params.label } : {}),
      ...(params.labelMode !== undefined ? { labelMode: params.labelMode } : {}),
      ...(params.color ? { style: { ...(target.style ?? {}), color: params.color } } : {}),
    };
    if (!Object.keys(props).length) throw new Error("nothing to change: give " + kind.join(", ") + ", color, label or labelMode");
    if (target.z !== undefined && props.samples !== undefined) checkFaces(canvas, { ...target, ...props }, target.id);
    return { operations: [{ op: "object.update", id: target.id, props }], summary: "updated " + target.id };
  }
  if (capability === "set_axes") {
    const axes = pickAxes(canvas, params.object);
    const props = {
      ...(params.xRange ? { xRange: params.xRange } : {}), ...(params.yRange ? { yRange: params.yRange } : {}),
      ...(params.grid !== undefined ? { grid: params.grid } : {}), ...(params.piTicks !== undefined ? { xTicks: params.piTicks ? "pi" : "auto" } : {}),
      ...(params.title !== undefined ? { title: params.title } : {}), ...(params.xLabel !== undefined ? { xLabel: params.xLabel } : {}),
      ...(params.yLabel !== undefined ? { yLabel: params.yLabel } : {}),
      ...(params.quad ? { quad: params.quad } : {}),
    };
    if (!axes) return { operations: [{ ...newAxes(params, null), props: { xRange: [-10, 10], yRange: [-10, 10], ...props } }], summary: "new axes" };
    if (!Object.keys(props).length) throw new Error("nothing to change");
    return { operations: [{ op: "object.update", id: axes.id, props }], summary: "updated axes " + axes.id };
  }
  if (capability === "plot_points") {
    const pts = params.points;
    let axes = pickAxes(canvas, params.frame);
    const ops = [];
    if (!axes) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const span = (lo, hi) => { const pad = (hi - lo || 1) * 0.1; return [round(lo - pad), round(hi + pad)]; };
      ops.push({ ...newAxes({ xRange: span(Math.min(...xs), Math.max(...xs)), yRange: span(Math.min(...ys), Math.max(...ys)) }, null) });
    }
    const kind = params.style === "dots" || pts.length < 2 ? "dots" : "polyline";
    ops.push({ op: "object.create", type: "shape", ...(params.label ? { label: params.label } : {}),
      props: { kind, space: "frame", frame: axes ? axes.id : "$axes", points: pts, ...style(params.color ?? "blue") } });
    return { operations: ops, summary: pts.length + " points" };
  }
  throw new Error("unknown capability " + capability);
}
