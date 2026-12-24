// Undo, redo and "clear my drawings" reach the figures the user draws, in the order things were done.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

test("undo takes back the last thing done, figure or mark; clear removes the user's figures only", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 }, shapes: [{ kind: "circle", x: 0.9, y: 0.5, r: 0.05 }] })).structuredContent;
    const ui = await s.open({ imageId });
    const { page, frame: f } = ui;
    const drag = async (a, b) => {
      await f.locator("#surface").scrollIntoViewIfNeeded();
      const r = await f.locator("#hit").boundingBox();
      await page.mouse.move(r.x + r.width * a[0], r.y + r.height * a[1]); await page.mouse.down();
      await page.mouse.move(r.x + r.width * b[0], r.y + r.height * b[1], { steps: 6 }); await page.mouse.up();
    };
    const figures = f.locator("#unified-layers g[data-object]"), marks = f.locator("#fresh-annotations rect");
    const count = async (what, n) => { for (let i = 0; i < 60 && (await what.count()) !== n; i++) await page.waitForTimeout(100); assert.equal(await what.count(), n); };
    await count(figures, 1);

    await f.locator('[data-mode="rect"]').click(); await drag([0.1, 0.2], [0.25, 0.5]);
    const marked = await marks.count();
    assert.ok(marked > 0);
    await f.locator('[data-purpose="figure"]').click();
    await f.locator('[data-mode="d-rect"]').click(); await drag([0.4, 0.2], [0.55, 0.5]);
    await f.locator("#undo").click(); // pressed at once: the figure, not the mark
    await count(figures, 1);
    assert.equal(await marks.count(), marked);
    await f.locator("#redo:enabled").click();
    await count(figures, 2);
    await f.locator("#undo:enabled").click(); await count(figures, 1);
    await f.locator("#undo:enabled").click(); await count(marks, 0); // now the mark
    await f.locator("#redo:enabled").click(); await count(marks, marked);
    await f.locator("#redo:enabled").click(); await count(figures, 2);

    // A move is one step, and so is deleting.
    await f.locator('[data-mode="select"]').click();
    // The canvas is redrawn when an answer comes in: ask again if that was just then.
    const x = async () => {
      for (let i = 0; i < 60; i++) { const box = await figures.nth(1).boundingBox(); if (box) return Math.round(box.x); await page.waitForTimeout(100); }
      assert.fail("the second figure is gone");
    };
    const before = await x();
    await drag([0.4, 0.35], [0.6, 0.35]);
    await f.locator("#shape-copy:enabled").waitFor();
    assert.ok((await x()) - before > 20);
    await f.locator("#undo:enabled").click();
    for (let i = 0; i < 60 && Math.abs((await x()) - before) > 2; i++) await page.waitForTimeout(100);
    assert.ok(Math.abs((await x()) - before) <= 2);

    await f.locator("#clear").click();
    await count(figures, 1); // the assistant's circle stays
    await count(marks, 0);
    await f.locator("#undo:enabled").click(); await count(figures, 2);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
