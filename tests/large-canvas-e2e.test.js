// A canvas with hundreds of long strokes is past what one tool result can carry
// (145,000 characters): every surface that shows or reads it takes it in parts.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const stroke = (i) => ({ id: "s" + i, type: "polyline", label: "s" + i,
  points: Array.from({ length: 30 }, (_, k) => ({ x: 0.1 + 0.8 * k / 30, y: 0.01 + 0.98 * i / 280 })) });
const draw = async (s, imageId, from, to) => {
  for (let k = from; k < to; k += 40) {
    const r = await s.call("draw_on_canvas", { ...(imageId ? { imageId } : { blank: { kind: "image" } }), annotations: Array.from({ length: Math.min(40, to - k) }, (_, i) => stroke(k + i)) });
    assert.ok(!r.isError, r.content[0].text.slice(0, 300));
    imageId ??= r.structuredContent.imageId;
  }
  return imageId;
};
const count = (ui) => ui.frame.locator("#surface text", { hasText: /^\? s\d+$/ }).count();
const all = async (ui, n, shown = n) => {
  await ui.frame.locator("#surface text", { hasText: new RegExp("^\\? s" + (n - 1) + "$") }).waitFor({ state: "attached", timeout: 30000 });
  assert.equal(await count(ui), shown);
};

test("a card shows, follows and edits a canvas too big for one result; the model reads it in parts", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const imageId = await draw(s, null, 0, 240);
    const shown = await s.call("present_visual", { imageId });
    assert.ok(!shown.isError, shown.content[0].text.slice(0, 300));
    assert.match(shown.content[0].text, /marks not listed here; read them with get_visual_state/);
    const seen = [];
    for (let from = 0; from !== undefined;) {
      const r = await s.call("get_visual_state", { imageId, marksFrom: from });
      assert.ok(!r.isError, r.content[0].text.slice(0, 300));
      seen.push(...r.structuredContent.marks.map((m) => m.id));
      from = r.structuredContent.marksPage.next;
    }
    assert.deepEqual(seen, Array.from({ length: 240 }, (_, i) => "s" + i));

    const ui = await s.open({ imageId });
    await all(ui, 240);
    await draw(s, imageId, 240, 280); // the open card follows by polling
    await all(ui, 240);
    // An edit made in the card answers with the whole canvas too.
    await ui.frame.locator('[data-mode="select"]').click();
    const box = await ui.frame.locator("#surface").boundingBox();
    await ui.page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.01);
    await ui.page.keyboard.press("Delete");
    await ui.frame.locator("#surface text", { hasText: /^\? s0$/ }).waitFor({ state: "detached", timeout: 30000 });
    await ui.page.waitForTimeout(3000);
    assert.equal(await count(ui), 279);

    const ws = await s.call("create_workspace", { canvases: [imageId] });
    assert.ok(!ws.isError, ws.content[0].text.slice(0, 300));
    const board = await s.open({ imageId, result: () => s.call("present_visual", { workspaceId: ws.structuredContent.workspaceId }) });
    await all(board, 280, 279);
    assert.deepEqual([...ui.errors, ...board.errors], []);
  } finally { await s.close(); }
});
