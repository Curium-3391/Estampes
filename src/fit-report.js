// A numeric second opinion on how a box sits on the pixels under it, so the
// model can read "left side 12 px too tight" instead of judging by eye.
//
// For each side of an axis-aligned box it measures edge strength (image
// gradient across that side) at every offset within a small margin, and
// reports where the strongest edge is relative to the side. It knows nothing
// about what the object is: it only says where the nearest strong brightness
// step lies. A neighbouring structure, low contrast or noise can mislead it, so
// every result is a reference, never a verification of the claim.
import { entrySharp } from "./image-store.js";

const MAX_SIDE = 1000;          // analysis crop is shrunk to this long side
const MIN_BOX_PX = 6;
const MIN_STRENGTH = 3;         // grey levels per pixel, absolute floor
const MIN_RATIO = 1.6;          // peak must stand out from the profile average
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const round1 = (n) => Math.round(n * 10) / 10;

// Plain boxes only: a rect mark. Other shapes have no sides to compare.
function boxOf(m, entry) {
  if (m.type !== "rect") return null;
  const x0 = Math.min(m.x, m.x2) * entry.width, x1 = Math.max(m.x, m.x2) * entry.width;
  const y0 = Math.min(m.y, m.y2) * entry.height, y1 = Math.max(m.y, m.y2) * entry.height;
  if (![x0, x1, y0, y1].every(Number.isFinite) || x1 - x0 < MIN_BOX_PX || y1 - y0 < MIN_BOX_PX) return null;
  return { x0, x1, y0, y1 };
}

export async function fitReport(entry, marks, ids) {
  const out = [];
  for (const m of marks) {
    if (ids && !ids.includes(m.id)) continue;
    const box = boxOf(m, entry);
    if (!box) continue;
    try { out.push(await fitOne(entry, m.id, box)); } catch { /* a reference only: never fail the call */ }
  }
  return out;
}

async function fitOne(entry, id, box) {
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  const margin = clamp(Math.round(0.2 * Math.min(w, h)), 3, 40);
  const left = Math.max(0, Math.floor(box.x0 - margin)), top = Math.max(0, Math.floor(box.y0 - margin));
  const right = Math.min(entry.width, Math.ceil(box.x1 + margin)), bottom = Math.min(entry.height, Math.ceil(box.y1 + margin));
  const cw = right - left, ch = bottom - top;
  const f = Math.min(1, MAX_SIDE / Math.max(cw, ch));
  const W = Math.max(3, Math.round(cw * f)), H = Math.max(3, Math.round(ch * f));
  const { data } = await entrySharp(entry).extract({ left, top, width: cw, height: ch })
    .greyscale().resize({ width: W, height: H, fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => data[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)];
  const gx = (x, y) => Math.abs(px(x + 1, y) - px(x - 1, y)) / 2;
  const gy = (x, y) => Math.abs(px(x, y + 1) - px(x, y - 1)) / 2;
  // Box in analysis pixels, and the span along each side (inner 80%, to skip corners).
  const bl = (box.x0 - left) * f, br = (box.x1 - left) * f, bt = (box.y0 - top) * f, bb = (box.y1 - top) * f;
  const span = (a, b) => { const pad = (b - a) * 0.1; return [Math.round(a + pad), Math.round(b - pad)]; };
  const [ys0, ys1] = span(bt, bb), [xs0, xs1] = span(bl, br);
  const m = Math.max(2, Math.round(margin * f));
  const sides = {
    left: { at: bl, size: W, sample: (d) => meanOf(ys0, ys1, (y) => gx(Math.round(bl - d), y)), dir: -1 },
    right: { at: br, size: W, sample: (d) => meanOf(ys0, ys1, (y) => gx(Math.round(br + d), y)), dir: 1 },
    top: { at: bt, size: H, sample: (d) => meanOf(xs0, xs1, (x) => gy(x, Math.round(bt - d))), dir: -1 },
    bottom: { at: bb, size: H, sample: (d) => meanOf(xs0, xs1, (x) => gy(x, Math.round(bb + d))), dir: 1 },
  };
  const tol = Math.max(1.5, 0.01 * Math.min(w, h));
  const result = {};
  for (const [name, s] of Object.entries(sides)) {
    const edge = s.at + s.dir * 0; // box side position, analysis px
    // The side must lie inside the picture with room to look on both sides.
    if (edge < 1 || edge > s.size - 2) { result[name] = { status: "at-image-border" }; continue; }
    const profile = [];
    for (let d = -m; d <= m; d++) {
      const pos = edge + s.dir * d;
      profile.push(pos >= 1 && pos <= s.size - 2 ? s.sample(d) : 0);
    }
    const peak = Math.max(...profile), mean = profile.reduce((a, b) => a + b, 0) / profile.length;
    if (!(peak >= MIN_STRENGTH && peak >= MIN_RATIO * Math.max(mean, 1e-6))) { result[name] = { status: "no-clear-edge" }; continue; }
    const d = profile.indexOf(peak) - m;       // + = the edge lies outside the box side
    const offsetPx = round1(d / f);
    result[name] = {
      status: Math.abs(offsetPx) <= tol ? "aligned" : offsetPx > 0 ? "too-tight" : "too-loose",
      offsetPx, strength: round1(peak / Math.max(mean, 1e-6)),
    };
  }
  const clear = Object.values(result).filter((s) => s.offsetPx !== undefined);
  return { id, marginPx: margin, sides: result, aligned: clear.filter((s) => s.status === "aligned").length, measured: clear.length };
}

function meanOf(a, b, fn) {
  let sum = 0, n = 0;
  for (let i = a; i <= b; i++) { sum += fn(i); n++; }
  return n ? sum / n : 0;
}

// One short model-facing paragraph. Says plainly what it is and is not.
export function fitText(fit) {
  if (!fit?.length) return "";
  const lines = fit.map((r) => {
    const parts = Object.entries(r.sides).map(([name, s]) =>
      s.status === "aligned" ? name + " aligned"
        : s.status === "too-tight" ? name + " side " + s.offsetPx + "px too tight (strongest edge is outside the box)"
        : s.status === "too-loose" ? name + " side " + -s.offsetPx + "px too loose (strongest edge is inside the box)"
        : name + " " + s.status.replace(/-/g, " "));
    return r.id + ": " + parts.join(", ");
  });
  return ". FIT CHECK (image pixels, from edge strength within ±margin of each side; a REFERENCE, not verification: a neighbouring structure, low contrast or noise can mislead it, and it does not know what your target is. Decide from the verification image first, then use this to nudge): " + lines.join("; ");
}
