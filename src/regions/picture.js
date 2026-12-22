// #116 A2c: a region set drawn on its image, so a person can see which region is which. A picture only: nothing is stored or added to
// the canvas.
import sharp from "sharp";
import { entrySharp } from "../image-store.js";
import { labelSvg, labelWidth, GLYPH_HEIGHT } from "../pixel-font.js";

const SIDES = [1400, 1100, 900, 720, 560];
const COLOURS = { unverified: "#ffd400", confirmed: "#28d17c", rejected: "#ff4d4d" };
// Above this many regions the numbers would hide the picture: outlines only.
export const LABEL_REGIONS = 400;

const centre = (points) => {
  let area = 0, x = 0, y = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], cross = a[0] * b[1] - b[0] * a[1];
    area += cross; x += (a[0] + b[0]) * cross; y += (a[1] + b[1]) * cross;
  }
  return area ? [x / (3 * area), y / (3 * area)] : points[0];
};

// maxChars: the longest base64 the caller can carry; the picture is made smaller until it fits.
export async function regionSetPicture(entry, record, { maxChars = 100_000 } = {}) {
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
    }
    if (record.regions.length <= LABEL_REGIONS) {
      const px = Math.max(1, Math.round(side / 900));
      for (const r of record.regions) {
        const [x, y] = centre(r.outline), text = r.id.slice(1);
        labels.push(labelSvg(text, x * width - (labelWidth(text) * px) / 2 - px, y * height - (GLYPH_HEIGHT * px) / 2 - px, px));
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="none" stroke-width="${stroke}" stroke-linejoin="round">${outlines.join("")}</g>${labels.join("")}</svg>`;
    const data = await sharp(base.data, { raw: { width, height, channels } }).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 72 }).toBuffer();
    out = { data: data.toString("base64"), mimeType: "image/jpeg", width, height, labelled: labels.length > 0 };
    if (out.data.length <= maxChars) break;
  }
  return out;
}
