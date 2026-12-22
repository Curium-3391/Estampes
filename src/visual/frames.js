// Calibrated coordinate frames between an image and a data space (#79, B1).
// A photo of an instrument screen, a chart or a printed grid has its own
// coordinates (normalized 0..1 of the oriented source image, top-left origin)
// and the thing photographed has another (volts and nanoseconds, millimetres
// on a board). Four or more matched points fix a projective map between them
// (an affine one with three or more, for a straight-on view). This module
// fits the map, says how far to trust it and maps points both ways. It is
// pure and deterministic: nothing here reads an image or writes storage.
//
// What it does not do: it never claims a physical unit unless the caller names
// one, it does not model lens or screen curvature (a CRT needs a nonlinear
// model), and a fit through exactly four (homography) or three (affine)
// points has no spare point to check against, so its confidence is
// "unverified" however small the residual.
import { apply, fitTransform, invert, roundMatrix } from "../image/transform.js";

export const FRAME_VERSION = "1";
export const FRAME_MODELS = Object.freeze(["homography", "affine"]);
export const MIN_PAIRS = Object.freeze({ affine: 3, homography: 4 });
export const MAX_PAIRS = 24;

const finite = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
const r5 = (v) => (v === 0 ? 0 : Number(v.toPrecision(7)));
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

// Convex hull (monotone chain), counter-clockwise on a y-up plane.
export function convexHull(points) {
  const p = points.map(({ x, y }) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
export function polygonArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a.x * b.y - b.x * a.y; }
  return Math.abs(s) / 2;
}
export function insideHull(hull, pt, eps = 1e-9) {
  if (hull.length < 3) return false;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    if ((b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x) < -eps) return false;
  }
  return true;
}
const bboxArea = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
};

// How close to a line a set of points is: hull area over bounding-box area
// of the hull's own principal frame is overkill here; the plain ratio to the
// axis box catches the cases that matter (a line, a thin sliver) except a
// 45 degree line, which the area floor catches.
function spread(pts) {
  const hull = convexHull(pts), area = polygonArea(hull), box = bboxArea(pts);
  return { hull, area, ratio: box > 0 ? area / box : 0 };
}

const minDistance = (pts) => {
  let m = Infinity;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) m = Math.min(m, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
  return m;
};

function fit(pairs, model) {
  const image = pairs.map((p) => p.image), data = pairs.map((p) => p.data);
  const imageToData = fitTransform(image, data, model);
  if (!imageToData) return null;
  const dataToImage = invert(imageToData);
  return dataToImage ? { imageToData, dataToImage } : null;
}

// Every calibration point must sit in front of the projective horizon in both
// directions, or the map folds the plane over and "inside" means nothing.
const wellOriented = (pairs, f) =>
  pairs.every((p) => apply(f.imageToData, p.image.x, p.image.y).w > 0 && apply(f.dataToImage, p.data.x, p.data.y).w > 0) ||
  pairs.every((p) => apply(f.imageToData, p.image.x, p.image.y).w < 0 && apply(f.dataToImage, p.data.x, p.data.y).w < 0);

