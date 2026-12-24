// Drawing must not fill the chat with canvas cards: draw_on_canvas opens none, and an older card for a canvas folds itself
// away when a newer one exists, unless it holds something the person has not sent.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const stroke = (id, y, extra = {}) => ({ id, type: "polyline", points: [{ x: 0.2, y }, { x: 0.8, y }], ...extra });

test("draw_on_canvas draws like present_visual but gives a widget nothing", { timeout: 60000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const first = await s.call("draw_on_canvas", { blank: {}, annotations: Array.from({ length: 40 }, (_, i) => stroke("s" + i, 0.1 + i / 60)) });
    assert.ok(!first.isError, JSON.stringify(first.content));
    assert.equal(first._meta?.["estampes/annotations"], undefined);
    assert.equal(first._meta?.["estampes/card"], undefined);
    assert.match(first.content[0].text, /No card was opened/);
    const { imageId } = first.structuredContent;
    const more = await s.call("draw_on_canvas", { imageId, annotations: [stroke("t", 0.9)] });
    assert.equal(more.structuredContent.marks.length, 41);
    const shown = await s.call("present_visual", { imageId });
    assert.equal(shown._meta["estampes/card"].documentId, imageId);
    assert.equal(shown._meta["estampes/annotations"].length, 41);
    // The widget's own calls (a module view running its action) open no card, so they are not numbered.
    const own = await s.client.callTool({ name: "present_visual", arguments: { imageId }, _meta: { "estampes/widget": true } });
    assert.equal(own._meta["estampes/card"], undefined);
    const tools = (await s.client.listTools()).tools;
    assert.equal(tools.find((t) => t.name === "draw_on_canvas")._meta?.ui, undefined);
  } finally { await s.close(); }
});

test("a bundled scene returns every mark one call may carry", { timeout: 60000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const dot = (id, i) => ({ id, type: "point", x: 0.1 + i / 80, y: 0.5 });
    const r = await s.call("present_visual", { scene: "landscape", annotations: Array.from({ length: 40 }, (_, i) => dot("m" + i, i)),
      priorUserAnnotations: Array.from({ length: 18 }, (_, i) => ({ ...dot("u" + i, i), author: "user" })) });
    assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 400));
    assert.equal(r.structuredContent.annotations.length, 58);
  } finally { await s.close(); }
});

test("an older card folds when a newer one exists, but not over unsent marks; unnamed strokes have no tag", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const first = await s.call("draw_on_canvas", { blank: {}, annotations: [stroke("a", 0.3), stroke("b", 0.5, { label: "wheel" })] });
    const { imageId } = first.structuredContent;
    const busy = await s.open({ imageId });
    await busy.frame.locator("#surface text").first().waitFor(); // the host result has arrived
    const box = await busy.frame.locator("#surface").boundingBox();
    await busy.page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.8);
    await busy.frame.locator("#fresh-annotations circle").first().waitFor();
    const old = await s.open({ imageId });
    await old.frame.locator("#surface").waitFor();
    await old.frame.locator("#surface text").first().waitFor();
    await old.frame.locator("#fresh-annotations circle").first().waitFor(); // the unsent mark is kept, so another card shows it too
    assert.deepEqual((await old.frame.locator("#surface text").allTextContents()).sort(), ["? wheel", "YOU 1"]);
    // Drawing without a card folds nothing; the open card picks the stroke up.
    await s.call("draw_on_canvas", { imageId, annotations: [stroke("c", 0.7, { label: "frame" })] });
    await old.frame.locator("#surface text", { hasText: "frame" }).waitFor();
    assert.equal(await old.frame.locator(".background-note").count(), 0);
    const newer = await s.open({ imageId });
    await newer.frame.locator("#surface").waitFor();
    await old.frame.locator(".background-note").waitFor({ timeout: 15000 });
    assert.equal(await old.frame.locator("#surface").isVisible(), false);
    assert.equal(await newer.frame.locator(".background-note").count(), 0);
    assert.equal(await busy.frame.locator(".background-note").count(), 0, "an unsent mark keeps the card open");
    await old.frame.getByRole("button", { name: "展開" }).click();
    await old.frame.locator("#surface").waitFor();
    await old.page.waitForTimeout(2500);
    assert.equal(await old.frame.locator(".background-note").count(), 0, "a card the person reopened stays open");
    assert.deepEqual([...old.errors, ...newer.errors, ...busy.errors], []);
  } finally { await s.close(); }
});

