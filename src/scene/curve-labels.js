// Where each function plot writes its label. The label starts at the end of its own curve; when that would lie on a curve or on another
// label, it moves along its curve to the clearest of a few places. Placement only: the text and the stored object are not changed.
import { PLOT_TYPES } from "./objects.js";

const ALONG = [1, 0.9, 0.8, 0.68, 0.55, 0.42, 0.28, 0.15];
const SHIFT = [-0.025, 0.04, -0.07, 0.09]; // above, below, further above, further below (canvas height units)
const STEP = 0.004;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// An estimate of the box of a text drawn with its right end at (x, y): system fonts are about 0.55 em per Latin letter and 1 em per CJK one.
export function labelBox(text, size, x, y, aspect) {
  const width = [...text].reduce((w, ch) => w + (ch.codePointAt(0) < 0x2e80 ? 0.56 : 1), 0) * size / 1000;
  const height = size / 1000 / aspect;
  return { x0: x - width, x1: x, y0: y - height * 0.85, y1: y + height * 0.25 };
}
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

const densify = (points) => points.flatMap(([x, y], i) => {
  if (!i) return [[x, y]];
  const [px, py] = points[i - 1], n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / STEP));
  return Array.from({ length: n }, (_, k) => [px + ((x - px) * (k + 1)) / n, py + ((y - py) * (k + 1)) / n]);
});

// list: rendered objects [{ object, primitives }] in drawing order. Returns a new list; only plot label positions differ.
export function placeCurveLabels(list, aspect) {
  const curves = list.filter((r) => PLOT_TYPES.includes(r.object.type))
    // Each branch on its own: joining them would put curve where 1/x or tan(x) has a gap.
    .map((r) => r.primitives.filter((p) => p.k === "path").flatMap((p) => densify(p.pts)));
  const points = curves.flat(), placed = [];
  let index = 0;
  return list.map((entry) => {
    if (!PLOT_TYPES.includes(entry.object.type)) return entry;
    const own = curves[index++];
    const primitives = entry.primitives.map((prim) => {
      if (prim.k !== "text" || !own.length) return prim;
      const width = labelBox(prim.text, prim.size, 0, 0, aspect).x0 * -1;
      let best = null;
      // The end of the curve first, so a label that is already clear stays where it has always been.
      const candidates = [[prim.x, prim.y], ...ALONG.flatMap((t) => {
        const [x, y] = own[Math.round(t * (own.length - 1))];
        return SHIFT.map((dy) => [x, y + dy]);
      })];
      for (const [cx, cy] of candidates) {
        const x = clamp(cx, Math.min(width, 0.99), 0.99), y = clamp(cy, 0.03, 0.98), box = labelBox(prim.text, prim.size, x, y, aspect);
        const hits = points.reduce((n, [px, py]) => n + (px > box.x0 && px < box.x1 && py > box.y0 && py < box.y1 ? 1 : 0), 0);
        const score = placed.filter((other) => overlaps(box, other)).length * 1e6 + hits;
        if (!best || score < best.score) best = { x, y, box, score };
        if (!score) break;
      }
      placed.push(best.box);
      return { ...prim, x: Math.round(best.x * 1e5) / 1e5, y: Math.round(best.y * 1e5) / 1e5 };
    });
    return { ...entry, primitives };
  });
}
