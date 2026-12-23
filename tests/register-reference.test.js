// register_images against an independent reference on a real photo pair (issue #68). See fixtures/pcb/README.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerImage } from "../src/image-store.js";
import { registerPair } from "../src/image/register.js";
import { apply } from "../src/image/transform.js";

const file = (name) => readFileSync(new URL("./fixtures/pcb/" + name, import.meta.url));

test("automatic registration of the PCB pair agrees with OpenCV SIFT", { timeout: 120000 }, async () => {
  const ref = JSON.parse(file("sift-reference.json")), [w, h] = ref.size;
  const a = await registerImage(file("a.jpg"), { source: "url" }), b = await registerImage(file("b.jpg"), { source: "url" });
  const out = await registerPair(a, b, {});
  assert.equal(out.status, "ok", JSON.stringify(out.reasons));
  assert.ok(out.quality.inliers >= ref.inliers / 3, out.quality.inliers + " inliers, SIFT has " + ref.inliers);
  const miss = ref.matches.map(([ax, ay, bx, by]) => {
    // The reference counts from pixel centres, normalized coordinates from pixel corners.
    const p = apply(out.normalizedAtoB, (ax + 0.5) / w, (ay + 0.5) / h);
    return Math.hypot(p.x * w - 0.5 - bx, p.y * h - 0.5 - by);
  }).sort((x, y) => x - y);
  assert.ok(miss[miss.length >> 1] < 1.5, "median " + miss[miss.length >> 1]);
  assert.ok(miss[Math.floor(miss.length * 0.95)] < 6, "p95 " + miss[Math.floor(miss.length * 0.95)]);
});
