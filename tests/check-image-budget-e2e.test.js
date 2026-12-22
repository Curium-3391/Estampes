// A verification image too large for one tool result (the host cap) still
// shows in the "check" tab: a preview first, then the whole image in slices.
// Fake host in headless Chromium; real ChatGPT/Claude hosts are unverified.
import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const CAP = 145_000;

// Noise compresses badly, so this is a worst case for a photo.
async function noisyJpeg(w, h) {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0, x = 7; i < raw.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; raw[i] = (x >> 16) & 255; }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

async function fixture(s) {
  const data = (await noisyJpeg(2000, 1500)).toString("base64");
  let uploadId, done;
  for (let offset = 0; offset < data.length; offset += 240_000) {
    done = await s.call("upload_visual_image", { ...(uploadId ? { uploadId } : {}), total: data.length, offset, data: data.slice(offset, offset + 240_000) });
    uploadId = done.structuredContent.uploadId ?? uploadId;
  }
  const imageId = done.structuredContent.imageId;
  const shown = await s.call("present_visual", { imageId, annotations: [{ id: "a", type: "rect", x: 0.05, y: 0.05, x2: 0.95, y2: 0.95 }] });
  assert.ok(!shown.isError, shown.content?.[0]?.text);
  return { imageId, shown };
}

test("a large verification image is delivered as a preview plus slices, under the host cap", { timeout: 60000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = await fixture(s);
    const got = await s.call("load_visual_canvas", { imageId, part: "check" });
    assert.ok(!got.isError, got.content?.[0]?.text);
    assert.ok(JSON.stringify(got).length < CAP);
    assert.equal(got.structuredContent.check.image.preview, true);
    let offset = 0, r; const parts = [];
    do {
      const res = await s.call("load_visual_pixels", { imageId, check: true, offset });
      assert.ok(!res.isError, res.content?.[0]?.text);
      assert.ok(JSON.stringify(res).length < CAP);
      r = res.structuredContent; parts.push(r.data); offset += r.data.length;
    } while (!r.done);
    const full = await sharp(Buffer.from(parts.join(""), "base64")).metadata();
    const small = await sharp(Buffer.from(got.structuredContent.check.image.data, "base64")).metadata();
    assert.ok(full.width > small.width, full.width + " > " + small.width);
  } finally { await s.close(); }
});

test("the check tab shows the large verification image at full size", { skip: noBrowser, timeout: 90000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId, shown } = await fixture(s);
    const ui = await s.open({ imageId, result: () => shown });
    await ui.frame.locator('[data-view="check"]').click();
    const img = ui.frame.locator("#check-img");
    const preview = (await sharp(Buffer.from((await s.call("load_visual_canvas", { imageId, part: "check" })).structuredContent.check.image.data, "base64")).metadata()).width;
    for (let i = 0; i < 100; i++) { if (await img.evaluate((e, w) => e.naturalWidth > w, preview)) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(await img.evaluate((e, w) => e.naturalWidth > w, preview), "full image replaces the preview");
    assert.doesNotMatch(await ui.frame.locator("#check-caption").innerText(), /145000|host result limit/);
  } finally { await s.close(); }
});
