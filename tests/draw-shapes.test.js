// present_visual `shapes`: plain figures on a canvas, without labels or claims.
import test from "node:test";
import assert from "node:assert/strict";
import { drawOperations } from "../src/scene/draw.js";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const options = { aspect: 0.5, existing: () => null, visibility: "public" };
const props = (shape, more) => drawOperations([shape], [], { ...options, ...more })[0].props;

test("curves are flattened to points; canvas arcs stay round on a wide canvas", () => {
  const arc = props({ kind: "arc", x: 0.5, y: 0.5, r: 0.1, start: 0, end: 90 });
  assert.equal(arc.kind, "polyline");
  assert.deepEqual(arc.points[0], [0.6, 0.5]);
  // 0.1 of the width is 0.2 of the height, and counter-clockwise goes up.
  assert.ok(Math.abs(arc.points.at(-1)[0] - 0.5) < 1e-9 && Math.abs(arc.points.at(-1)[1] - 0.3) < 1e-9);
  const onAxes = props({ kind: "circle", x: 1, y: 2, r: 3, frame: "o1" });
  assert.equal(onAxes.kind, "polygon");
  assert.ok(onAxes.points.every(([x, y]) => Math.abs(Math.hypot(x - 1, y - 2) - 3) < 1e-9));
  assert.equal(props({ kind: "circle", x: 0.5, y: 0.5, r: 0.1 }).kind, "circle");
  const path = props({ kind: "path", points: [[0, 0], [0, 1], [1, 1], [1, 0]], closed: true, fill: "red" });
  assert.equal(path.kind, "polygon");
  assert.equal(path.fill, "red");
  assert.deepEqual(path.points.at(-1), [1, 0]);
  assert.ok(props({ kind: "path", points: Array.from({ length: 1999 }, (_, i) => [i, i]) }).points.length <= 2000);
  assert.throws(() => props({ kind: "path", points: [[0, 0], [1, 1]] }), /shapes\[0\]: path needs/);
  assert.throws(() => props({ kind: "ellipse", x: 0, y: 0 }), /rx, ry/);
  assert.throws(() => props({ x: 0.5 }), /kind is required/);
});

test("present_visual draws, redraws and removes shapes, and leaves what others made", async () => {
  const stack = await startStack({ cas: false });
  const state = async (imageId) => (await stack.call("get_visual_state", { imageId })).structuredContent;
  const text = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  try {
    const drawn = await stack.call("present_visual", { blank: { kind: "image" }, layer: "bike", shapes: [
      { kind: "circle", x: 0.3, y: 0.7, r: 0.1, width: 4, color: "ink" },
      { kind: "ellipse", x: 0.5, y: 0.4, rx: 0.12, ry: 0.1, fill: "#ffffff" },
      { kind: "line", x: 0.3, y: 0.7, x2: 0.5, y2: 0.5, dash: "dashed" },
      { kind: "text", x: 0.1, y: 0.1, text: "bike", size: 24 },
    ] });
    assert.ok(!drawn.isError, text(drawn));
    assert.match(text(drawn), /Shapes drawn or changed this call: o1, o2, o3, o4/);
    assert.ok(drawn.content.some((c) => c.type === "image"), "a preview comes back");
    assert.deepEqual(drawn.structuredContent.marks, []);
    assert.equal(drawn.structuredContent.layers.length, 1);
    assert.equal(drawn.structuredContent.layers[0].name, "bike");
    const imageId = drawn.structuredContent.imageId;
    assert.equal((await state(imageId)).objects.length, 4);

    const restyled = await stack.call("present_visual", { imageId, verify: false, shapes: [{ id: "o1", color: "red" }], removeShapes: ["o3"] });
    assert.ok(!restyled.isError, text(restyled));
    const after = (await state(imageId)).objects;
    assert.deepEqual(after.map((o) => o.id), ["o1", "o2", "o4"]);
    assert.deepEqual(after[0].props.style, { color: "red", width: 4 });
    assert.equal(after[0].props.kind, "circle");

    // Nothing of a failed or dry call stays: neither marks nor shapes.
    for (const args of [
      { shapes: [{ kind: "rect", x: 0, y: 0, x2: 1, y2: 1 }], removeShapes: ["o99"] },
      { shapes: [{ kind: "rect", x: 0, y: 0, x2: 1, y2: 1 }, { kind: "rect", x: 0 }] },
    ]) assert.equal((await stack.call("present_visual", { imageId, annotations: [{ id: "m", type: "point", x: 0.5, y: 0.5 }], ...args })).isError, true);
    const dry = await stack.call("present_visual", { imageId, dryRun: true, shapes: [{ kind: "point", x: 0.5, y: 0.5 }] });
    assert.ok(!dry.isError, text(dry));
    const unchanged = await state(imageId);
    assert.equal(unchanged.objects.length, 3);
    assert.deepEqual(unchanged.marks ?? [], []);

    // A text the user edited is theirs; a module's object is the module's.
    const edited = await stack.call("edit_scene_object", { imageId, id: "o4", props: { text: "my bike" } });
    assert.ok(!edited.isError, text(edited));
    const refused = await stack.call("present_visual", { imageId, shapes: [{ id: "o4", color: "blue" }] });
    assert.match(text(refused), /the user edited o4/);
    await stack.enable(["org.estampes.graph"]);
    const plot = await stack.call("execute_module", { module: "org.estampes.graph", capability: "plot_function", canvas: imageId, params: { expression: "x" } });
    assert.ok(!plot.isError, text(plot));
    const axes = (await state(imageId)).objects.find((o) => o.type === "axes-2d").id;
    assert.match(text(await stack.call("present_visual", { imageId, removeShapes: [axes] })), /forbidden|may only|was made by/);
    const onAxes = await stack.call("present_visual", { imageId, shapes: [{ kind: "circle", frame: axes, x: 0, y: 0, r: 2 }] });
    assert.ok(!onAxes.isError, text(onAxes));
    const scratch = await stack.call("present_visual", { imageId, scratch: true, shapes: [{ kind: "point", x: 0.2, y: 0.2 }] });
    assert.ok(!scratch.isError, text(scratch));
    assert.match(text(scratch), /scratch/i);
    // Published shapes leave the scratch layer, which is never shown.
    const dot = text(scratch).match(/\bo\d+\b/g).at(-1);
    const published = await stack.call("manage_scratch_objects", { canvas: imageId, action: "publish", ids: [dot] });
    assert.ok(!published.isError, text(published));
    const later = await state(imageId), layer = later.objects.find((o) => o.id === dot).layer;
    assert.ok(!later.layers.find((l) => l.id === layer).scratch);
  } finally { await stack.close(); }
});

