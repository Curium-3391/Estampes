// The user's own figures show the moment they are let go, not when the save answers.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

test("a drawn figure, and a moved one, stay on screen while the server stores them", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 } })).structuredContent;
    const ui = await s.open({ imageId });
    const { page, frame: f, net } = ui;
    const drag = async (a, b) => {
      await f.locator("#surface").scrollIntoViewIfNeeded();
      const r = await f.locator("#hit").boundingBox();
      await page.mouse.move(r.x + r.width * a[0], r.y + r.height * a[1]); await page.mouse.down();
      await page.mouse.move(r.x + r.width * b[0], r.y + r.height * b[1], { steps: 6 }); await page.mouse.up();
    };
    const stored = f.locator("#unified-layers g[data-object] :is(path,circle)");
    const waiting = f.locator("#pending-shapes > g");

    await f.locator('[data-purpose="figure"]').click();

    await f.locator('[data-mode="d-rect"]').click();
    const first = net.holdReply("edit_scene_object");
    await drag([0.2, 0.2], [0.4, 0.6]);
    await first.reached;
    await drag([0.6, 0.2], [0.8, 0.6]); // a second one, before the first is answered
    await waiting.nth(1).waitFor();
    assert.equal(await waiting.count(), 2);
    assert.equal(await stored.count(), 0);
    first.release();
    await stored.nth(1).waitFor();
    await assert.doesNotReject(waiting.first().waitFor({ state: "detached" }));
    assert.equal(await waiting.count(), 0);

    await f.locator('[data-mode="select"]').click();
    const move = net.holdReply("edit_scene_object");
    const left = async () => (await stored.first().boundingBox()).x;
    await f.locator("#surface").scrollIntoViewIfNeeded();
    const before = await left();
    await drag([0.2, 0.4], [0.3, 0.4]);
    await move.reached;
    const during = await left();
    assert.ok(during - before > 20, "the moved figure jumped back while saving: " + (during - before));
    move.release();
    await f.locator("#shape-copy:enabled").waitFor();
    assert.ok(Math.abs((await left()) - during) < 3);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
