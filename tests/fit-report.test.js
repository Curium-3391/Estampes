import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { registerImage } from "../src/image-store.js";
import { fitReport, fitText } from "../src/fit-report.js";
import { overlayGridRuled as overlayGrid } from "../src/grid-ruler.js";

// A generic synthetic picture: a mid-grey square (200..400 x 150..350) on a
// light background. Nothing in it is specific to any kind of object.
async function sample() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500"><rect width="600" height="500" fill="#e8e8e8"/><rect x="200" y="150" width="200" height="200" fill="#303030"/></svg>`;
  return registerImage(await sharp(Buffer.from(svg)).png().toBuffer(), { source: "test" });
}
const rect = (id, x0, y0, x1, y1) => ({ id, type: "rect", x: x0 / 600, y: y0 / 500, x2: x1 / 600, y2: y1 / 500 });

test("fit report: an exact box is aligned on every side", async () => {
  const entry = await sample();
  const [r] = await fitReport(entry, [rect("a", 200, 150, 400, 350)]);
  assert.equal(r.aligned, 4, JSON.stringify(r));
});

test("fit report names which side is too loose or too tight, in pixels", async () => {
  const entry = await sample();
  // left side 12 px outside the square (loose edge is 12 px INSIDE the box), right side 10 px inside it.
  const [r] = await fitReport(entry, [rect("b", 188, 150, 390, 350)]);
  assert.equal(r.sides.left.status, "too-loose");
  assert.ok(Math.abs(r.sides.left.offsetPx + 12) <= 2, JSON.stringify(r.sides.left));
  assert.equal(r.sides.right.status, "too-tight");
  assert.ok(Math.abs(r.sides.right.offsetPx - 10) <= 2, JSON.stringify(r.sides.right));
  assert.equal(r.sides.top.status, "aligned");
  assert.match(fitText([r]), /left side 12px too loose|left side 1\dpx too loose/);
  assert.match(fitText([r]), /REFERENCE, not verification/);
});

test("fit report is silent about non-box marks and flat areas", async () => {
  const entry = await sample();
  assert.deepEqual(await fitReport(entry, [{ id: "p", type: "point", x: .5, y: .5 }]), []);
  const [flat] = await fitReport(entry, [rect("c", 10, 10, 90, 90)]);
  assert.equal(flat.measured, 0);
  assert.equal(fitText([]), "");
});

test("overlay_grid ruler names grid lines in source pixels", async () => {
  const entry = await sample();
  const g = await overlayGrid(entry, { region: { x: 0.5, y: 0, x2: 1, y2: 0.5 }, rows: 4, cols: 4 });
  assert.deepEqual(g.pixelRegion, { left: 300, top: 0, width: 300, height: 250 });
  assert.deepEqual(g.xLines.map((l) => l.px), [300, 375, 450, 525, 600]);
  assert.deepEqual(g.yLines.map((l) => l.px), [0, 63, 125, 188, 250]);
  assert.equal(g.xLines[2].norm, 0.75);
  const plain = await overlayGrid(entry, { rows: 4, cols: 4, ruler: false });
  assert.equal(plain.xLines, undefined);
});
