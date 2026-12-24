// Scene objects: things on a canvas that keep their meaning instead of
// being flattened into pixels or loose marks. A function plot keeps its
// formula and domain, so changing sin(x) to sin(2*x) re-computes it; axes
// keep their ranges, so every plot on them is redrawn when they change.
//
// Modules never draw. They describe objects (type + props) through scene
// operations (scene-ops.js); the trusted renderer here turns each object
// into a small list of drawing primitives in canvas-normalized
// coordinates (0..1 of the canvas image, top-left origin). The widget,
// the SVG export and the preview image all draw those same primitives.
import { apply, fitTransform, invert } from "../image/transform.js";
import { z } from "zod";
import { compileExpression, MAX_EXPRESSION_LENGTH } from "./expression.js";
import { compile3d, render3d } from "./space.js";
import { compileEquation, compileParametric, sampleParametric, traceImplicit } from "./curves.js";

export const COLOR_NAMES = Object.freeze({
  gold: "#E4AE57", blue: "#579DF6", red: "#F2545B", green: "#3DDC84", yellow: "#FFD23F",
  magenta: "#E36BF0", cyan: "#3FD0E0", white: "#FFFFFF", black: "#111111", gray: "#7A8691", ink: "#22303C",
});
const ColorSchema = z.union([z.enum(Object.keys(COLOR_NAMES)), z.string().regex(/^#[0-9a-fA-F]{6}$/)]);
const colorOf = (c, fallback) => COLOR_NAMES[c] ?? (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : fallback);
const Finite = z.number().finite();
// A convex quadrilateral in canvas space (0..1, a little beyond allowed for a
// screen or chart cut off by the picture's edge).
const Corner = z.tuple([z.number().min(-1).max(2), z.number().min(-1).max(2)]);
const Quad = z.array(Corner).length(4).refine((q) => {
  const turns = q.map((a, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); });
  return turns.every((t) => t > 1e-6) || turns.every((t) => t < -1e-6);
}, "quad must be a convex quadrilateral with its corners in order (top left, top right, bottom right, bottom left of the plot)");
const Range = z.tuple([Finite, Finite]).refine(([a, b]) => b > a && b - a < 1e12 && Math.abs(a) < 1e12 && Math.abs(b) < 1e12, "range must be [min, max] with max > min");
const Region = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), x2: z.number().min(0).max(1), y2: z.number().min(0).max(1) })
  .strict().refine((r) => r.x2 - r.x >= 0.05 && r.y2 - r.y >= 0.05, "region must be at least 0.05 wide and tall");
const Style = z.object({
  color: ColorSchema.optional(), width: z.number().min(0.2).max(12).optional(),
  dash: z.enum(["solid", "dashed", "dotted"]).optional(), opacity: z.number().min(0.1).max(1).optional(),
}).strict();
const Text = z.string().max(80);
// How a shape is painted beyond its props, and the group it belongs to. Both
// are kept beside `props` on the object: an older build keeps the object (drawn
// without them) and writes them back, where an unknown prop would drop it.
export const LookSchema = z.object({ fillOpacity: z.number().min(0).max(1).optional(), bold: z.boolean().optional(), align: z.enum(["start", "middle", "end"]).optional() }).strict();
export const GroupSchema = z.string().max(40);
function painted(primitives, look, kind) {
  const parsed = LookSchema.safeParse(look);
  if (!parsed.success) return primitives;
  const { fillOpacity, bold, align } = parsed.data;
  return primitives.map((p) => {
    if (p.k === "text") return { ...p, ...(bold ? { weight: 700 } : {}), ...(align ? { anchor: align } : {}) };
    // An arrow head and the points of dots are solid whatever the fill opacity.
    if (fillOpacity === undefined || !p.fill || kind === "arrow" || kind === "point" || kind === "dots") return p;
    return { ...p, fillOpacity };
  });
}

// Where an object's coordinates live: the canvas itself (0..1, top-left) or
// the cartesian frame of an axes object on the same canvas (y up).
export const SPACES = ["canvas", "frame"];

