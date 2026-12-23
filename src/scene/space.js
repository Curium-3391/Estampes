// Three-dimensional plots: a surface z = f(x, y), a parametric surface or a
// space curve, seen from an azimuth and an elevation by orthographic
// projection. The result is the same flat primitives as every other object
// (far faces first), so the card, the SVG export and the preview need nothing
// new. Turning the view means new angles and a new drawing.
import { compileExpression } from "./expression.js";

export const DEFAULT_VIEW = Object.freeze({ azimuth: -60, elevation: 30, samples: 16 });
// The faces all 3D surfaces of one canvas may have together: more would not fit
// a host's result with its preview image.
export const MAX_FACES = 600;
export const facesOf = (p) => (kindOf3d(p) === "curve" ? 0 : (p.samples ?? DEFAULT_VIEW.samples) ** 2);
const DEFAULT_REGION = { x: 0.04, y: 0.04, x2: 0.96, y2: 0.96 };
const CURVE_SAMPLES = 600;
const FIELDS = { surface: ["x", "y"], parametric: ["u", "v"], curve: ["t"] };

// Which of the three a set of props describes; throws on a mixture.
export function kindOf3d(p) {
  if ((p.x === undefined) !== (p.y === undefined)) throw new Error("give x and y together with z");
  if (p.x === undefined) {
    if (p.tRange || p.uRange || p.vRange) throw new Error("a surface z = f(x, y) takes xRange and yRange, not tRange, uRange or vRange");
    return "surface";
  }
  if (p.tRange && (p.uRange || p.vRange)) throw new Error("give tRange (a curve) or uRange and vRange (a surface), not both");
  if (p.xRange || p.yRange) throw new Error("x(…), y(…), z(…) take tRange, or uRange and vRange, not xRange or yRange");
  if (p.uRange || p.vRange) return "parametric";
  if (p.tRange) return "curve";
  throw new Error("x, y and z need tRange (a curve) or uRange and vRange (a surface)");
}

export function compile3d(p) {
  const kind = kindOf3d(p), variables = FIELDS[kind];
  const compile = (source) => compileExpression(source, { variables });
  return { kind, z: compile(p.z), ...(kind === "surface" ? {} : { x: compile(p.x), y: compile(p.y) }) };
}

const lerp = ([a, b], s) => a + (b - a) * s;
// The span of the finite values, ignoring the far end of a pole.
function span(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return [-1, 1];
  const all = [v[0], v.at(-1)];
  const mid = [v[Math.floor(v.length * 0.02)], v[Math.ceil(v.length * 0.98) - 1]];
  const [lo, hi] = all[1] - all[0] > 4 * (mid[1] - mid[0]) && mid[1] > mid[0] ? mid : all;
  return hi - lo < 1e-9 ? [lo - 1, hi + 1] : [lo, hi];
}

// Points of the plot in data units, and the box they are shown in.
function sample(p) {
  const f = compile3d(p), n = p.samples ?? DEFAULT_VIEW.samples;
  if (f.kind === "curve") {
    const points = Array.from({ length: CURVE_SAMPLES + 1 }, (_, i) => {
      const t = lerp(p.tRange, i / CURVE_SAMPLES);
      return [f.x(t), f.y(t), f.z(t)];
    });
    const box = [0, 1].map((k) => span(points.map((q) => q[k])));
    return { kind: f.kind, rows: [points], box: [...box, p.zRange ?? span(points.map((q) => q[2]))] };
  }
  const [ra, rb] = f.kind === "surface" ? [p.xRange ?? [-5, 5], p.yRange ?? [-5, 5]] : [p.uRange ?? [0, 2 * Math.PI], p.vRange ?? [0, Math.PI]];
  const rows = Array.from({ length: n + 1 }, (_, j) => Array.from({ length: n + 1 }, (_, i) => {
    const a = lerp(ra, i / n), b = lerp(rb, j / n);
    if (f.kind === "surface") return [a, b, f.z({ x: a, y: b })];
    const at = { u: a, v: b };
    return [f.x(at), f.y(at), f.z(at)];
  }));
  const all = rows.flat();
  const box = f.kind === "surface" ? [ra, rb] : [0, 1].map((k) => span(all.map((q) => q[k])));
  return { kind: f.kind, rows, box: [...box, p.zRange ?? span(all.map((q) => q[2]))] };
}

// Height colours, low to high.
const STOPS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
function colourAt(s) {
  const at = Math.min(1, Math.max(0, s)) * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(at));
  return STOPS[i].map((c, k) => c + (STOPS[i + 1][k] - c) * (at - i));
}
const hex = (rgb) => "#" + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("").toUpperCase();
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const r3 = (q) => q.map((v) => Math.round(v * 1e3) / 1e3); // a face corner: shorter to send, still under 2 px