test("an open card keeps every stroke of a drawing made over several calls", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const batch = (p) => Array.from({ length: 40 }, (_, i) => stroke(p + i, 0.05 + i / 45, { label: p + i }));
    const { imageId } = (await s.call("draw_on_canvas", { blank: {}, annotations: batch("a") })).structuredContent;
    const ui = await s.open({ imageId });
    await ui.frame.locator("#surface text").first().waitFor();
    await s.call("draw_on_canvas", { imageId, annotations: batch("b") });
    await ui.frame.locator("#surface text", { hasText: /^\? b39$/ }).waitFor({ state: "attached", timeout: 15000 });
    assert.equal(await ui.frame.locator("#surface text").count(), 80);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});

test("a poll keeps the person's mark beside 400 AI marks and picks up a new verification", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    // Points, not strokes: 400 polylines are past what one tool result can carry.
    const batch = (p) => Array.from({ length: 40 }, (_, i) => ({ id: p + i, type: "point", x: (i + 0.5) / 41, y: 0.2, label: p + i }));
    const { imageId } = (await s.call("draw_on_canvas", { blank: {}, verify: false, annotations: batch("k0-") })).structuredContent;
    for (let k = 1; k < 10; k++) await s.call("draw_on_canvas", { imageId, verify: false, annotations: batch("k" + k + "-") });
    const mine = { id: "user-t-1", type: "point", x: 0.5, y: 0.5, label: "MINE" };
    await s.client.callTool({ name: "validate_visual_annotations", arguments: { imageId, intent: "free-annotate", annotations: [mine] } });
    const ui = await s.open({ imageId });
    await ui.frame.locator("#surface text", { hasText: "MINE" }).waitFor({ state: "attached" });
    const check = ui.frame.locator('[data-view="check"]');
    assert.equal(await check.count() ? await check.isVisible() : false, false);
    await s.call("draw_on_canvas", { imageId, verify: true, annotations: [{ id: "k0-0", type: "point", x: 0.5, y: 0.7, label: "moved" }] });
    await ui.frame.locator("#surface text", { hasText: /^\? moved$/ }).waitFor({ state: "attached", timeout: 15000 });
    assert.equal(await ui.frame.locator("#surface text", { hasText: "MINE" }).count(), 1);
    await check.waitFor({ state: "visible", timeout: 5000 });
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});

test("a stroke without a tag cannot be picked where the tag would be, and late layers stay hidden", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const { imageId } = (await s.call("draw_on_canvas", { blank: { kind: "image" }, annotations: [stroke("plain", 0.5)] })).structuredContent;
    for (let i = 1; i <= 64; i++) await s.call("draw_on_canvas", { imageId, layer: "l" + i, annotations: [{ id: "d" + i, type: "point", x: i / 66, y: 0.9, label: "d" + i }] });
    const { layers, revision } = (await s.client.callTool({ name: "get_visual_layers", arguments: { imageId } })).structuredContent;
    const hidden = await s.client.callTool({ name: "edit_visual_layers", arguments: { imageId, expectedRevision: revision, layers: [{ id: layers.at(-1).id, visible: false }] } });
    assert.ok(!hidden.isError, JSON.stringify(hidden.content));
    const ui = await s.open({ imageId });
    await ui.frame.locator("#surface text", { hasText: /^\? d63$/ }).waitFor({ state: "attached" });
    assert.equal(await ui.frame.locator("#surface text", { hasText: /^\? d64$/ }).count(), 0);
    await ui.frame.locator('[data-mode="select"]').click();
    const box = await ui.frame.locator("#surface").boundingBox();
    await ui.page.mouse.click(box.x + box.width * 0.22, box.y + box.height * 0.47);
    await ui.page.waitForTimeout(300);
    assert.equal(await ui.frame.locator("#selection-outline [data-handle]").count(), 0);
    await ui.page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await ui.frame.locator("#selection-outline [data-handle]").first().waitFor({ state: "attached" });
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});

test("a poll reports a verification image made after the marks were saved", { timeout: 60000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const mark = [{ id: "a", type: "point", x: 0.5, y: 0.5, label: "a" }];
    const { imageId } = (await s.call("draw_on_canvas", { blank: { kind: "image" }, verify: false, annotations: mark })).structuredContent;
    const poll = async (sinceRevision) => (await s.client.callTool({ name: "documents_get_changes", arguments: { documents: [{ documentId: imageId, ...(sinceRevision ? { sinceRevision } : {}) }] } })).structuredContent.documents[0];
    const before = await poll();
    assert.equal(before.snapshot.check, null);
    // The same mark again: nothing on the canvas changes, only the verification is new.
    await s.call("draw_on_canvas", { imageId, verify: true, annotations: mark });
    const after = await poll(before.revision);
    assert.notEqual(after.status, "unchanged");
    assert.ok(after.snapshot.check.stamp);
  } finally { await s.close(); }
});
