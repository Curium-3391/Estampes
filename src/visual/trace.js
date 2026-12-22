// A traced stroke as data (#80). The stroke's vertices are mapped through a
// calibrated frame (frames.js) and, on request, a simple model is fitted to
// them by least squares. Nothing here claims more than a hand-drawn line can
// carry: the vertices are returned unchanged beside the fit, residuals are
// stated, and without a calibration the numbers are image-relative only.
import { mapFramePoints } from "./frames.js";

export const FIT_MODELS = Object.freeze(["none", "linear", "polynomial", "sine"]);
const r6 = (v) => (v === 0 ? 0 : Number(v.toPrecision(6)));

// Samples in data units, or (without `cal`) image-relative with y pointing up.
export function traceSamples(points, cal) {
  if (!cal) return { calibrated: false, samples: points.map((p) => ({ x: r6(p.x), y: r6(1 - p.y) })), skipped: 0, extrapolated: 0 };
  const mapped = mapFramePoints(cal, points, "image-to-data");
  const ok = mapped.filter((m) => m.status === "ok");
  return { calibrated: true, samples: ok.map((m) => m.to), skipped: mapped.length - ok.length, extrapolated: ok.filter((m) => !m.insideCalibrated).length };
}

// Gaussian elimination with partial pivoting; null when singular.
function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-10) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j]; x[r] = s / M[r][r]; }
  return x;
}
function leastSquares(rows, y) {
  const n = rows[0].length;
  const AtA = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0)));
  return solve(AtA, Array.from({ length: n }, (_, i) => rows.reduce((s, r, k) => s + r[i] * y[k], 0)));
}
const term = (v) => (v < 0 ? "-" : "+") + Math.abs(r6(v));
const shifted = (x0) => (r6(x0) === 0 ? "x" : "(x" + term(-x0) + ")");

function fitPolynomial(samples, degree) {
  const xs = samples.map((s) => s.x), x0 = (Math.min(...xs) + Math.max(...xs)) / 2, h = (Math.max(...xs) - Math.min(...xs)) / 2;
  const c = leastSquares(samples.map((s) => Array.from({ length: degree + 1 }, (_, i) => ((s.x - x0) / h) ** i)), samples.map((s) => s.y));
  if (!c) return null;
  // Coefficients of (x - x0)^i, which the expression is written in.
  const a = c.map((v, i) => r6(v / h ** i)), x = shifted(x0);
  return {
    parameters: { x0: r6(x0), coefficients: a },
    f: (v) => a.reduce((s, k, i) => s + k * (v - r6(x0)) ** i, 0),
    expression: a.map((k, i) => (i === 0 ? String(k) : term(k) + "*" + x + (i > 1 ? "^" + i : ""))).join(""),
  };
}

// y = c + a sin(w x) + b cos(w x). Linear in a, b, c for a given w, so w is
// searched: a grid from a quarter period to the sampling limit, then refined.
function fitSine(samples) {
  const xs = samples.map((s) => s.x), ys = samples.map((s) => s.y), x0 = Math.min(...xs), span = Math.max(...xs) - x0;
  const at = (w) => {
    const c = leastSquares(samples.map((s) => [1, Math.sin(w * (s.x - x0)), Math.cos(w * (s.x - x0))]), ys);
    if (!c) return null;
    const sse = samples.reduce((t, s) => t + (s.y - c[0] - c[1] * Math.sin(w * (s.x - x0)) - c[2] * Math.cos(w * (s.x - x0))) ** 2, 0);
    return { w, c, sse };
  };
  const lo = Math.PI / (2 * span), hi = (Math.PI * (samples.length - 1)) / (2 * span), step = Math.PI / (8 * span);
  let best = null;
  for (let w = lo; w <= hi; w += step) { const t = at(w); if (t && (!best || t.sse < best.sse)) best = t; }
  if (!best) return null;
  for (let d = step / 2; d > step / 4096; d /= 2) for (const w of [best.w - d, best.w + d]) { const t = at(w); if (t && t.sse < best.sse) best = t; }
  const w = r6(best.w), [c, a, b] = best.c.map(r6), x = shifted(x0), x1 = r6(x0);
  return {
    parameters: { offset: c, amplitude: r6(Math.hypot(a, b)), angularFrequency: w, period: r6((2 * Math.PI) / w), x0: x1, sin: a, cos: b },
    f: (v) => c + a * Math.sin(w * (v - x1)) + b * Math.cos(w * (v - x1)),
    expression: c + term(a) + "*sin(" + w + "*" + x + ")" + term(b) + "*cos(" + w + "*" + x + ")",
  };
}

// The fitted curve as points, for drawing it back on the picture through the same calibration.
export function curvePoints(fit, domain, n = 128) {
  return Array.from({ length: n }, (_, i) => { const x = domain[0] + (domain[1] - domain[0]) * i / (n - 1); return { x, y: fit(x) }; });
}

export function fitTrace(samples, model, { degree = 2 } = {}) {
  if (model === "none") return null;
  if (!FIT_MODELS.includes(model)) throw new Error("fit must be one of " + FIT_MODELS.join(", "));
  const order = model === "linear" ? 1 : degree;
  // At least two points more than parameters, so a residual means something.
  const need = model === "sine" ? 8 : order + 3;
  const distinct = new Set(samples.map((s) => r6(s.x))).size;
  if (distinct < need) throw new Error("a " + model + " fit needs at least " + need + " points with different x; this stroke has " + distinct);
  const fit = model === "sine" ? fitSine(samples) : fitPolynomial(samples, order);
  if (!fit) throw new Error("the points do not determine a " + model + " fit");
  const res = samples.map((s) => s.y - fit.f(s.x)), mean = samples.reduce((t, s) => t + s.y, 0) / samples.length;
  const sse = res.reduce((t, v) => t + v * v, 0), sst = samples.reduce((t, s) => t + (s.y - mean) ** 2, 0);
  const xs = samples.map((s) => s.x), domain = [r6(Math.min(...xs)), r6(Math.max(...xs))];
  const out = {
    model, ...(model === "polynomial" ? { degree: order } : {}), parameters: fit.parameters, expression: fit.expression,
    domain,
    residual: { rms: r6(Math.sqrt(sse / res.length)), max: r6(Math.max(...res.map(Math.abs))) },
    rSquared: sst > 0 ? r6(1 - sse / sst) : null,
  };
  // Not part of the report: callers that draw the curve ask for it.
  Object.defineProperty(out, "f", { value: fit.f, enumerable: false });
  return out;
}

// True when the stroke goes back over x, so it is not a single y for each x.
export function doublesBack(samples) {
  const xs = samples.map((s) => s.x), span = Math.max(...xs) - Math.min(...xs), eps = span * 0.02;
  let dir = 0, peak = xs[0];
  for (const x of xs) {
    if (dir >= 0 && x > peak) { peak = x; dir = 1; }
    else if (dir <= 0 && x < peak) { peak = x; dir = -1; }
    else if (dir && Math.abs(x - peak) > eps) return true;
  }
  return false;
}
