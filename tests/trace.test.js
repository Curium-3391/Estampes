import test from "node:test";
import assert from "node:assert/strict";
import { traceSamples, fitTrace, doublesBack } from "../src/visual/trace.js";
import { fitFrame } from "../src/visual/frames.js";
import { compileExpression } from "../src/scene/expression.js";
import { apply } from "../src/image/transform.js";

const H = [0.09, 0.012, 0.2, -0.008, -0.075, 0.75, 0.005, 0.004, 1];
const img = (x, y) => { const q = apply(H, x, y); return { x: q.x, y: q.y }; };
const cal = fitFrame({ pairs: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ data: { x, y }, image: img(x, y) })), size: { width: 1600, height: 1200 } });
const trace = (f, n = 40) => Array.from({ length: n }, (_, i) => { const x = 0.3 + (7.4 * i) / (n - 1); return img(x, f(x)); });
const check = (fit, f) => {
  const fn = compileExpression(fit.expression);
  for (const x of [1, 3.3, 6]) assert.ok(Math.abs(fn(x) - f(x)) < 0.05, fit.expression + " at " + x + ": " + fn(x) + " vs " + f(x));
};

test("a traced line, curve and wave come back as expressions Graph can plot", () => {
  for (const [model, f, options] of [["linear", (x) => 0.5 * x + 1], ["polynomial", (x) => 1 + 1.2 * x - 0.15 * x * x, { degree: 2 }], ["sine", (x) => 3 + 2 * Math.sin(1.7 * x + 0.4)]]) {
    const { samples, calibrated } = traceSamples(trace(f), cal);
    assert.equal(calibrated, true);
    const fit = fitTrace(samples, model, options);
    assert.ok(fit.residual.rms < 0.01, model + " rms " + fit.residual.rms);
    check(fit, f);
  }
});

test("without a calibration the numbers are image-relative with y up", () => {
  const out = traceSamples([{ x: 0.2, y: 0.9 }, { x: 0.4, y: 0.1 }], null);
  assert.equal(out.calibrated, false);
  assert.deepEqual(out.samples, [{ x: 0.2, y: 0.1 }, { x: 0.4, y: 0.9 }]);
});

test("too few points and a stroke that turns back are reported", () => {
  assert.throws(() => fitTrace([{ x: 0, y: 0 }, { x: 1, y: 1 }], "linear"), /at least 4/);
  assert.equal(doublesBack([{ x: 0, y: 0 }, { x: 5, y: 1 }, { x: 2, y: 2 }]), true);
  assert.equal(doublesBack([{ x: 0, y: 0 }, { x: 2, y: 1 }, { x: 5, y: 2 }]), false);
  assert.equal(doublesBack([{ x: 5, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 2 }]), false);
});
