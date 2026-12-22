// Two more pixel operators (#117): optical density and the distance transform. Like the others they change pixels for a person or
// model to read; neither identifies anything.
import { toGray } from "../image-ops.js";
import { squaredDistanceTransform } from "./segment.js";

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

export async function applyMeasureOp(img, step) {
  if (step.op === "optical_density") return opticalDensity(img);
  if (step.op === "distance_transform") return distanceTransform(img, step);
  return null;
}
