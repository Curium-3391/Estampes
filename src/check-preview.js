// The verification image as it travels to the widget: as it is when its base64
// fits in maxChars, else a smaller preview (preview: true) and the widget
// fetches the full one in slices (load_visual_pixels {check}). It is only
// looked at, never used as a coordinate frame.
import sharp from "sharp";

const SIDES = [1400, 1100, 900, 720, 560, 440, 340, 260];

export async function checkImage(check, maxChars) {
  const b64 = check.data.toString("base64");
  if (b64.length <= maxChars) return { mimeType: check.mimeType, data: b64 };
  let data = "";
  for (const side of SIDES) {
    data = (await sharp(check.data).resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: side > 600 ? 75 : 64 }).toBuffer()).toString("base64");
    if (data.length <= maxChars) break;
  }
  return { mimeType: "image/jpeg", data, preview: true };
}
