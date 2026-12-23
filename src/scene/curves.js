// Curves that are not y = f(x): parametric (x(t), y(t)) and implicit
// (F(x, y) = G(x, y)). Both use the same closed expression language as
// function plots and return polylines in canvas coordinates, cut at the
// edges of the axes' plot area.
import { compileExpression } from "./expression.js";

export function compileParametric({ x, y }) {
  return { x: compileExpression(x, { variables: ["t"] }), y: compileExpression(y, { variables: ["t"] }) };
}

// "x^2 + y^2 = 25", "x*y = 1", or an expression that stands for "= 0".
export function compileEquation(source) {
  const sides = String(source ?? "").split("=");
  if (sides.length > 2) throw new Error("an equation has one = sign, e.g. x^2 + y^2 = 25");
  const [left, right] = sides.map((side) => compileExpression(side, { variables: ["x", "y"] }));
  const fn = right ? (x, y) => left({ x, y }) - right({ x, y }) : (x, y) => left({ x, y });
  return Object.assign(fn, { source: sides.map((s) => s.trim()).join(" = "), usesTrig: left.usesTrig || !!right?.usesTrig });
}

// Cuts a canvas polyline to the rectangle; one line can leave and come back.
export function clipToRect(points, { x, y, x2, y2 }) {
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length >= 2) out.push(cur); cur = []; };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = [b[0] - a[0], b[1] - a[1]];
    let t0 = 0, t1 = 1;
    // Liang-Barsky: p is the direction against each edge, q the room left to it.
    for (const [p, q] of [[-d[0], a[0] - x], [d[0], x2 - a[0]], [-d[1], a[1] - y], [d[1], y2 - a[1]]]) {
      if (p === 0) { if (q < -1e-9) t0 = 2; continue; }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    }
    if (t0 > t1) { flush(); continue; }
    const at = (t) => [a[0] + t * d[0], a[1] + t * d[1]];
    if (t0 > 0) flush();
    if (!cur.length) cur.push(at(t0));
    cur.push(at(t1));
    if (t1 < 1) flush();
  }
  flush();
  return out;
}

const BASE = 400, MAX_DEPTH = 8, MAX_EVALS = 12000, TOLERANCE = 0.0008, JUMP = 0.02;

// Adaptive sampling over t. A point that is not finite is a gap, and so is a
// jump that halving the interval cannot close.
export function sampleParametric(fx, fy, frame, [t0, t1]) {
  let evaluations = 0;
  const at = (t) => {
    evaluations++;
    const x = fx(t), y = fy(t);
    return Number.isFinite(x) && Number.isFinite(y) ? frame.toCanvas(x, y) : null;
  };
  const samples = [];
  const refine = (ta, a, tb, b, depth) => {
    if (depth >= MAX_DEPTH || evaluations >= MAX_EVALS) return;
    const tm = (ta + tb) / 2, m = at(tm);
    const split = a && b && m ? Math.hypot(m[0] - (a[0] + b[0]) / 2, m[1] - (a[1] + b[1]) / 2) > TOLERANCE : a || b || m;
    if (!split) return;
    refine(ta, a, tm, m, depth + 1);
    samples.push([tm, m]);
    refine(tm, m, tb, b, depth + 1);
  };
  let ta = t0, a = at(t0);
  samples.push([ta, a]);
  for (let i = 1; i <= BASE; i++) {
    const tb = t0 + ((t1 - t0) * i) / BASE, b = at(tb);
    refine(ta, a, tb, b, 0);
    samples.push([tb, b]);
    ta = tb; a = b;
  }
  const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const jumps = (lo, p, hi, q) => {
    for (let i = 0; i < 12; i++) {
      const tm = (lo + hi) / 2, m = at(tm);
      if (!m) return true;
      if (far(p, m) > far(m, q)) { hi = tm; q = m; } else { lo = tm; p = m; }
      if (far(p, q) < JUMP / 4) return false;
    }
    return true;
  };
  const runs = [];
  let run = [], last = null;
  for (const [t, p] of samples) {
    if (!p || (last && far(last[1], p) > JUMP && jumps(last[0], last[1], t, p))) { runs.push(run); run = []; }
    if (p) run.push(p);
    last = p ? [t, p] : null;
  }
  runs.push(run);
  return { segments: runs.flatMap((r) => clipToRect(r, frame.region)), evaluations };
}

const NX = 240, NY = 160;

