// Source-pixel ruler for overlay_grid. Every grid line is named by its position
// in SOURCE image pixels (x along the bottom edge, y along the right edge,
// clear of the cell labels in the top-left corners), so a coordinate can be
// read off the picture instead of estimated. `xLines` / `yLines` pair each
// line with its normalized value. Drawn over the grid image, never the source.
import sharp from "sharp";
import { overlayGrid, regionToPixels } from "./image-ops.js";
import { labelSvg, labelWidth, GLYPH_HEIGHT } from "./pixel-font.js";

export async function overlayGridRuled(entry, { region, rows = 8, cols = 8, ruler = true }) {
  const out = await overlayGrid(entry, { region, rows, cols });
  const px = regionToPixels(out.region, entry.width, entry.height);
  if (!ruler) return { ...out, pixelRegion: px };
  const r = out.region, { width, height } = out;
  const xLines = [], yLines = [];
  for (let c = 0; c <= cols; c++) xLines.push({ px: Math.round(px.left + (c / cols) * px.width), norm: Number((r.x + (c / cols) * (r.x2 - r.x)).toFixed(5)) });
  for (let k = 0; k <= rows; k++) yLines.push({ px: Math.round(px.top + (k / rows) * px.height), norm: Number((r.y + (k / rows) * (r.y2 - r.y)).toFixed(5)) });
  const cellW = width / cols, cellH = height / rows;
  const widest = String(Math.max(entry.width, entry.height)).length;
  const px2 = Math.max(1, Math.floor(Math.min(cellW / (labelWidth("9".repeat(widest)) + 4), cellH / (GLYPH_HEIGHT + 4)) * 0.6));
  const gh = (GLYPH_HEIGHT + 2) * px2, fill = "#7a1f00";
  const labels = [];
  for (let c = 0; c < cols; c++) labels.push(labelSvg(String(xLines[c].px), c * cellW + 2, height - gh - 2, px2, { fill }));
  for (let k = 1; k < rows; k++) {
    const text = String(yLines[k].px);
    labels.push(labelSvg(text, width - (labelWidth(text) + 2) * px2 - 2, k * cellH + 2, px2, { fill }));
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" shape-rendering="crispEdges">${labels.join("")}</svg>`;
  const base = sharp(out.data).composite([{ input: Buffer.from(svg) }]);
  const data = out.mimeType === "image/png" ? await base.png().toBuffer() : await base.jpeg({ quality: 90 }).toBuffer();
  return { ...out, data, pixelRegion: px, xLines, yLines };
}
