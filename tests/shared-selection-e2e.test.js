// Marks and figures are picked, moved, resized and deleted the same way, alone or together.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startStack, noBrowser, shotsDir } from "./helpers/widget-host.js";

test("same handles, and marks and figures can be taken together", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 } })).structuredContent;
    const ui = await s.open({ imageId, viewport: { width: 1200, height: 1100 } });
    const { page, frame: f } = ui;
    const at = async (x, y) => { const r = await f.locator("#hit").boundingBox(); return [r.x + r.width * x, r.y + r.height * y]; };
    const drag = async (a, b, keys = []) => {
      await f.locator("#surface").scrollIntoViewIfNeeded();
      for (const k of keys) await page.keyboard.down(k);
      await page.mouse.move(...await at(...a)); await page.mouse.down();
      await page.mouse.move(...await at(...b), { steps: 8 }); await page.mouse.up();
      for (const k of keys) await page.keyboard.up(k);
    };
    const figure = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects ?? [];
    const until = async (check, what) => { let list; for (let i = 0; i < 80; i++) { list = await figure(); if (check(list)) return list; await page.waitForTimeout(150); } assert.fail(what + ": " + JSON.stringify(list)); };
    const near = (a, b) => Math.abs(a - b) < 0.02;
    const tool = (kind) => f.locator('#edit-tools [data-kind="' + kind + '"]');
    const select = f.locator('[data-mode="select"]'), handles = f.locator("#shape-selection [data-handle]"), markHandles = f.locator("#selection-outline [data-handle]");

    await tool("rect").click(); await drag([0.1, 0.2], [0.3, 0.4]);
    await f.locator('[data-purpose="figure"]').click(); await drag([0.5, 0.2], [0.7, 0.4]);
    await until((l) => l.length === 1, "drawn");

    // A box has eight handles and a round one, mark or figure.
    await select.click(); await drag([0.1, 0.3], [0.1, 0.3]);
    assert.equal(await markHandles.count(), 9);
    await drag([0.6, 0.2], [0.6, 0.2]);
    assert.equal(await handles.count(), 9);
    // Its right side widens it and leaves the left side where it is.
    await drag([0.7, 0.3], [0.8, 0.3]);
    let [box] = await until((l) => near(l[0].props.x2, 0.8), "widened");
    assert.ok(near(box.props.x, 0.5) && near(box.props.y, 0.2), JSON.stringify(box.props));

    // Shift takes the mark as well: one drag moves both, one undo puts both back.
    await drag([0.1, 0.3], [0.1, 0.3], ["Shift"]);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, "both-selected.png") });
    await f.locator("#shape-delete").waitFor();
    assert.ok(await f.locator("#shape-front").isHidden(), "layer order is for figures only");
    if (shotsDir) await page.screenshot({ path: join(shotsDir, "both-selected.png") });
    const markBox = async () => { for (let i = 0; i < 30; i++) { const b = await f.locator("#fresh-annotations rect, #fresh-annotations path").first().boundingBox(); if (b) return b; await page.waitForTimeout(100); } assert.fail("no mark drawn: " + await f.locator("#fresh-annotations").innerHTML()); };
    const was = await markBox();
    await drag([0.5, 0.3], [0.5, 0.6]);
    await until((l) => near(l[0].props.y, 0.5), "both moved: figure");
    assert.ok((await markBox()).y > was.y + 50, "both moved: mark");
    await f.locator("#undo").click();
    await until((l) => near(l[0].props.y, 0.2), "undone: figure");
    for (let i = 0; i < 20 && Math.abs((await markBox()).y - was.y) > 3; i++) await page.waitForTimeout(100);
    assert.ok(Math.abs((await markBox()).y - was.y) <= 3, "undone: mark");

    // And delete takes both; undo brings both back.
    await drag([0.1, 0.3], [0.1, 0.3]); await drag([0.5, 0.3], [0.5, 0.3], ["Shift"]);
    await f.locator("#shape-delete").click();
    await until((l) => l.length === 0, "deleted");
    assert.equal(await f.locator("#fresh-annotations").getByText("YOU 1").count(), 0);
    await f.locator("#undo").click();
    await until((l) => l.length === 1, "restored");
    await f.locator("#fresh-annotations").getByText("YOU 1").waitFor();

    // A line: a handle at each end, and dragging one leaves the other.
    await tool("line").click(); await drag([0.2, 0.6], [0.4, 0.8]);
    await until((l) => l.length === 2, "line");
    await select.click(); await drag([0.3, 0.7], [0.3, 0.7]);
    assert.equal(await handles.count(), 2);
    await drag([0.4, 0.8], [0.6, 0.7]);
    const [, line] = await until((l) => near(l[1].props.points[1][0], 0.6) && near(l[1].props.points[1][1], 0.7), "end dragged");
    assert.ok(near(line.props.points[0][0], 0.2) && near(line.props.points[0][1], 0.6), JSON.stringify(line.props));
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