export const OBJECT_TYPES = {
  image: {
    description: "An independent raster layer with preserved PNG transparency.",
    props: z.object({ png: z.string().max(12000000).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/), region: Region, source: z.string().max(100).optional() }).strict(),
    defaults: {},
  },
  "axes-2d": {
    description: "Cartesian axes with grid, ticks and labels. Function plots and frame-space shapes are drawn through it.",
    props: z.object({
      xRange: Range, yRange: Range,
      region: Region.optional().describe("Part of the canvas the axes occupy; default leaves a margin"),
      quad: Quad.optional().describe("Four canvas corners of the plot area, for axes laid on a tilted picture: data (xMin,yMax), (xMax,yMax), (xMax,yMin), (xMin,yMin). Replaces region"),
      grid: z.boolean().optional(), xTicks: z.enum(["auto", "pi"]).optional(),
      xLabel: Text.optional(), yLabel: Text.optional(), title: Text.optional(), style: Style.optional(),
    }).strict(),
    defaults: { grid: true, xTicks: "auto" },
  },
  "function-plot": {
    description: "y = f(x) drawn through an axes object; keeps the expression so it can be edited and re-computed.",
    props: z.object({
      expression: z.string().min(1).max(MAX_EXPRESSION_LENGTH),
      frame: z.string().min(1).max(64).describe("id of the axes-2d object"),
      domain: Range.optional().describe("x interval; default the axes' xRange"),
      label: Text.optional(),
      labelMode: z.enum(["auto", "custom"]).optional().describe("auto follows the expression; custom preserves label (empty hides it)"),
      style: Style.optional(),
    }).strict(),
    defaults: {},
    dependsOn: (props) => [props.frame],
  },
  "parametric-plot": {
    description: "A curve (x(t), y(t)) drawn through an axes object; keeps both expressions so it can be edited.",
    props: z.object({
      x: z.string().min(1).max(MAX_EXPRESSION_LENGTH), y: z.string().min(1).max(MAX_EXPRESSION_LENGTH),
      tRange: Range, frame: z.string().min(1).max(64).describe("id of the axes-2d object"),
      label: Text.optional(), labelMode: z.enum(["auto", "custom"]).optional(), style: Style.optional(),
    }).strict(),
    defaults: {},
    dependsOn: (props) => [props.frame],
  },
  "implicit-plot": {
    description: "The curve of an equation in x and y drawn through an axes object; keeps the equation so it can be edited.",
    props: z.object({
      equation: z.string().min(1).max(MAX_EXPRESSION_LENGTH), frame: z.string().min(1).max(64).describe("id of the axes-2d object"),
      label: Text.optional(), labelMode: z.enum(["auto", "custom"]).optional(), style: Style.optional(),
    }).strict(),
    defaults: {},
    dependsOn: (props) => [props.frame],
  },
  "plot-3d": {
    description: "A 3D plot seen from a chosen angle: a surface z = f(x, y), a parametric surface (x, y, z of u, v) or a space curve (x, y, z of t).",
    props: z.object({
      z: z.string().min(1).max(MAX_EXPRESSION_LENGTH),
      x: z.string().min(1).max(MAX_EXPRESSION_LENGTH).optional(), y: z.string().min(1).max(MAX_EXPRESSION_LENGTH).optional(),
      xRange: Range.optional(), yRange: Range.optional(), zRange: Range.optional(),
      uRange: Range.optional(), vRange: Range.optional(), tRange: Range.optional(),
      azimuth: z.number().min(-360).max(360).optional(), elevation: z.number().min(-90).max(90).optional(),
      // Bounded so one surface stays well inside a host's result size.
      samples: z.number().int().min(6).max(22).optional(),
      region: Region.optional(), title: Text.optional(), label: Text.optional(), style: Style.optional(),
    }).strict(),
    defaults: {},
  },
  shape: {
    description: "A generic vector shape (polyline, polygon, dots, circle, rect, arrow, point or text) in canvas or frame space.",
    props: z.object({
      kind: z.enum(["polyline", "polygon", "dots", "circle", "rect", "arrow", "point", "text"]),
      space: z.enum(SPACES).optional(), frame: z.string().min(1).max(64).optional(),
      points: z.array(z.tuple([Finite, Finite])).max(2000).optional(),
      x: Finite.optional(), y: Finite.optional(), x2: Finite.optional(), y2: Finite.optional(),
      r: z.number().positive().max(1e12).optional().describe("circle radius in the x units of its space"),
      text: Text.optional(), size: z.number().min(6).max(64).optional(),
      fill: ColorSchema.optional(), smooth: z.boolean().optional(), style: Style.optional(),
    }).strict().superRefine((p, ctx) => {
      const need = (cond, msg) => { if (!cond) ctx.addIssue({ code: "custom", message: msg }); };
      if ((p.space ?? "canvas") === "frame") need(p.frame, "frame space needs frame (an axes-2d id)");
      if (["polyline", "polygon"].includes(p.kind)) need(p.points?.length >= 2, p.kind + " needs at least 2 points");
      if (p.kind === "dots") need(p.points?.length >= 1, "dots needs points");
      if (["circle", "point", "text"].includes(p.kind)) need(p.x !== undefined && p.y !== undefined, p.kind + " needs x and y");
      if (p.kind === "circle") need(p.r !== undefined, "circle needs r");
      if (p.kind === "text") need(p.text, "text needs text");
      if (["rect", "arrow"].includes(p.kind)) need([p.x, p.y, p.x2, p.y2].every((v) => v !== undefined), p.kind + " needs x, y, x2, y2");
    }),
    defaults: {},
    dependsOn: (props) => (props.space === "frame" && props.frame ? [props.frame] : []),
  },
};
// A fact sheet kept with the canvas: a title and rows of label, value and an
// optional https link (for example a plate-solving result). It is not drawn on
// the picture; the widget lists it with the canvas objects and the model reads
// its rows.
OBJECT_TYPES["info-card"] = {
  description: "A fact sheet (title and label/value rows with optional https links) shown beside the canvas, not drawn on the picture (a canvas with nothing but cards also draws them in its preview and export).",
  props: z.object({
    title: z.string().max(80),
    shown: z.boolean().optional().describe("false keeps the card folded away until the user brings it back (default true)"),
    rows: z.array(z.object({
      label: z.string().max(40), value: z.string().max(240),
      href: z.string().max(300).regex(/^https:\/\/[A-Za-z0-9.-]+(?::443)?(?:[\/?#][^\s"'<>]*)?$/).optional(),
    }).strict()).min(1).max(24),
  }).strict(),
  defaults: {},
};
export const OBJECT_TYPE_NAMES = Object.keys(OBJECT_TYPES);

// The curves drawn through axes from a formula.
export const PLOT_TYPES = ["function-plot", "parametric-plot", "implicit-plot"];
export function compilePlot(type, props) {
  if (type === "parametric-plot") return compileParametric(props);
  if (type === "implicit-plot") return compileEquation(props.equation);
  return compileExpression(props.expression);
}

export function validateProps(type, props, where = "props") {
  const spec = OBJECT_TYPES[type];
  if (!spec) throw new Error("Unknown object type " + JSON.stringify(type) + " (known: " + OBJECT_TYPE_NAMES.join(", ") + ")");
  const parsed = spec.props.safeParse(props);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(where + (issue.path.length ? "." + issue.path.join(".") : "") + ": " + issue.message);
  }
  if (type === "plot-3d") compile3d(parsed.data);
  if (PLOT_TYPES.includes(type)) {
    compilePlot(type, parsed.data); // throws a readable parse error
    // Legacy labels are always custom, even when they look like formulas.
    parsed.data.labelMode ??= parsed.data.label === undefined ? "auto" : "custom";
    if (parsed.data.labelMode === "auto") delete parsed.data.label;
  }
  return parsed.data;
}

// ---- Frames -----------------------------------------------------------------
const DEFAULT_REGION = { x: 0.08, y: 0.07, x2: 0.96, y2: 0.9 };
const UNIT_CORNERS = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
const UNIT_REGION = Object.freeze({ x: 0, y: 0, x2: 1, y2: 1 });
// The map from the unit square (the flat plot area) onto the axes' quad.
// The label written at the end of a curve. A long formula (a fitted one, say) would lie across the picture it was fitted to, so its
// numbers are shortened and the rest cut; "≈" says so. The expression itself is kept whole in the object.
const LABEL_CHARS = 32;
const rounded = (text) => text.replace(/\d+\.\d+/g, (n) => String(Number(Number(n).toPrecision(3))));
export function autoLabel(source, prefix = "y") {
  const whole = prefix ? prefix + " = " + source : source;
  if (whole.length <= LABEL_CHARS) return whole;
  const short = prefix ? prefix + " ≈ " + rounded(source) : rounded(source);
  return short.length <= LABEL_CHARS ? short : short.slice(0, LABEL_CHARS - 1) + "…";
}

function quadMap(quad) {
  const to = fitTransform(UNIT_CORNERS, quad.map(([x, y]) => ({ x, y })), "homography");
  const back = to && invert(to);
  if (!back) throw new Error("the axes' quad is degenerate");
  return { to, back };
}
export function frameOf(axes) {
  const p = axes.props;
  const [x0, x1] = p.xRange, [y0, y1] = p.yRange;
  if (p.quad) {
    const { to, back } = quadMap(p.quad), xs = p.quad.map((c) => c[0]), ys = p.quad.map((c) => c[1]);
    const project = (u, v) => { const q = apply(to, u, v); return [q.x, q.y]; };
    return {
      region: { x: Math.min(...xs), y: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) },
      quad: p.quad, project, xRange: p.xRange, yRange: p.yRange,
      toCanvas: (x, y) => project((x - x0) / (x1 - x0), (y1 - y) / (y1 - y0)),
      toFrame: (cx, cy) => { const q = apply(back, cx, cy); return [x0 + q.x * (x1 - x0), y1 - q.y * (y1 - y0)]; },
    };
  }
  const r = p.region ?? DEFAULT_REGION;
  return {
    region: r, xRange: p.xRange, yRange: p.yRange,
    toCanvas: (x, y) => [r.x + ((x - x0) / (x1 - x0)) * (r.x2 - r.x), r.y2 - ((y - y0) / (y1 - y0)) * (r.y2 - r.y)],
    toFrame: (cx, cy) => [x0 + ((cx - r.x) / (r.x2 - r.x)) * (x1 - x0), y0 + ((r.y2 - cy) / (r.y2 - r.y)) * (y1 - y0)],
  };
}
// Tilted axes are drawn flat on the unit square (grid, ticks, sampling,
// clipping) and then every point is projected onto the quad.
const flatAxes = (axes) => { const { quad, ...props } = axes.props; return { ...axes, props: { ...props, region: UNIT_REGION } }; };
function projected(primitives, axes) {
  const { project } = frameOf(axes);
  const at = (x, y) => { const [cx, cy] = project(x, y); return [r5(cx), r5(cy)]; };
  return primitives.map((p) => {
    if (p.k === "path") return { ...p, pts: p.pts.map(([x, y]) => at(x, y)) };
    const [x, y] = at(p.x, p.y);
    return { ...p, x, y };
  });
}

// 1, 2, 5 x 10^k steps giving about `target` ticks.
export function niceTicks(min, max, target = 8) {
  const raw = (max - min) / target, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9 && ticks.length < 60; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return { step, ticks };
}
function piTicks(min, max) {
  const span = (max - min) / Math.PI;
  const div = span <= 3 ? 4 : span <= 8 ? 2 : span <= 16 ? 1 : 0;
  if (!div) return null;
  const step = Math.PI / div, ticks = [];
  for (let k = Math.ceil(min / step); k * step <= max + 1e-9 && ticks.length < 60; k++) ticks.push({ v: k * step, text: piText(k, div) });
  return ticks;
}
function piText(k, div) {
  if (k === 0) return "0";
  const g = gcd(Math.abs(k), div), n = k / g, d = div / g;
  const num = n === 1 ? "π" : n === -1 ? "−π" : (n < 0 ? "−" : "") + Math.abs(n) + "π";
  return d === 1 ? num : num + "/" + d;
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
export function tickText(v, step) {
  if (v === 0) return "0";
  // As many decimals as the step has: 2.5 needs one, 0.25 two.
  let digits = 0;
  while (digits < 6 && Math.abs(step * 10 ** digits - Math.round(step * 10 ** digits)) > 1e-6 * step * 10 ** digits) digits++;
  const abs = Math.abs(v);
  const s = abs >= 1e6 || abs < 1e-4 ? v.toExponential(2) : v.toFixed(digits);
  return s.replace("-", "−");
}

// ---- Function sampling ------------------------------------------------------
// Adaptive sampling in canvas space: start uniform, then split intervals
// whose midpoint is off the straight line by more than `tolerance`. Gaps
// (NaN, outside the y range, or a jump with no point in between, such as
// tan at π/2) end a segment, so asymptotes are never joined.
const TOLERANCE = 0.0008, MAX_EVALS = 6000, MAX_DEPTH = 7, BASE_SAMPLES = 240;
export function sampleFunction(fn, frame, domain) {
  const [d0, d1] = domain;
  const ySpan = frame.yRange[1] - frame.yRange[0], yMid = (frame.yRange[0] + frame.yRange[1]) / 2;
  const visible = (y) => Math.abs(y - yMid) <= ySpan * 0.6;
  let evaluations = 0;
  const f = (x) => { evaluations++; return fn(x); };
  const samples = [];
  const off = (xa, ya, xb, yb, xm, ym) => {
    const a = frame.toCanvas(xa, ya), b = frame.toCanvas(xb, yb), m = frame.toCanvas(xm, ym);
    return Math.hypot(m[0] - (a[0] + b[0]) / 2, m[1] - (a[1] + b[1]) / 2);
  };
  // Adds the samples strictly between a and b, in order.
  const refine = (xa, ya, xb, yb, depth) => {
    if (depth >= MAX_DEPTH || evaluations >= MAX_EVALS) return;
    const xm = (xa + xb) / 2, ym = f(xm);
    const fa = Number.isFinite(ya), fb = Number.isFinite(yb), fm = Number.isFinite(ym);
    // Finite everywhere: split where the curve bends. Around a gap: split
    // to find where the gap starts and ends.
    const split = fa && fb && fm ? off(xa, ya, xb, yb, xm, ym) > TOLERANCE : fa || fb || fm;
    if (!split) return;
    refine(xa, ya, xm, ym, depth + 1);
    samples.push([xm, ym]);
    refine(xm, ym, xb, yb, depth + 1);
  };
  let xa = d0, ya = f(d0);
  samples.push([xa, ya]);
  for (let i = 1; i <= BASE_SAMPLES; i++) {
    const xb = d0 + ((d1 - d0) * i) / BASE_SAMPLES, yb = f(xb);
    refine(xa, ya, xb, yb, 0);
    samples.push([xb, yb]);
    xa = xb; ya = yb;
  }
  // Split into drawable runs: NaN is a gap, and so is a jump between
  // neighbours that bisection cannot close (tan at pi/2, 1/x at 0).
  const segments = [];
  let run = [];
  const flush = () => { if (run.length >= 2) segments.push(run); run = []; };
  for (let i = 0; i < samples.length; i++) {
    const [x, y] = samples[i];
    if (!Number.isFinite(y)) { flush(); continue; }
    const prev = run.at(-1);
    if (prev && Math.abs(y - prev[1]) > ySpan * 0.04) {
      // Both off screen: only crossing the whole view matters. Otherwise
      // bisect, within a budget, to tell a jump from a steep stretch.
      if (!visible(y) && !visible(prev[1])) { if ((y > yMid) !== (prev[1] > yMid)) flush(); }
      else if (evaluations < MAX_EVALS * 2 && jumps(f, prev[0], prev[1], x, y, ySpan)) flush();
    }
    run.push([x, y]);
  }
  flush();
  const canvas = segments.map((s) => s.map(([x, y]) => frame.toCanvas(x, y)));
  return { segments: canvas.flatMap((s) => clipToFrame(s, frame)).map((s) => simplify(s)), evaluations };
}
function jumps(f, xa, ya, xb, yb, span) {
  for (let i = 0; i < 12; i++) {
    const xm = (xa + xb) / 2, ym = f(xm);
    if (!Number.isFinite(ym)) return true;
    if (Math.abs(ym - ya) > Math.abs(ym - yb)) { xb = xm; yb = ym; } else { xa = xm; ya = ym; }
    if (Math.abs(yb - ya) < span * 0.02) return false;
  }
  return true;
}
// Cut a canvas-space polyline at the frame's top and bottom edges.
function clipToFrame(points, frame) {
  const { y: top, y2: bottom } = frame.region, out = [];
  let cur = [];
  const inside = (p) => p[1] >= top - 1e-9 && p[1] <= bottom + 1e-9;
  const edge = (a, b) => {
    const yEdge = (a[1] < top || b[1] < top) ? top : bottom, t = (yEdge - a[1]) / (b[1] - a[1]);
    return [a[0] + t * (b[0] - a[0]), yEdge];
  };
  for (let i = 0; i < points.length; i++) {
    const p = points[i], prev = points[i - 1];
    if (inside(p)) {
      if (prev && !inside(prev)) cur.push(edge(prev, p));
      cur.push(p);
    } else if (prev && inside(prev)) { cur.push(edge(prev, p)); out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out.filter((s) => s.length >= 2);
}
// Ramer-Douglas-Peucker with a tolerance well under a screen pixel.
function simplify(points, tol = 0.0003) {
  if (points.length < 3) return points;
  // A closed curve has no chord to measure from: simplify its two halves.
  const first = points[0], end = points.at(-1);
  if (points.length > 4 && Math.hypot(end[0] - first[0], end[1] - first[1]) <= tol) {
    const half = points.length >> 1;
    return [...simplify(points.slice(0, half + 1), tol), ...simplify(points.slice(half), tol).slice(1)];
  }
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-12;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

// ---- Rendering --------------------------------------------------------------
// Primitives: {k:"path", pts:[[x,y]...], closed?, smooth?, stroke, width, dash?, fill?, opacity?}
//             {k:"text", x, y, text, size, anchor, baseline, fill, weight?}
//             {k:"circle", x, y, r, fill?, stroke?, width?}
// x/y are 0..1 of the canvas; width, size and r are canvas units (the
// canvas is 1000 units wide), the same scale marks use.
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const pt = ([x, y]) => [r5(x), r5(y)];
const DASH = { dashed: [8, 6], dotted: [2, 5] };
const styled = (style = {}, fallback, width = 2.5) => ({
  stroke: colorOf(style.color, fallback), width: style.width ?? width,
  ...(style.dash && style.dash !== "solid" ? { dash: DASH[style.dash] } : {}),
  ...(style.opacity && style.opacity < 1 ? { opacity: style.opacity } : {}),
});

function renderAxes(obj, aspect, titleFloor = 0.02) {
  const p = obj.props, frame = frameOf(obj), r = frame.region, out = [];
  const ink = colorOf(p.style?.color, COLOR_NAMES.ink), grid = "#C9D1D8";
  const [x0, x1] = p.xRange, [y0, y1] = p.yRange;
  const xt = (p.xTicks === "pi" && piTicks(x0, x1)) || niceTicks(x0, x1, 9).ticks.map((v, _, a) => ({ v, text: tickText(v, a[1] - a[0] || 1) }));
  const ys = niceTicks(y0, y1, 7);
  const yt = ys.ticks.map((v) => ({ v, text: tickText(v, ys.step) }));
  const X = (v) => frame.toCanvas(v, y0)[0], Y = (v) => frame.toCanvas(x0, v)[1];
  if (p.grid !== false) {
    for (const t of xt) out.push({ k: "path", pts: [pt([X(t.v), r.y]), pt([X(t.v), r.y2])], stroke: grid, width: 1 });
    for (const t of yt) out.push({ k: "path", pts: [pt([r.x, Y(t.v)]), pt([r.x2, Y(t.v)])], stroke: grid, width: 1 });
  }
  out.push({ k: "path", pts: [pt([r.x, r.y]), pt([r.x2, r.y]), pt([r.x2, r.y2]), pt([r.x, r.y2])], closed: true, stroke: grid, width: 1.2 });
  // Axis lines through 0 when 0 is in range, else along the frame edge.
  const ax = y0 <= 0 && y1 >= 0 ? Y(0) : r.y2, ay = x0 <= 0 && x1 >= 0 ? X(0) : r.x;
  out.push({ k: "path", pts: [pt([r.x, ax]), pt([r.x2, ax])], stroke: ink, width: 2 });
  out.push({ k: "path", pts: [pt([ay, r.y]), pt([ay, r.y2])], stroke: ink, width: 2 });
  const tick = 0.008, size = 13;
  for (const t of xt) {
    const x = X(t.v);
    out.push({ k: "path", pts: [pt([x, ax - tick * aspect]), pt([x, ax + tick * aspect])], stroke: ink, width: 1.6 });
    if (t.v !== 0 || ay === r.x) out.push({ k: "text", x: r5(x), y: r5(Math.min(r.y2 + 0.012, ax + 0.012)), text: t.text, size, anchor: "middle", baseline: "hanging", fill: ink });
  }
  for (const t of yt) {
    const y = Y(t.v);
    out.push({ k: "path", pts: [pt([ay - tick, y]), pt([ay + tick, y])], stroke: ink, width: 1.6 });
    if (t.v !== 0 || ax === r.y2) out.push({ k: "text", x: r5(Math.max(r.x - 0.006, ay - 0.013)), y: r5(y), text: t.text, size, anchor: "end", baseline: "middle", fill: ink });
  }
  if (p.xLabel) out.push({ k: "text", x: r5(r.x2), y: r5(ax - 0.015), text: p.xLabel, size: 15, anchor: "end", baseline: "auto", fill: ink, weight: 700 });
  if (p.yLabel) out.push({ k: "text", x: r5(ay + 0.008), y: r5(r.y + 0.02), text: p.yLabel, size: 15, anchor: "start", baseline: "hanging", fill: ink, weight: 700 });
  if (p.title) out.push({ k: "text", x: r5((r.x + r.x2) / 2), y: r5(Math.max(titleFloor, r.y - 0.035)), text: p.title, size: 18, anchor: "middle", baseline: "middle", fill: ink, weight: 700 });
  return out;
}

function renderFunction(obj, axes) {
  const p = obj.props, frame = frameOf(axes), fn = compileExpression(p.expression);
  const [a, b] = p.domain ?? frame.xRange;
  const lo = Math.max(a, frame.xRange[0]), hi = Math.min(b, frame.xRange[1]);
  if (!(hi > lo)) return { primitives: [], info: { segments: 0, points: 0, note: "domain is outside the axes' x range" } };
  const { segments, evaluations } = sampleFunction(fn, frame, [lo, hi]);
  const stroke = styled(p.style, COLOR_NAMES.blue, 3);
  const prims = segments.map((s) => ({ k: "path", pts: s.map(pt), ...stroke }));
  return labelled(obj, frame, segments, evaluations, stroke, prims, () => autoLabel(fn.source));
}

// A curve's primitives with its label at the end of the last stretch.
function labelled(obj, frame, segments, evaluations, stroke, prims, auto) {
  const p = obj.props;
  const label = p.labelMode === "auto" ? auto() : p.label ?? (p.labelMode === "custom" ? "" : auto());
  const last = segments.at(-1)?.at(-1);
  if (last && label) prims.push({ k: "text", x: r5(Math.min(last[0], frame.region.x2 - 0.01)), y: r5(Math.max(frame.region.y + 0.02, last[1] - 0.025)),
    text: label.slice(0, 80), size: 14, anchor: "end", baseline: "auto", fill: stroke.stroke, weight: 700 });
  return { primitives: prims, info: { segments: segments.length, points: segments.reduce((n, s) => n + s.length, 0), evaluations } };
}

// Parametric and implicit curves.
function renderCurve(obj, axes) {
  const p = obj.props, frame = frameOf(axes);
  const compiled = compilePlot(obj.type, p);
  const implicit = obj.type === "implicit-plot";
  const traced = implicit ? traceImplicit(compiled, frame) : sampleParametric(compiled.x, compiled.y, frame, p.tRange);
  const segments = traced.segments.map((s) => simplify(s));
  const stroke = styled(p.style, COLOR_NAMES.blue, 3);
  const prims = segments.map((s) => ({ k: "path", pts: s.map(pt), ...stroke }));
  const result = labelled(obj, frame, segments, traced.evaluations, stroke, prims,
    () => autoLabel(implicit ? compiled.source : "(" + compiled.x.source + ", " + compiled.y.source + ")", ""));
  return segments.length ? result : { ...result, info: { ...result.info, note: "no part of the curve is inside the axes' ranges" } };
}

function renderShape(obj, axes, aspect) {
  const p = obj.props, frame = (p.space ?? "canvas") === "frame" ? frameOf(axes) : null;
  const map = frame ? ([x, y]) => frame.toCanvas(x, y) : ([x, y]) => [x, y];
  const stroke = styled(p.style, COLOR_NAMES.gold, 2.5), fill = p.fill ? colorOf(p.fill) : undefined;
  const at = map([p.x ?? 0, p.y ?? 0]);
  switch (p.kind) {
    case "polyline": case "polygon":
      return [{ k: "path", pts: p.points.map((q) => pt(map(q))), ...(p.kind === "polygon" ? { closed: true } : {}), ...(p.smooth ? { smooth: true } : {}),
        ...stroke, ...(fill ? { fill } : {}) }];
    case "rect": {
      // Corner by corner, so a rect on tilted axes is the right trapezoid.
      return [{ k: "path", pts: [[p.x, p.y], [p.x2, p.y], [p.x2, p.y2], [p.x, p.y2]].map((q) => pt(map(q))), closed: true, ...stroke, ...(fill ? { fill } : {}) }];
    }
    case "arrow": {
      const a = map([p.x, p.y]), b = map([p.x2, p.y2]), ang = Math.atan2((b[1] - a[1]) / aspect, b[0] - a[0]), h = 0.018;
      const wing = (t) => pt([b[0] - h * Math.cos(ang + t), b[1] - h * Math.sin(ang + t) * aspect]);
      return [{ k: "path", pts: [pt(a), pt(b)], ...stroke }, { k: "path", pts: [wing(0.45), pt(b), wing(-0.45)], closed: true, ...stroke, fill: stroke.stroke }];
    }
    case "circle": {
      // On tilted axes a circle is no longer a circle: draw its projection.
      if (frame?.quad) return [{ k: "path", pts: Array.from({ length: 48 }, (_, i) => pt(map([p.x + p.r * Math.cos((i * Math.PI) / 24), p.y + p.r * Math.sin((i * Math.PI) / 24)]))), closed: true, ...stroke, ...(fill ? { fill } : {}) }];
      // r is in x units of the space; turn it into canvas units (0..1000).
      const rx = frame ? Math.abs(frame.toCanvas(p.x + p.r, p.y)[0] - at[0]) : p.r;
      return [{ k: "circle", x: r5(at[0]), y: r5(at[1]), r: r5(rx * 1000), stroke: stroke.stroke, width: stroke.width, ...(fill ? { fill } : {}) }];
    }
    case "point": return [{ k: "circle", x: r5(at[0]), y: r5(at[1]), r: 5, fill: fill ?? stroke.stroke, stroke: "#FFFFFF", width: 1.5 }];
    case "dots": return p.points.map((q) => { const [x, y] = map(q); return { k: "circle", x: r5(x), y: r5(y), r: 4, fill: fill ?? stroke.stroke, stroke: "#FFFFFF", width: 1 }; });
    case "text": return p.text.split(/\r?\n/).map((text, i) => ({ k: "text", x: r5(at[0]), y: r5(at[1] + i * (p.size ?? 15) * 1.25 / 1000 / aspect), text, size: p.size ?? 15, anchor: "start", baseline: "middle", fill: fill ?? stroke.stroke }));
  }
  return [];
}

// Render one object given the canvas aspect (height / width) and a lookup
// for frames. Returns { primitives, info } and never throws for a broken
// reference: a plot whose axes were deleted renders nothing and says why.
export function renderObject(obj, { lookup, aspect = 0.625 }) {
  const needsFrame = PLOT_TYPES.includes(obj.type) || (obj.type === "shape" && obj.props.space === "frame");
  const axes = needsFrame ? lookup(obj.props.frame) : null;
  if (needsFrame && axes?.type !== "axes-2d") return { primitives: [], info: { note: "frame " + obj.props.frame + " is not an axes-2d object on this canvas" } };
  try {
    if (obj.type === "info-card") return { primitives: [], info: {} };
    if (obj.type === "axes-2d") return { primitives: obj.props.quad ? projected(renderAxes(flatAxes(obj), aspect, -1), obj) : renderAxes(obj, aspect), info: {} };
    if (PLOT_TYPES.includes(obj.type)) {
      const render = obj.type === "function-plot" ? renderFunction : renderCurve;
      if (!axes.props.quad) return render(obj, axes);
      const flat = render(obj, flatAxes(axes));
      return { ...flat, primitives: projected(flat.primitives, axes) };
    }
    if (obj.type === "plot-3d") {
      const p = obj.props;
      const source = (p.x === undefined ? "z = " + p.z : "(" + [p.x, p.y, p.z].join(", ") + ")");
      return render3d(p, { aspect, ink: COLOR_NAMES.ink, colour: colorOf(p.style?.color, null),
        label: (p.label ?? autoLabel(source, "")).slice(0, 80) });
    }
    if (obj.type === "image") return { primitives: [{ k: "image", ...obj.props.region, href: obj.props.png }], info: {} };
    if (obj.type === "shape") return { primitives: painted(renderShape(obj, axes, aspect), obj.look, obj.props.kind), info: {} };
  } catch (error) {
    return { primitives: [], info: { note: String(error?.message || error) } };
  }
  return { primitives: [], info: { note: "no renderer for " + obj.type } };
}

// ---- SVG --------------------------------------------------------------------
const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
const BASELINE = { hanging: "hanging", middle: "central", auto: "auto" };
// The same primitives as SVG elements, in pixels of a W x H canvas.
export function primitivesSvg(prims, W, H) {
  const u = W / 1000, X = (x) => Math.round(x * W * 10) / 10, Y = (y) => Math.round(y * H * 10) / 10;
  return prims.map((p) => {
    if (p.k === "image" && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(p.href)) return `<image x="${X(p.x)}" y="${Y(p.y)}" width="${X(p.x2-p.x)}" height="${Y(p.y2-p.y)}" preserveAspectRatio="none" href="${p.href}"/>`;
    if (p.k === "path") {
      const d = "M" + p.pts.map(([x, y]) => X(x) + " " + Y(y)).join("L") + (p.closed ? "Z" : "");
      return `<path d="${d}" fill="${p.fill ? xml(p.fill) : "none"}"${p.fill ? ` fill-opacity="${p.fillOpacity ?? 0.25}"` : ""} stroke="${xml(p.stroke)}" stroke-width="${Math.round(p.width * u * 10) / 10}"` +
        ` stroke-linejoin="round" stroke-linecap="round"${p.dash ? ` stroke-dasharray="${p.dash.map((d) => Math.round(d * u * 10) / 10).join(" ")}"` : ""}${p.opacity ? ` opacity="${p.opacity}"` : ""}/>`;
    }
    if (p.k === "circle") {
      return `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${Math.round(p.r * u * 10) / 10}" fill="${p.fill ? xml(p.fill) : "none"}"${p.fillOpacity === undefined ? "" : ` fill-opacity="${p.fillOpacity}"`}${p.stroke ? ` stroke="${xml(p.stroke)}" stroke-width="${Math.round((p.width ?? 1.5) * u * 10) / 10}"` : ""}/>`;
    }
    if (p.k === "text") {
      return `<text x="${X(p.x)}" y="${Y(p.y)}" font-family="system-ui, -apple-system, Segoe UI, Arial, sans-serif" font-size="${Math.round(p.size * u * 10) / 10}"` +
        ` text-anchor="${p.anchor ?? "start"}" dominant-baseline="${BASELINE[p.baseline] ?? "auto"}" fill="${xml(p.fill)}"${p.weight ? ` font-weight="${p.weight}"` : ""}>${xml(p.text)}</text>`;
    }
    return "";
  }).join("");
}
