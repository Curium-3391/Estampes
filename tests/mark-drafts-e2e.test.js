// Unsent marks are kept as they are drawn: a new card shows them, and the AI sees them only once sent.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

test("an unsent mark survives closing the card, stays unseen until sent, and is then sent once", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 } })).structuredContent;
    const open = () => s.open({ imageId, viewport: { width: 1200, height: 1100 } });
    const first = await open();
    const f = first.frame, page = first.page;
    await f.locator('#edit-tools [data-kind="rect"]').click();
    await f.locator("#surface").scrollIntoViewIfNeeded();
    const r = await f.locator("#hit").boundingBox();
    await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.2); await page.mouse.down();
    await page.mouse.move(r.x + r.width * 0.4, r.y + r.height * 0.5, { steps: 6 }); await page.mouse.up();
    await f.locator("#fresh-annotations").getByText("YOU 1").waitFor();
    const kept = async () => (await s.call("load_visual_canvas", { imageId, part: "drafts" })).structuredContent.drafts;
    const until = async (check) => { let list; for (let i = 0; i < 60; i++) { list = await kept(); if (check(list)) return list; await page.waitForTimeout(150); } assert.fail(JSON.stringify(list)); };
    await until((l) => l.length === 1);
    const seen = async () => (await s.call("load_visual_canvas", { imageId, part: "marks" })).structuredContent.annotations;
    assert.equal((await seen()).length, 0, "not on the canvas yet, so the AI does not read it");
    await first.page.close();

    const second = await open();
    await second.frame.locator("#fresh-annotations").getByText("YOU 1").waitFor();
    await second.frame.locator("#send").click();
    await second.frame.locator("#unified-layers").getByText("YOU 1").waitFor();
    await until((l) => l.length === 0);
    assert.equal((await seen()).length, 1);
    assert.deepEqual(second.errors, []);
  } finally { await s.close(); }
});