// pairs: [{ image: {x, y} (0..1 of the oriented source), data: {x, y} (data units) }]
// size: { width, height } of the oriented source in pixels, for errors in pixels.
export function fitFrame({ pairs, model = "homography", size, dataUnits } = {}) {
  if (!FRAME_MODELS.includes(model)) throw new Error("model must be " + FRAME_MODELS.join(" or "));
  if (!Array.isArray(pairs)) throw new Error("pairs must be an array");
  const need = MIN_PAIRS[model];
  if (pairs.length < need) throw new Error(model + " needs at least " + need + " matched points, got " + pairs.length);
  if (pairs.length > MAX_PAIRS) throw new Error("at most " + MAX_PAIRS + " matched points");
  if (!pairs.every((p) => finite(p?.image) && finite(p?.data))) throw new Error("every matched point needs finite image and data x/y");
  if (!size || !(size.width > 0) || !(size.height > 0)) throw new Error("size {width, height} of the image is required");
  const image = pairs.map((p) => p.image), data = pairs.map((p) => p.data);
  if (!image.every((p) => p.x >= -1 && p.x <= 2 && p.y >= -1 && p.y <= 2)) throw new Error("image points are 0..1 of the picture (a little outside is allowed); check `units`");
  if (minDistance(image) < 1e-4) throw new Error("two calibration points sit at the same place in the image");
  const dataScale = Math.max(1e-300, Math.max(...data.map((p) => Math.abs(p.x))), Math.max(...data.map((p) => Math.abs(p.y))));
  if (minDistance(data) < 1e-9 * dataScale) throw new Error("two calibration points have the same data coordinates");
  const si = spread(image), sd = spread(data);
  if (si.ratio < 0.05 || si.area < 1e-4) throw new Error("the calibration points are nearly on one line in the image; spread them over the grid corners");
  if (sd.ratio < 0.05) throw new Error("the calibration points are nearly on one line in the data space; spread them over the grid corners");

  const f = fit(pairs, model);
  if (!f) throw new Error("these points do not determine a transform (degenerate configuration)");
  if (!wellOriented(pairs, f)) throw new Error("the fitted map folds the plane over (the points do not form a consistent grid); check the pairing");

  const px = ([x, y]) => [x * size.width, y * size.height];
  const errs = (g, ps) => ({
    imagePx: ps.map((p) => { const q = apply(g.dataToImage, p.data.x, p.data.y); return Math.hypot(...px([q.x - p.image.x, q.y - p.image.y])); }),
    data: ps.map((p) => { const q = apply(g.imageToData, p.image.x, p.image.y); return Math.hypot(q.x - p.data.x, q.y - p.data.y); }),
  });
  const fitErr = errs(f, pairs);
  const summary = (a) => ({ median: r5(median(a)), max: r5(Math.max(...a)) });

  let heldOut = null;
  if (pairs.length > need) {
    const px2 = [], dat = [];
    let failed = 0;
    pairs.forEach((p, i) => {
      const g = fit(pairs.filter((_, j) => j !== i), model);
      if (!g) { failed++; return; }
      const e = errs(g, [p]);
      px2.push(e.imagePx[0]); dat.push(e.data[0]);
    });
    heldOut = px2.length ? { scheme: "leave-one-out", count: px2.length, failedFits: failed, imagePx: summary(px2), data: summary(dat) } : null;
  }

  const coverage = r5(si.area), reasons = [];
  let confidence;
  if (!heldOut) {
    confidence = "unverified";
    reasons.push("exactly " + need + " points fit a " + model + " exactly; there is no spare point to check it against");
  } else if (heldOut.count < 2) confidence = "unverified";
  else if (heldOut.imagePx.max <= 2 && coverage >= 0.25 && !heldOut.failedFits) confidence = "high";
  else if (heldOut.imagePx.max <= 6 && coverage >= 0.05) confidence = "medium";
  else confidence = "low";
  if (heldOut) reasons.push("leave-one-out error up to " + heldOut.imagePx.max + " px in the image");
  if (heldOut?.failedFits) reasons.push(heldOut.failedFits + " point(s) could not be held out because the others line up; add points off the lines and diagonals");
  if (!heldOut && pairs.length > need) reasons[0] = "no point could be held out because the others line up; add points off the lines and diagonals";
  if (coverage < 0.25) reasons.push("the calibration points cover only " + Math.round(coverage * 100) + "% of the image; the map is extrapolated outside them");
  if (model === "affine") reasons.push("affine keeps parallel lines parallel; a tilted photo of a flat grid needs homography");

  return {
    version: FRAME_VERSION, model, pairs: pairs.length,
    ...(dataUnits ? { dataUnits } : {}),
    imageToData: roundMatrix(f.imageToData), dataToImage: roundMatrix(f.dataToImage),
    quality: {
      fitResidual: { imagePx: summary(fitErr.imagePx), data: summary(fitErr.data) },
      heldOut, coverage,
    },
    confidence, reasons,
    hulls: { image: si.hull.map((p) => ({ x: r5(p.x), y: r5(p.y) })), data: sd.hull.map((p) => ({ x: r5(p.x), y: r5(p.y) })) },
    size: { width: size.width, height: size.height },
  };
}

// direction: "image-to-data" | "data-to-image". Never clamps: a point that
// cannot be mapped says why, and a point outside the calibration points is
// flagged as extrapolated.
export function mapFramePoints(cal, points, direction = "image-to-data") {
  if (direction !== "image-to-data" && direction !== "data-to-image") throw new Error("direction must be image-to-data or data-to-image");
  const toData = direction === "image-to-data";
  const m = toData ? cal.imageToData : cal.dataToImage, hull = toData ? cal.hulls.image : cal.hulls.data;
  const sign = Math.sign(apply(cal.imageToData, cal.hulls.image[0].x, cal.hulls.image[0].y).w) || 1;
  return points.map((p) => {
    if (!finite(p)) return { from: p, to: null, status: "invalid" };
    const q = apply(m, p.x, p.y);
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y) || Math.sign(q.w) !== sign || Math.abs(q.w) < 1e-9) {
      return { from: p, to: null, status: "beyond-horizon" };
    }
    const out = { from: p, to: { x: r5(q.x), y: r5(q.y) }, status: "ok", insideCalibrated: insideHull(hull, p) };
    if (!toData) out.insideImage = q.x >= 0 && q.x <= 1 && q.y >= 0 && q.y <= 1;
    return out;
  });
}

// The calibration as axes to lay on the picture: the data ranges (by default
// those the calibration points span) and the four image corners in the order
// an axes object's `quad` takes. Null when the map cannot place them.
export function axesPlacement(cal, xRange, yRange) {
  const xs = cal.hulls.data.map((p) => p.x), ys = cal.hulls.data.map((p) => p.y);
  const [x0, x1] = xRange ?? [Math.min(...xs), Math.max(...xs)], [y0, y1] = yRange ?? [Math.min(...ys), Math.max(...ys)];
  const mapped = mapFramePoints(cal, [{ x: x0, y: y1 }, { x: x1, y: y1 }, { x: x1, y: y0 }, { x: x0, y: y0 }], "data-to-image");
  if (!mapped.every((p) => p.status === "ok" && p.to.x >= -1 && p.to.x <= 2 && p.to.y >= -1 && p.to.y <= 2)) return null;
  return { xRange: [x0, x1], yRange: [y0, y1], quad: mapped.map((p) => [p.to.x, p.to.y]) };
}
