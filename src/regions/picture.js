// #116 A2c: a region set drawn on its image, so a person can see which region is which. A picture only: nothing is stored or added to
// the canvas.
import sharp from "sharp";
import { entrySharp } from "../image-store.js";
import { labelSvg, labelWidth, GLYPH_HEIGHT } from "../pixel-font.js";

const SIDES = [1400, 1100, 900, 720, 560];
const COLOURS = { unverified: "#ffd400", confirmed: "#28d17c", rejected: "#ff4d4d" };
// Above this many regions the numbers would hide the picture: outlines only.
export const LABEL_REGIONS = 400;

// Points inside a region (outline minus holes): the middles of the inside stretches of a few horizontal lines, best cleared first.
function insidePoints(region, aspect) {
  const rings = [region.outline, ...(region.holes ?? [])];
  const edges = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]));
  const ys = region.outline.map((p) => p[1]), top = Math.min(...ys), height = Math.max(...ys) - top;
  const clearance = (x, y) => Math.min(...edges.map(([[ax, ay], [bx, by]]) => {
    const dx = bx - ax, dy = (by - ay) * aspect, px = x - ax, py = (y - ay) * aspect;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - t * dx, py - t * dy);
  }));
  const found = [];
  for (let k = 0; k < 15; k++) {
    const y = top + (height * (k + 0.5)) / 15;
    const xs = edges.filter(([a, b]) => a[1] > y !== b[1] > y).map(([a, b]) => a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])).sort((a, b) => a - b);
    // two or three points of each stretch, so a second label has somewhere else to go
    for (let i = 0; i + 1 < xs.length; i += 2) {
      for (const t of [0.5, 0.25, 0.75]) { const x = xs[i] + (xs[i + 1] - xs[i]) * t; found.push({ x, y, room: clearance(x, y) }); }
    }
  }
  return found.sort((a, b) => b.room - a.room);
}

// Where each region's number goes: inside that region, and off the other numbers where the region has room for that.
// half: [w, h] of a number's box, both as fractions of the image.
export function labelPoints(regions, aspect, half) {
  const placed = [];
  return regions.map((r) => {
    const [w, h] = half(r);
    const points = insidePoints(r, aspect);
    const free = points.find(({ x, y }) => placed.every((o) => Math.abs(o.x - x) >= o.w + w || Math.abs(o.y - y) >= o.h + h));
    const at = free ?? points[0] ?? { x: r.outline[0][0], y: r.outline[0][1] };
    placed.push({ x: at.x, y: at.y, w, h });
    return [at.x, at.y];
  });
}

// The region a person pointed at: the smallest one that contains the point (holes excluded), so an inner region wins over the one around it.
export function regionAt(regions, [x, y]) {
  const odd = (ring) => ring.reduce((inside, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) ? !inside : inside;
  }, false);
  const size = (ring) => Math.abs(ring.reduce((s, a, i) => { const b = ring[(i + 1) % ring.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0));
  return regions.filter((r) => odd(r.outline) && !(r.holes ?? []).some(odd)).sort((a, b) => size(a.outline) - size(b.outline))[0] ?? null;
}

// maxChars: the longest base64 the caller can carry; the picture is made smaller until it fits.
export async function regionSetPicture(entry, record, { maxChars = 100_000, selected } = {}) {
  let out;
  for (const side of SIDES) {
    const base = await entrySharp(entry).resize({ width: side, height: side, fit: "inside", withoutEnlargement: false }).toBuffer({ resolveWithObject: true });
    const { width, height, channels } = base.info;
    const path = (points) => "M" + points.map(([x, y]) => (x * width).toFixed(1) + " " + (y * height).toFixed(1)).join("L") + "Z";
    const stroke = Math.max(1, Math.round(side / 700));
    const outlines = [], labels = [];
    for (const r of record.regions) {
      const d = [r.outline, ...(r.holes ?? [])].map(path).join("");
      outlines.push(`<path d="${d}" stroke="${COLOURS[r.verification] ?? COLOURS.unverified}"/>`);
      if (r.id === selected) outlines.push(`<path d="${d}" stroke="#ffffff" stroke-width="${stroke * 4}"/><path d="${d}" stroke="#1558d6" stroke-width="${stroke * 2}"/>`);
    }
    if (record.regions.length <= LABEL_REGIONS) {
      const px = Math.max(1, Math.round(side / 900));
      const size = (r) => [labelWidth(r.id.slice(1)) * px + px * 2, GLYPH_HEIGHT * px + px * 2];
      const at = labelPoints(record.regions, height / width, (r) => { const [w, h] = size(r); return [w / 2 / width, h / 2 / height]; });
      record.regions.forEach((r, i) => {
        const [w, h] = size(r), [x, y] = at[i];
        labels.push(labelSvg(r.id.slice(1), x * width - w / 2, y * height - h / 2, px));
      });
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="none" stroke-width="${stroke}" stroke-linejoin="round">${outlines.join("")}</g>${labels.join("")}</svg>`;
    const data = await sharp(base.data, { raw: { width, height, channels } }).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 72 }).toBuffer();
    out = { data: data.toString("base64"), mimeType: "image/jpeg", width, height, labelled: labels.length > 0 };
    if (out.data.length <= maxChars) break;
  }
  return out;
}
