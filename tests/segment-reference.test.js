// Golden comparison with SciPy and scikit-image (issue #117). The answers are recorded in the fixture by
// scripts/make-segment-reference.py, so running this needs neither.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { squaredDistanceTransform, fillHoles, labelMask, regionStats, seededWatershed } from "../src/image/segment.js";

const ref = JSON.parse(readFileSync(new URL("./fixtures/segment-reference.json", import.meta.url), "utf8"));
const { width: W, height: H } = ref;
const unrle = (runs) => { const m = new Uint8Array(W * H); let at = 0; runs.forEach((n, i) => { m.fill(i % 2, at, at + n); at += n; }); assert.equal(at, W * H); return m; };

test("distance transform, hole filling and labelling equal SciPy exactly", () => {
  for (const c of ref.cases) {
    const mask = unrle(c.mask);
    assert.deepEqual([...squaredDistanceTransform(mask, W, H)], c.distance2, c.name);
    assert.deepEqual([...fillHoles(mask, W, H).mask].map((v) => (v ? 1 : 0)), [...unrle(c.filled)], c.name);
    const { labels, count } = labelMask(mask, W, H);
    assert.equal(count, c.count, c.name);
    assert.deepEqual([...labels], c.labels, c.name);
  }
});

test("region statistics agree with scikit-image within the documented tolerances", () => {
  for (const c of ref.cases) {
    const { labels, count } = labelMask(unrle(c.mask), W, H);
    regionStats(labels, W, H, count).forEach((r, i) => {
      const s = c.regions[i], where = c.name + " region " + (i + 1) + " (" + s.area + " px)";
      assert.equal(r.area, s.area, where);
      assert.ok(Math.hypot(r.centroid.x - s.centroid[0], r.centroid.y - s.centroid[1]) < 1e-9, where + " centroid");
      // scikit-image treats a pixel as a point, we as a unit square, so our axes are a little longer.
      if (s.area >= 50) for (const axis of ["major", "minor"]) assert.ok(Math.abs(r[axis] - s[axis]) < 0.02 * s[axis] + 0.2, where + " " + axis + " " + r[axis] + " " + s[axis]);
      // Both are Crofton estimates over four directions, with different weights at the frame and at corners.
      if (s.area >= 50) assert.ok(Math.abs(r.perimeter - s.perimeter) < 0.06 * s.perimeter, where + " perimeter " + r.perimeter + " " + s.perimeter);
    });
  }
});

test("seeded watershed puts almost every pixel where scikit-image does", () => {
  const { level, seeds, labels: expected } = ref.watershed, markers = new Int32Array(W * H);
  seeds.forEach(([x, y], i) => { markers[y * W + x] = i + 1; });
  const got = seededWatershed(Uint8Array.from(level), markers, W, H);
  const same = got.reduce((n, v, i) => n + (v === expected[i] ? 1 : 0), 0);
  // The two break ties between floods in a different order, which moves pixels on the boundaries only.
  assert.ok(same / (W * H) > 0.97, "agreement " + same / (W * H));
});
