// Browser test: a person looks at a saved region set in the widget, picks a region on the picture and confirms or rejects it.
// (Fake host, not live ChatGPT or Claude. The test locale is zh-TW.)
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const square = (x, y, s) => ({ outline: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] });

test("region sets in a browser: select on the picture, confirm, reject", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    await s.enable(["org.estampes.graph"]);
    const made = await s.call("execute_module", { module: "org.estampes.graph", capability: "plot_function", params: { expression: "x" }, newCanvas: { kind: "image" } });
    const imageId = (JSON.stringify(made.structuredContent).match(/img:[0-9a-f]{16}/) ?? [])[0];
    const saved = await s.call("create_region_set", { imageId, regions: [square(0.1, 0.1, 0.3), square(0.55, 0.55, 0.3)] });
    const { regionSetId } = saved.structuredContent;
    assert.ok(regionSetId, JSON.stringify(saved.content));

    const ui = await s.open({ imageId });
    const panel = ui.frame.locator("#regions");
    // Before the section is opened its header already says how many wait, and the assistant is told the same.
    await panel.getByText("區域集 · 1 組 · 2 個未判定").waitFor({ timeout: 20000 });
    assert.match(JSON.stringify((await s.call("present_visual", { imageId })).content), /This image has 1 saved region set\(s\), 2 region\(s\) unverified/);
    await panel.locator("summary").click({ timeout: 20000 });
    const picture = panel.locator("img");
    await picture.waitFor({ timeout: 20000 });
    const button = (name) => panel.locator("button", { hasText: name });
    const items = async () => (await s.call("get_region_set", { regionSetId })).structuredContent.items.map((r) => r.verification);
    const until = async (want) => {
      for (let i = 0; i < 60; i++) { if ((await items()).join() === want) return; await new Promise((r) => setTimeout(r, 150)); }
      assert.fail("verdicts stayed " + (await items()).join());
    };

    const box = await picture.boundingBox();
    await picture.click({ position: { x: box.width * 0.7, y: box.height * 0.7 } });
    await panel.getByText(/區域 2：/).waitFor({ timeout: 20000 });
    await button("確認").click();
    await until("unverified,confirmed");
    await panel.getByText("區域 2：已確認").waitFor({ timeout: 20000 });
    await button("下一個未判定").click();
    await panel.getByText("區域 1：未判定").waitFor({ timeout: 20000 });
    await button("退回").click();
    await until("rejected,confirmed");
    await button("取消判定").click();
    await until("unverified,confirmed");
    // Drag one corner of region 1 and save it: the set holds the new outline.
    const corner = async () => (await s.call("get_region_set", { regionSetId })).structuredContent.items[0].outline[0];
    await button("修改外框").click();
    const dot = panel.getByRole("button", { name: "頂點 1", exact: true });
    const from = await dot.boundingBox();
    await ui.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await ui.page.mouse.down();
    await ui.page.mouse.move(from.x + from.width / 2 - box.width * 0.05, from.y + from.height / 2, { steps: 4 });
    await ui.page.mouse.up();
    await ui.shot("regions-2");
    await button("儲存外框").click();
    for (let i = 0; i < 60 && (await corner())[0] > 0.07; i++) await new Promise((r) => setTimeout(r, 150));
    assert.ok(Math.abs((await corner())[0] - 0.05) < 0.01, "corner moved to " + (await corner())[0]);
    assert.ok(Math.abs((await corner())[1] - 0.1) < 0.01);
    // Dragging a small dot adds a vertex.
    await button("修改外框").click();
    const mid = await panel.getByRole("button", { name: "在第 1 邊加頂點", exact: true }).boundingBox();
    await ui.page.mouse.move(mid.x + mid.width / 2, mid.y + mid.height / 2);
    await ui.page.mouse.down();
    await ui.page.mouse.move(mid.x + mid.width / 2, mid.y - box.height * 0.04, { steps: 4 });
    await ui.page.mouse.up();
    await button("儲存外框").click();
    const points = async () => (await s.call("get_region_set", { regionSetId })).structuredContent.items[0].outline;
    for (let i = 0; i < 60 && (await points()).length < 5; i++) await new Promise((r) => setTimeout(r, 150));
    assert.equal((await points()).length, 5);
    assert.ok((await points())[1][1] < 0.08, "new vertex at " + (await points())[1]);
    await ui.shot("regions-1");
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
