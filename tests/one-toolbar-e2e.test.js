// One row of tools: the switch above it says whether a figure is drawn or a mark is made for the AI.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startStack, noBrowser, shotsDir } from "./helpers/widget-host.js";

test("every tool works for both purposes, and switching keeps the tool", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 } })).structuredContent;
    const ui = await s.open({ imageId, viewport: { width: 1200, height: 1000 } });
    const { page, frame: f } = ui;
    const drag = async (a, b) => {
      await f.locator("#surface").scrollIntoViewIfNeeded();
      const r = await f.locator("#hit").boundingBox();
      await page.mouse.move(r.x + r.width * a[0], r.y + r.height * a[1]); await page.mouse.down();
      await page.mouse.move(r.x + r.width * b[0], r.y + r.height * b[1], { steps: 8 }); await page.mouse.up();
    };
    const objects = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects ?? [];
    const until = async (n) => { let list; for (let i = 0; i < 60; i++) { list = await objects(); if (list.length === n) return list; await page.waitForTimeout(150); } assert.fail("not " + n + ": " + JSON.stringify(list)); };
    const tool = (kind) => f.locator('#edit-tools [data-kind="' + kind + '"]');
    const top = async () => (await f.locator("#surface").boundingBox()).y - (await f.locator("#tool-panel").boundingBox()).y;

    // Marks first (the default): a line, a circle, an ellipse and a polygon are marks like any other.
    for (const [i, kind] of ["line", "circle", "ellipse"].entries()) { await tool(kind).click(); await drag([0.1 + i * 0.2, 0.2], [0.18 + i * 0.2, 0.35]); }
    await tool("polygon").click();
    await f.locator("#surface").scrollIntoViewIfNeeded();
    const r = await f.locator("#hit").boundingBox();
    for (const [x, y] of [[0.75, 0.2], [0.9, 0.2], [0.82, 0.4]]) { await page.mouse.click(r.x + r.width * x, r.y + r.height * y); await page.waitForTimeout(60); }
    await page.keyboard.press("Enter");
    for (const label of ["YOU 1", "YOU 2", "YOU 3", "YOU 4"]) await f.locator("#fresh-annotations").getByText(label).waitFor();
    assert.equal((await objects()).length, 0);
    assert.ok(await f.locator("#draw-fill").isDisabled());
    const markTop = await top();

    // The same buttons draw figures, and the one in hand stays in hand.
    await f.locator('[data-purpose="figure"]').click();
    assert.equal(await tool("polygon").getAttribute("aria-pressed"), "true");
    assert.ok(await tool("quad").isHidden());
    assert.equal(await top(), markTop, "switching does not move the canvas");
    await tool("point").click(); await drag([0.1, 0.6], [0.1, 0.6]); await until(1);
    await tool("arrow").click(); await drag([0.2, 0.6], [0.4, 0.7]); await until(2);
    await tool("freehand").click(); await drag([0.5, 0.6], [0.7, 0.9]); const list = await until(3);
    assert.deepEqual(list.map((o) => o.props.kind), ["point", "arrow", "polyline"]);
    await f.locator('[data-mode="select"]').click();
    await drag([0.3, 0.65], [0.3, 0.65]);
    await f.locator("#shape-copy").waitFor();
    assert.equal(await top(), markTop, "selecting a figure does not move the canvas");
    if (shotsDir) await page.screenshot({ path: join(shotsDir, "one-toolbar.png") });
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
