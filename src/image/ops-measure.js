// More pixel operators (#117): optical density, the distance transform, filling holes and combining two masks. Like the others they
// change pixels for a person or model to read; none identifies anything.
import { toGray } from "../image-ops.js";
import { squaredDistanceTransform, fillHoles } from "./segment.js";

// Optical density of each colour, -log10((v + 1) / 256): absorption adds up where intensity multiplies. 0 is white, 255 is black.
export function opticalDensity(img) {
  const lut = Uint8Array.from({ length: 256 }, (_, v) => Math.round((255 * -Math.log10((v + 1) / 256)) / Math.log10(256)));
  const { data, channels } = img, out = Buffer.alloc(data.length), colour = channels >= 3 ? 3 : 1;
  for (let i = 0; i < data.length; i += channels) for (let k = 0; k < channels; k++) out[i + k] = k < colour ? lut[data[i + k]] : data[i + k];
  return { ...img, data: out };
}

// Each foreground pixel of a black and white image as its Euclidean distance to the nearest background pixel, in analysis pixels
// (255 means 255 or more). Pixels at 128 or above count as light. The frame of the crop is not treated as an edge.
export async function distanceTransform(img, { foreground = "light" } = {}) {
  const gray = await toGray(img), { data, width, height } = gray;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = (data[i] >= 128) === (foreground === "light") ? 1 : 0;
  const squared = squaredDistanceTransform(mask, width, height), out = Buffer.alloc(mask.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.round(Math.sqrt(squared[i])));
  return { ...gray, data: out };
}

// A black and white image as a mask: pixels at 128 or above are light, and `foreground` says which of the two is the object.
async function toMask(img, foreground) {
  const gray = await toGray(img), mask = new Uint8Array(gray.width * gray.height);
  for (let i = 0; i < mask.length; i++) mask[i] = (gray.data[i] >= 128) === (foreground === "light") ? 1 : 0;
  return { gray, mask };
}
const fromMask = (gray, mask, foreground) => ({ ...gray, data: Buffer.from(Uint8Array.from(mask, (v) => (Boolean(v) === (foreground === "light") ? 255 : 0))) });

export async function fillMaskHoles(img, { foreground = "light" } = {}) {
  const { gray, mask } = await toMask(img, foreground);
  return fromMask(gray, fillHoles(mask, gray.width, gray.height).mask, foreground);
}

const COMBINE = { and: (a, b) => a & b, or: (a, b) => a | b, xor: (a, b) => a ^ b, subtract: (a, b) => a & (b ^ 1) };

export async function combineMasks(first, second, { operation, foreground = "light" }) {
  if (first.width !== second.width || first.height !== second.height) throw new Error("mask_combine: the two masks differ in size");
  const a = await toMask(first, foreground), b = await toMask(second, foreground), fn = COMBINE[operation];
  if (!fn) throw new Error("mask_combine: unknown operation " + operation);
  return fromMask(a.gray, a.mask.map((v, i) => fn(v, b.mask[i])), foreground);
}

// `branch(ops)` runs other pixel operators on the same crop the whole chain started from (mask_combine's second mask).
export async function applyMeasureOp(img, step, { branch } = {}) {
  if (step.op === "optical_density") return opticalDensity(img);
  if (step.op === "distance_transform") return distanceTransform(img, step);
  if (step.op === "fill_holes") return fillMaskHoles(img, step);
  if (step.op === "mask_combine") return combineMasks(img, await branch(step.with), step);
  return null;
}