// Marching squares on a grid over the axes' ranges, the crossing on each grid
// edge found by bisection. A sign change across a pole (y = 1/x written as
// y - 1/x = 0) is not a root: there |F| grows instead of going to zero.
// A curve that only touches zero without changing sign is not found.
export function traceImplicit(fn, frame) {
  const [x0, x1] = frame.xRange, [y0, y1] = frame.yRange;
  // A grid line exactly on a zero would hide crossings, so the grid is nudged.
  const X = (i) => x0 + ((x1 - x0) * i) / NX + (i > 0 && i < NX ? (x1 - x0) * 1.3e-7 : 0);
  const Y = (j) => y0 + ((y1 - y0) * j) / NY + (j > 0 && j < NY ? (y1 - y0) * 1.7e-7 : 0);
  const value = [];
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) value.push(fn(X(i), Y(j)));
  const V = (i, j) => value[j * (NX + 1) + i];
  let evaluations = value.length;
  const found = new Map(); // grid edge -> canvas point, or null when it is no root
  const crossing = (key, ax, ay, fa, bx, by, fb) => {
    if (found.has(key)) return found.get(key);
    const limit = Math.min(Math.abs(fa), Math.abs(fb));
    let lo = [ax, ay], hi = [bx, by], flo = fa, mid = lo, fm = fa;
    for (let i = 0; i < 24 && fm !== 0; i++) {
      mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
      fm = fn(mid[0], mid[1]); evaluations++;
      if (!Number.isFinite(fm)) break;
      if ((fm >= 0) === (flo >= 0)) { lo = mid; flo = fm; } else hi = mid;
    }
    const point = Number.isFinite(fm) && Math.abs(fm) <= limit ? frame.toCanvas(mid[0], mid[1]) : null;
    found.set(key, point);
    return point;
  };
  const links = new Map(), points = new Map();
  const link = (a, b) => {
    for (const [from, to] of [[a, b], [b, a]]) (links.get(from[0]) ?? links.set(from[0], []).get(from[0])).push(to[0]);
    points.set(a[0], a[1]); points.set(b[0], b[1]);
  };
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const c = [V(i, j), V(i + 1, j), V(i + 1, j + 1), V(i, j + 1)];
    if (!c.every(Number.isFinite) || c.every((v) => v >= 0) || c.every((v) => v < 0)) continue;
    const corner = [[X(i), Y(j)], [X(i + 1), Y(j)], [X(i + 1), Y(j + 1)], [X(i), Y(j + 1)]];
    const keys = ["h" + i + "," + j, "v" + (i + 1) + "," + j, "h" + i + "," + (j + 1), "v" + i + "," + j];
    const hits = [];
    // Edges bottom, right, top, left; each from its lower or left end.
    for (const [e, [a, b]] of [[0, 1], [1, 2], [3, 2], [0, 3]].entries()) {
      if ((c[a] >= 0) === (c[b] >= 0)) continue;
      const p = crossing(keys[e], ...corner[a], c[a], ...corner[b], c[b]);
      if (p) hits.push([keys[e], p]);
    }
    if (hits.length === 2) link(hits[0], hits[1]);
    else if (hits.length === 4) {
      // A saddle: the value in the middle says which corners are joined.
      const centre = fn((X(i) + X(i + 1)) / 2, (Y(j) + Y(j + 1)) / 2); evaluations++;
      if ((centre >= 0) === (c[0] >= 0)) { link(hits[0], hits[1]); link(hits[2], hits[3]); }
      else { link(hits[0], hits[3]); link(hits[1], hits[2]); }
    }
  }
  const used = new Set(), segments = [];
  const walk = (start) => {
    const line = [points.get(start)];
    let at = start;
    used.add(at);
    for (;;) {
      const next = links.get(at).find((k) => !used.has(k));
      if (next === undefined) break;
      used.add(next); line.push(points.get(next)); at = next;
    }
    // Close the loop when the walk came round to its start.
    if (line.length > 2 && links.get(at).includes(start)) line.push(points.get(start));
    if (line.length >= 2) segments.push(line);
  };
  // Open curves from their ends first, then what is left are loops.
  for (const [key, next] of links) if (next.length === 1 && !used.has(key)) walk(key);
  for (const key of links.keys()) if (!used.has(key)) walk(key);
  return { segments: segments.flatMap((s) => clipToRect(s, frame.region)), evaluations };
}