// colour: a #rrggbb for one colour, or null for height colours.
export function render3d(p, { aspect, colour = null, ink, label }) {
  const data = sample(p), box = data.box;
  // Each axis is stretched to the box; a parametric shape keeps one scale for
  // all three, so a sphere stays round.
  const sizes = box.map(([a, b]) => b - a), widest = Math.max(...sizes);
  const half = data.kind === "surface" ? [1, 1, 0.7] : data.kind === "parametric" ? sizes.map((s) => s / widest || 0.01) : [1, 1, 1];
  const unit = (q) => q.map((v, k) => ((v - box[k][0]) / sizes[k] * 2 - 1) * half[k]);
  const az = (p.azimuth ?? DEFAULT_VIEW.azimuth) * Math.PI / 180, el = (p.elevation ?? DEFAULT_VIEW.elevation) * Math.PI / 180;
  const right = [-Math.sin(az), Math.cos(az), 0];
  const up = [-Math.sin(el) * Math.cos(az), -Math.sin(el) * Math.sin(az), Math.cos(el)];
  const eye = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
  // Canvas units are 1000 wide and 1000*aspect tall. The scale fits the box at
  // every angle, so the plot does not grow and shrink while it is turned.
  const region = p.region ?? DEFAULT_REGION;
  const scale = Math.min((region.x2 - region.x) * 1000, (region.y2 - region.y) * 1000 * aspect) / 2 / (Math.hypot(...half) * 1.12);
  const cx = (region.x + region.x2) / 2, cy = (region.y + region.y2) / 2;
  const project = (u) => [r4(cx + dot(u, right) * scale / 1000), r4(cy - dot(u, up) * scale / 1000 / aspect)];
  const line = (a, b, stroke, width) => ({ k: "path", pts: [project(a), project(b)], stroke, width });
  const text = (u, s, size = 13) => { const [x, y] = project(u); return { k: "text", x, y, text: s, size, anchor: "middle", baseline: "middle", fill: ink }; };

  const out = [];
  // The box: its twelve edges, the ones at the far corner lighter.
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((k) => (i >> k & 1 ? 1 : -1) * half[k]));
  const far = corners.reduce((best, c, i) => (dot(c, eye) < dot(corners[best], eye) ? i : best), 0);
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    if (i & bit) continue;
    out.push(line(corners[i], corners[i | bit], i === far || (i | bit) === far ? "#D8DEE4" : "#9AA5AF", 1));
  }
  let faces = 0, skipped = 0;
  const inZ = (q) => q.every(Number.isFinite) && (!p.zRange || (q[2] >= box[2][0] - 1e-9 && q[2] <= box[2][1] + 1e-9));
  // A surface's height may pass the automatic range near a pole; such faces are left out.
  const near = (q) => inZ(q) && Math.abs(q[2] - (box[2][0] + box[2][1]) / 2) <= sizes[2];
  if (data.kind === "curve") {
    let run = [];
    const stroke = colour ?? "#579DF6";
    const flush = () => { if (run.length >= 2) out.push({ k: "path", pts: run, stroke, width: 3 }); run = []; };
    for (const q of data.rows[0]) { if (near(q)) run.push(project(unit(q))); else { skipped++; flush(); } }
    flush();
  } else {
    const list = [], light = [0.4, -0.3, 0.85];
    for (let j = 0; j + 1 < data.rows.length; j++) for (let i = 0; i + 1 < data.rows[j].length; i++) {
      const q = [data.rows[j][i], data.rows[j][i + 1], data.rows[j + 1][i + 1], data.rows[j + 1][i]];
      if (!q.every(near)) { skipped++; continue; }
      const u = q.map(unit), normal = cross(minus(u[2], u[0]), minus(u[3], u[1]));
      const shade = 0.62 + 0.38 * Math.abs(dot(normal, light)) / (Math.hypot(...normal) * Math.hypot(...light) || 1);
      const height = (q.reduce((s, v) => s + v[2], 0) / 4 - box[2][0]) / sizes[2];
      const base = colour ? [1, 3, 5].map((k) => parseInt(colour.slice(k, k + 2), 16)) : colourAt(height);
      const fill = base.map((c) => c * shade);
      list.push({ depth: u.reduce((s, v) => s + dot(v, eye), 0), primitive: { k: "path", pts: u.map((v) => r3(project(v))), closed: true,
        stroke: hex(fill.map((c) => c * 0.7)), width: 0.6, fill: hex(fill), fillOpacity: 1 } });
    }
    list.sort((a, b) => a.depth - b.depth);
    faces = list.length;
    for (const f of list) out.push(f.primitive);
  }
  // Each axis is named and given its two ends along a bottom edge nearest to
  // the viewer (the height along the left-most upright edge).
  const towards = (k) => (eye[k] >= 0 ? 1 : -1) * half[k];
  const format = (v) => String(Number(v.toPrecision(3))).replace("-", "−");
  const axis = (k, fixed, name) => {
    const at = (s, out2) => fixed.map((v, i) => (i === k ? s * half[k] : v * out2));
    out.push(text(at(-1, 1.14), format(box[k][0])), text(at(1, 1.14), format(box[k][1])), { ...text(at(0, 1.22), name, 15), weight: 700 });
  };
  axis(0, [0, towards(1), -half[2]], "x");
  axis(1, [towards(0), 0, -half[2]], "y");
  const upright = corners.slice(0, 4).reduce((best, c) => (dot(c, right) < dot(best, right) ? c : best));
  const beside = (z, gap) => { const [x, y] = project([upright[0], upright[1], z]); return { k: "text", x: r4(x - gap / 1000), y, size: 13, anchor: "end", baseline: "middle", fill: ink }; };
  out.push({ ...beside(-half[2], 8), text: format(box[2][0]) }, { ...beside(half[2], 8), text: format(box[2][1]) }, { ...beside(0, 8), text: "z", size: 15, weight: 700 });
  const top = region.y + 0.03;
  if (p.title) out.push({ k: "text", x: r4(cx), y: r4(top), text: p.title, size: 18, anchor: "middle", baseline: "middle", fill: ink, weight: 700 });
  if (label) out.push({ k: "text", x: r4(cx), y: r4(region.y2 - 0.015), text: label, size: 14, anchor: "middle", baseline: "auto", fill: ink, weight: 700 });
  return { primitives: out, info: { kind: data.kind, ...(data.kind === "curve" ? {} : { faces }), ...(data.kind !== "curve" && !faces ? { note: "no part of the surface is inside the box" } : {}), ...(skipped ? { skipped } : {}) } };
}
