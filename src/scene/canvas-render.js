// Public canvas pixels. No module execution, and no scratch objects.
import { canvasBackground } from "../visual/background.js";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { entrySharp } from "../image-store.js";
import { regionToPixels, pixelsToRegion } from "../image-ops.js";
import { canvasMarks, canvasLayers, isScratchLayer } from "../canvas-state.js";
import { buildRenderPlan } from "../visual/render-plan.js";
import { planSvg } from "../visual/render-svg.js";
import { placedObjects } from "./scene-ops.js";
import { primitivesSvg } from "./objects.js";
import { cardsOnlySvg } from "./card-render.js";

const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object"
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
const hiddenIds = (ids) => [...new Set(ids)].sort();

export function canvasRevision(entry, hiddenLayers = []) {
  return "cv:" + createHash("sha256").update(JSON.stringify(canonical({
    imageId: entry.imageId, setId: entry.setId, width: entry.width, height: entry.height,
    objects: [...(entry.objects?.values() ?? [])], marks: canvasMarks(entry),
    layers: canvasLayers(entry), baseAsObject: !!entry.baseAsObject, hiddenLayers: hiddenIds(hiddenLayers),
    // Only a solid background enters the hash, so every image canvas keeps its revision.
    ...(canvasBackground(entry).kind === "solid" ? { background: canvasBackground(entry) } : {}),
  }))).digest("hex").slice(0, 24);
}

export function canvasReadRequest(entry, hiddenLayers = []) {
  const hidden = hiddenIds(hiddenLayers);
  return { imageId: entry.imageId, ...(entry.setId ? { setId: entry.setId } : {}),
    hiddenLayers: hidden, expectedRevision: canvasRevision(entry, hidden) };
}

export async function renderCanvas(entry, { region, maxSide = 1600, format = "png", hiddenLayers = [], labels = "none", expectedRevision, scratch = false } = {}) {
  if (!Number.isInteger(maxSide) || maxSide < 64 || maxSide > 4096) throw new Error("maxSide must be 64..4096");
  if (!["png", "webp", "svg"].includes(format) || !["none", "all"].includes(labels)) throw new Error("Invalid format or labels");
  if (region && ![region.x, region.y, region.x2, region.y2].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error("Invalid region");
  const revision = canvasRevision(entry, hiddenLayers);
  if (expectedRevision !== undefined && revision !== expectedRevision) {
    const error = new Error("Canvas changed since submission; the requested revision is unavailable. Read the current state and clarify the changed context.");
    error.code = "STALE_CANVAS"; error.revision = revision; throw error;
  }
  // Snapshot all drawing inputs before the first await: concurrent edits cannot
  // mix a new annotation state into an older revision's pixels.
  const layers = canvasLayers(entry), hidden = new Set([...hiddenLayers, ...layers.filter(l => l.visible === false || (l.scratch && !scratch)).map(l => l.id)]);
  const objects = placedObjects(entry, (r) => (scratch || r.object.visibility === "public") && !hidden.has(r.object.layer));
  // A world-anchored mark whose place is outside the axes range is kept but not drawn.
  const marks = canvasMarks(entry).filter((m) => !hidden.has(m.layer) && m.anchorStatus !== "outside" && (scratch || !isScratchLayer(entry, m.layer)));
  const px = regionToPixels(region, entry.width, entry.height);
  const scale = maxSide / Math.max(px.width, px.height);
  const width = Math.max(1, Math.round(px.width * scale)), height = Math.max(1, Math.round(px.height * scale));
  const actualRegion = pixelsToRegion(px, entry.width, entry.height);
  // Match the widget's stacking: objects under marks; marks in layer order.
  const known = new Set(layers.map((l) => l.id));
  const plan = buildRenderPlan({ marks, layers });
  const objectsSvg = (id) => objects.filter((r) => id === null ? !known.has(r.object.layer) : r.object.layer === id)
    .map((r) => primitivesSvg(r.primitives, entry.width, entry.height)).join("");
  const labelOf = labels === "all" ? Object.fromEntries(marks.filter((m) => m.label).map((m) => [m.id, m.label])) : {};
  const solid = canvasBackground(entry);
  // Info cards are listed beside a canvas, not drawn on a picture. A canvas holding nothing else would export as a blank sheet.
  const cards = (solid.kind === "solid" || entry.source === "blank") && !marks.length ? cardsOnlySvg(objects, entry.width, entry.height) : "";
  const marksSvg = planSvg(plan, { width: entry.width, height: entry.height, toPx: entry.width / 1000, objectsSvg, labels: labelOf }) + cards;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${px.left} ${px.top} ${px.width} ${px.height}" preserveAspectRatio="none">${marksSvg}</svg>`;
  const included = { base: !entry.baseAsObject && canvasBackground(entry).kind === "image", objects: objects.map((r) => r.object.id), marks: marks.map((m) => m.id) };
  const warnings = scale > 1 ? ["Base image enlarged by interpolation; vector overlays rendered at output resolution."] : [];
  const sourceKind = solid.kind === "solid" ? "solid" : entry.source === "blank" ? "blank" : entry.page ? "pdf-page" : "image";
  // A promoted base (baseAsObject) is never drawn, solid or not, as in the widget.
  if (format === "svg") {
    // One self-contained file: the picture inside it, then the same vectors the PNG is made from.
    const under = entry.baseAsObject ? "" : solid.kind === "solid" ? `<rect width="${entry.width}" height="${entry.height}" fill="${solid.color}"/>`
      : `<image width="${entry.width}" height="${entry.height}" href="data:image/jpeg;base64,${(await entrySharp(entry).jpeg({ quality: 92 }).toBuffer()).toString("base64")}"/>`;
    return { data: Buffer.from(svg.slice(0, svg.indexOf(">") + 1) + under + svg.slice(svg.indexOf(">") + 1)), mimeType: "image/svg+xml", width, height };
  }
  const base = entry.baseAsObject ? sharp({create:{width:entry.width,height:entry.height,channels:4,background:{r:0,g:0,b:0,alpha:0}}})
    : solid.kind === "solid" ? sharp({ create: { width: entry.width, height: entry.height, channels: 3, background: solid.color } }) : entrySharp(entry);
  const pipeline = base.extract(px).resize(width, height).composite([{ input: Buffer.from(svg) }]);
  const data = await (format === "webp" ? pipeline.webp({ lossless: true }) : pipeline.png()).toBuffer();
  return { data, mimeType: "image/" + format, width, height,
    metadata: { kind: "estampes.canvas_render", imageId: entry.imageId, ...(entry.setId ? { setId: entry.setId } : {}),
      revision, sourceKind, contentMode: "visible-composite", region: actualRegion, included,
      excluded: { scratch: !scratch, hiddenLayers: hiddenIds(hiddenLayers) }, labels,
      output: { width, height, format }, mapping: { pixelToCanvasNormalized: [px.width / width / entry.width, 0, px.left / entry.width,
        0, px.height / height / entry.height, px.top / entry.height, 0, 0, 1] }, warnings } };
}
