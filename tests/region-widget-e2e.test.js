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
    await ui.shot("regions-1");
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