test("the widget shows drawn shapes, and the eraser takes a whole one off", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const drawn = await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 600 }, shapes: [
      { kind: "circle", x: 0.3, y: 0.5, r: 0.1 },
      { kind: "rect", x: 0.6, y: 0.3, x2: 0.8, y2: 0.7, fill: "blue" },
    ] });
    const imageId = drawn.structuredContent.imageId;
    const ids = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects?.map((o) => o.id) ?? [];
    const ui = await s.open({ imageId });
    await ui.page.waitForFunction(() => window.hostLog.includes("ui/notifications/initialized"));
    await ui.frame.locator('[data-object="o2"] path').first().waitFor();
    // A card already open shows what draw_on_canvas adds, without a new card.
    await s.call("draw_on_canvas", { imageId, shapes: [{ kind: "line", x: 0.1, y: 0.9, x2: 0.9, y2: 0.9 }] });
    await ui.frame.locator('[data-object="o3"] path').first().waitFor({ state: "attached", timeout: 20000 });
    await ui.frame.locator("#wb-bar:not(:empty)").waitFor();
    await ui.frame.locator('[data-mode="erase"]').click();
    // A touch inside the filled box removes it; the empty middle of the circle removes nothing.
    const at = (x, y) => ui.frame.locator("#surface").evaluate((svg, [x, y]) => {
      const p = svg.createSVGPoint(), vb = svg.getAttribute("viewBox").split(" ").map(Number);
      p.x = vb[0] + x * vb[2]; p.y = vb[1] + y * vb[3]; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y };
    }, [x, y]);
    for (const [x, y] of [[0.3, 0.5], [0.7, 0.5]]) { const q = await at(x, y); await ui.page.mouse.click(q.x, q.y); }
    for (let i = 0; i < 40 && (await ids()).includes("o2"); i++) await ui.page.waitForTimeout(150);
    assert.deepEqual(await ids(), ["o1", "o3"]);
    await ui.close?.();
  } finally { await s.close(); }
});

test("draw_on_canvas draws shapes without a card, and a drawing no card could hold is refused whole", async () => {
  const s = await startStack({ cas: false });
  try {
    const quiet = await s.call("draw_on_canvas", { blank: { kind: "image" }, shapes: [{ kind: "circle", x: 0.5, y: 0.5, r: 0.2 }] });
    assert.ok(!quiet.isError, quiet.content?.[0]?.text);
    assert.equal(quiet._meta?.["estampes/image"], undefined);
    const imageId = quiet.structuredContent.imageId;
    const ellipses = Array.from({ length: 60 }, (_, i) => ({ kind: "ellipse", x: 0.5, y: 0.5, rx: 0.01 + i * 0.005, ry: 0.01 + i * 0.004 }));
    const first = await s.call("present_visual", { imageId, shapes: ellipses.slice(0, 30) });
    assert.ok(!first.isError, first.content?.[0]?.text);
    const over = await s.call("present_visual", { imageId, shapes: ellipses });
    assert.equal(over.isError, true);
    assert.match(over.content[0].text, /too large for the canvas card/);
    const read = await s.call("get_visual_state", { imageId }), state = read.structuredContent;
    assert.ok(!read.isError, read.content?.[0]?.text);
    assert.equal(state.objects.length, 31);
    const card = await s.call("present_visual", { imageId });
    assert.ok(!card.isError, card.content?.[0]?.text);
    assert.ok(JSON.stringify(card).length < 145_000);
  } finally { await s.close(); }
});
