// present_visual `shapes`: plain figures on a canvas, without labels or claims.
import test from "node:test";
import assert from "node:assert/strict";
import { drawOperations } from "../src/scene/draw.js";
import sharp from "sharp";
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

test("the user draws, moves, resizes, turns and copies figures on the canvas", { skip: noBrowser, timeout: 240000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const drawn = await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 } });
    const imageId = drawn.structuredContent.imageId;
    const objects = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects ?? [];
    const ui = await s.open({ imageId });
    await ui.page.waitForFunction(() => window.hostLog.includes("ui/notifications/initialized"));
    const at = (x, y) => ui.frame.locator("#surface").evaluate((svg, [x, y]) => {
      const p = svg.createSVGPoint(), vb = svg.getAttribute("viewBox").split(" ").map(Number);
      p.x = vb[0] + x * vb[2]; p.y = vb[1] + y * vb[3]; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y };
    }, [x, y]);
    // Screen positions are read again each time: the page may scroll as panels appear.
    const drag = async (from, to) => {
      await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
      const a = await at(...from), a2 = await at(...from);
      await ui.page.mouse.move(a.x, a2.y); await ui.page.mouse.down();
      const b = await at(...to);
      await ui.page.mouse.move(b.x, b.y, { steps: 6 }); await ui.page.mouse.up();
    };
    const until = async (check) => {
      let list;
      for (let i = 0; i < 60; i++) { list = await objects(); if (check(list)) return list; await ui.page.waitForTimeout(150); }
      assert.fail("not reached: " + JSON.stringify(list));
    };
    const close = (a, b, tolerance = 0.015) => assert.ok(Math.abs(a - b) <= tolerance, a + " is not about " + b);

    await ui.frame.locator('[data-purpose="figure"]').click();

    await ui.frame.locator('[data-mode="d-rect"]').click();
    await drag([0.2, 0.2], [0.4, 0.6]);
    let list = await until((l) => l.length === 1);
    assert.equal(list[0].props.kind, "rect");
    assert.equal(list[0].provenance?.author, "user");
    await ui.frame.locator("#draw-fill").click();
    await ui.frame.locator('[data-mode="d-circle"]').click();
    await drag([0.7, 0.5], [0.8, 0.5]);
    list = await until((l) => l.length === 2);
    close(list[1].props.r, 0.1);
    assert.ok(list[1].props.fill);
    assert.equal(list[1].layer, list[0].layer);
    await ui.frame.locator('[data-mode="d-polygon"]').click();
    for (const q of [[0.45, 0.7], [0.55, 0.7], [0.5, 0.9]]) { const c = await at(...q); await ui.page.mouse.click(c.x, c.y); await ui.page.waitForTimeout(50); }
    await ui.page.keyboard.press("Enter");
    list = await until((l) => l.length === 3);
    assert.equal(list[2].props.points.length, 3);

    // Move the box by dragging its edge, then resize it from the square handle.
    await ui.frame.locator('[data-mode="select"]').click();
    await drag([0.2, 0.4], [0.3, 0.4]);
    list = await until((l) => Math.abs(l[0].props.x - 0.3) < 0.015);
    close(list[0].props.x2, 0.5);
    // The canvas takes the next change once it has the answer to the last one.
    const idle = () => ui.frame.locator("#shape-copy:enabled").waitFor();
    // The grip and the figure's centre on screen, read together once the page has
    // stopped moving: panels above the canvas load after an edit and shift it.
    const grip = async (name) => {
      await idle();
      let last = "";
      for (let i = 0; i < 50; i++) {
        await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
        const box = await ui.frame.locator('#shape-selection [data-grip="' + name + '"]').boundingBox();
        const now = { g: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, centre: await at(0.4, 0.4) };
        if (JSON.stringify(now) === last) return now;
        last = JSON.stringify(now);
        await ui.page.waitForTimeout(250);
      }
      assert.fail("the page kept moving: " + last);
    };
    let { g, centre } = await grip("scale");
    await ui.page.mouse.move(g.x, g.y); await ui.page.mouse.down();
    // As with a mark, the corner is dragged and the opposite one stays: twice as far from the centre is half as big again.
    await ui.page.mouse.move(centre.x + (g.x - centre.x) * 2, centre.y + (g.y - centre.y) * 2, { steps: 6 }); await ui.page.mouse.up();
    list = await until((l) => l[0].props.x2 - l[0].props.x > 0.25);
    close(list[0].props.x2 - list[0].props.x, 0.3, 0.03);
    // Turned, a box becomes a polygon with the same corners.
    ({ g, centre } = await grip("rotate"));
    await ui.page.mouse.move(g.x, g.y); // A turn is about the middle of the box, which the resize moved.
    centre = await at((list[0].props.x + list[0].props.x2) / 2, (list[0].props.y + list[0].props.y2) / 2);
    await ui.page.mouse.down();
    await ui.page.mouse.move(centre.x + (centre.y - g.y), centre.y, { steps: 6 }); await ui.page.mouse.up();
    list = await until((l) => l[0].props.kind === "polygon");
    assert.equal(list[0].props.points.length, 4);

    await idle();
    await ui.frame.locator("#shape-copy").click();
    list = await until((l) => l.length === 4);
    await idle();
    await ui.frame.locator("#shape-delete").click();
    await until((l) => l.length === 3);
    // A resize under a finger ends the drag without saving it.
    await ui.page.waitForTimeout(600);
    await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
    const before = await objects(), from = await at(0.7, 0.3);
    const circle = await at(0.8, 0.5);
    await ui.page.mouse.move(circle.x, circle.y); await ui.page.mouse.down();
    await ui.page.mouse.move(from.x, from.y, { steps: 3 });
    await ui.page.setViewportSize({ width: 900, height: 800 });
    await ui.page.waitForTimeout(400);
    await ui.page.mouse.up();
    await ui.page.waitForTimeout(600);
    assert.deepEqual((await objects()).map((o) => o.revision), before.map((o) => o.revision));
    // A figure drawn over a box annotation is the one picked, though the press is inside the box too.
    await s.call("draw_on_canvas", { imageId, annotations: [{ id: "frame-all", type: "rect", x: 0.02, y: 0.02, x2: 0.98, y2: 0.98 }] });
    await s.call("draw_on_canvas", { imageId, layer: "on top", shapes: [{ kind: "rect", x: 0.05, y: 0.7, x2: 0.25, y2: 0.95, fill: "red" }] });
    await ui.frame.locator('#unified-layers g[data-object="o5"]').waitFor({ state: "attached", timeout: 20000 });
    await ui.frame.locator('[data-mode="select"]').click();
    const over = await at(0.15, 0.82);
    await ui.page.mouse.click(over.x, over.y);
    await ui.frame.locator("#shape-copy").waitFor();
    // Choosing a text takes the selection from the figure, so Delete cannot reach it.
    await s.call("draw_on_canvas", { imageId, layer: "words", shapes: [{ kind: "text", x: 0.6, y: 0.15, text: "hello", size: 30 }] });
    await ui.frame.locator('#unified-layers g[data-object="o6"]').waitFor({ state: "attached", timeout: 20000 });
    const word = await at(0.62, 0.15);
    await ui.page.mouse.click(word.x, word.y);
    await ui.frame.locator("#shape-copy").waitFor({ state: "hidden" });
    await ui.frame.locator("#text-close").click();
    await ui.frame.locator('[data-mode="select"]').click();
    const again = await at(0.15, 0.82);
    await ui.page.mouse.click(again.x, again.y);
    await ui.frame.locator("#shape-copy").waitFor();
    // Another canvas in the same card starts with nothing selected.
    const other = await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 }, shapes: [{ kind: "point", x: 0.5, y: 0.5 }, { kind: "point", x: 0.6, y: 0.5 }] });
    await ui.page.evaluate((params) => document.getElementById("w").contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"),
      { structuredContent: other.structuredContent, _meta: other._meta, content: other.content });
    await ui.frame.locator('#unified-layers g[data-object="o2"]').waitFor({ state: "attached" });
    await ui.frame.locator("#shape-copy").waitFor({ state: "hidden" });
    // The assistant is told, and cannot redraw what the user drew.
    const next = await s.call("present_visual", { imageId, shapes: [{ id: "o2", color: "red" }] });
    assert.equal(next.isError, true);
  } finally { await s.close(); }
});

test("fill opacity, bold, alignment, draw order and groups of shapes; a build without them keeps the shapes", async () => {
  const stack = await startStack({ cas: false });
  const state = async (imageId) => (await stack.call("get_visual_state", { imageId })).structuredContent;
  const text = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const call = async (name, args) => { const r = await stack.call(name, args); assert.ok(!r.isError, text(r)); return r.structuredContent; };
  try {
    const drawn = await call("present_visual", { blank: { kind: "image" }, verify: false, shapes: [
      { kind: "rect", x: 0.1, y: 0.1, x2: 0.4, y2: 0.4, fill: "red", fillOpacity: 1, group: "house" },
      { kind: "polygon", points: [[0.1, 0.1], [0.25, 0], [0.4, 0.1]], group: "house" },
      { kind: "text", x: 0.5, y: 0.5, text: "home", bold: true, align: "middle" },
      { kind: "circle", x: 0.7, y: 0.7, r: 0.1, fill: "blue", order: "back" },
    ] });
    const { imageId } = drawn;
    let objects = (await state(imageId)).objects;
    assert.deepEqual(objects.map((o) => o.id), ["o4", "o1", "o2", "o3"], "o4 was sent to the back");
    assert.deepEqual(objects[1].look, { fillOpacity: 1 });
    assert.equal(objects[1].group, "house");
    assert.equal(objects[1].props.fillOpacity, undefined, "not a prop: an older build would drop the object");

    const shown = await call("edit_scene_object", { imageId, ids: ["o3"], restyle: { color: "ink" } });
    const primitives = (id) => shown.objects.find((o) => o.id === id).primitives;
    assert.equal(primitives("o1")[0].fillOpacity, 1);
    assert.equal(primitives("o3")[0].weight, 700);
    assert.equal(primitives("o3")[0].anchor, "middle");

    const copied = await call("edit_scene_object", { imageId, ids: ["o1", "o2"], duplicate: true });
    const copies = copied.objects.filter((o) => copied.createdIds.includes(o.id));
    assert.equal(copies.length, 2);
    assert.ok(copies[0].group && copies[0].group === copies[1].group && copies[0].group !== "house", "copies form their own group");

    const moved = await call("edit_scene_object", { imageId, ids: ["o1", "o2"], transform: { dx: 0.1, dy: 0 } });
    assert.ok(Math.abs(moved.objects.find((o) => o.id === "o1").primitives[0].pts[0][0] - 0.2) < 1e-9);
    const ungrouped = await call("edit_scene_object", { imageId, ids: ["o1", "o2"], group: false });
    assert.equal(ungrouped.objects.find((o) => o.id === "o1").group, undefined);

    // Deleting and restoring puts each back where it was drawn.
    const order = ungrouped.objects.map((o) => o.id);
    await call("edit_scene_object", { imageId, ids: ["o4", "o2"], remove: true });
    const restored = await call("edit_scene_object", { imageId, restore: true });
    assert.deepEqual(restored.objects.map((o) => o.id), order);

    // Read back from the store.
    objects = (await state(imageId)).objects;
    assert.deepEqual(objects.map((o) => o.id), order);
    assert.deepEqual(objects.find((o) => o.id === "o3").look, { bold: true, align: "middle" });
  } finally { await stack.close(); }
});

test("the user fills solid, selects several, groups, reorders and makes text bold on the canvas", { skip: noBrowser, timeout: 240000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const drawn = await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 }, shapes: [
      { kind: "rect", x: 0.1, y: 0.2, x2: 0.3, y2: 0.6 }, { kind: "rect", x: 0.6, y: 0.2, x2: 0.8, y2: 0.6 },
      { kind: "text", x: 0.4, y: 0.85, text: "label", size: 30 },
    ] });
    const imageId = drawn.structuredContent.imageId;
    const objects = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects;
    const ui = await s.open({ imageId });
    await ui.page.waitForFunction(() => window.hostLog.includes("ui/notifications/initialized"));
    // Read once the page is still: panels load late and shift the canvas.
    const at = async (x, y) => {
      let last = "";
      for (let i = 0; i < 50; i++) {
        await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
        const now = await ui.frame.locator("#surface").evaluate((svg, [x, y]) => {
          const p = svg.createSVGPoint(), vb = svg.getAttribute("viewBox").split(" ").map(Number);
          p.x = vb[0] + x * vb[2]; p.y = vb[1] + y * vb[3]; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y };
        }, [x, y]);
        if (JSON.stringify(now) === last) return now;
        last = JSON.stringify(now);
        await ui.page.waitForTimeout(200);
      }
      assert.fail("the page kept moving: " + last);
    };
    const click = async (x, y, shift) => {
      const c = await at(x, y);
      if (shift) await ui.page.keyboard.down("Shift");
      await ui.page.mouse.click(c.x, c.y);
      if (shift) await ui.page.keyboard.up("Shift");
    };
    const until = async (check) => {
      let list;
      for (let i = 0; i < 60; i++) { list = await objects(); if (check(list)) return list; await ui.page.waitForTimeout(150); }
      assert.fail("not reached: " + JSON.stringify(list));
    };
    const byId = (list, id) => list.find((o) => o.id === id);
    const press = async (id) => { await ui.frame.locator(id + ":enabled").click(); };

    await ui.frame.locator('[data-mode="select"]').click();
    await click(0.1, 0.4);
    await press("#draw-fill"); await press("#draw-fill"); // none, light, solid
    let list = await until((l) => byId(l, "o1").look?.fillOpacity === 1);
    assert.ok(byId(list, "o1").props.fill);
    await ui.frame.locator('g[data-object="o1"] path[fill-opacity="1"]').first().waitFor(); // the canvas follows the answer

    // Shift adds the other box; grouped, a press on either one takes both.
    await ui.frame.locator("#shape-copy:enabled").waitFor();
    await click(0.6, 0.4, true);
    await press("#shape-group");
    list = await until((l) => byId(l, "o1").group && byId(l, "o1").group === byId(l, "o2").group);
    await ui.page.keyboard.press("Escape");
    await ui.frame.locator("#shape-copy").waitFor({ state: "hidden" });
    await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
    const from = await at(0.8, 0.4), to = await at(0.8, 0.5);
    await ui.page.mouse.move(from.x, from.y); await ui.page.mouse.down();
    await ui.page.mouse.move(to.x, to.y, { steps: 6 }); await ui.page.mouse.up();
    list = await until((l) => Math.abs(byId(l, "o1").props.y - 0.3) < 0.015);
    assert.ok(Math.abs(byId(list, "o2").props.y - 0.3) < 0.015, "the group moved together");

    await press("#shape-front");
    await until((l) => l.map((o) => o.id).join() === "o3,o1,o2");
    await press("#shape-ungroup");
    await until((l) => !byId(l, "o1").group && !byId(l, "o2").group);

    // "Select more" does what Shift does, and a tap on a chosen figure lets it go.
    await press("#shape-multi");
    await click(0.1, 0.5);
    await ui.frame.locator("#shape-group").waitFor({ state: "hidden" });
    await click(0.1, 0.5);
    await ui.frame.locator("#shape-group").waitFor();
    await press("#shape-delete");
    await until((l) => l.length === 1);

    // Bold is a checkbox of the text editor.
    await click(0.43, 0.85);
    await ui.frame.locator("#text-bold:enabled").check();
    await ui.frame.locator("#text-save:enabled").click();
    await until((l) => byId(l, "o3").look?.bold === true);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});

test("drawing and moving snap to other figures, and the canvas downloads with its figures as PNG and SVG", { skip: noBrowser, timeout: 240000 }, async () => {
  const s = await startStack({ cas: false, env: { PUBLIC_BASE_URL: "https://estampes.example.test" } });
  try {
    const drawn = await s.call("present_visual", { blank: { kind: "image", width: 1000, height: 500 }, shapes: [{ kind: "rect", x: 0.2, y: 0.2, x2: 0.4, y2: 0.6, fill: "red", fillOpacity: 1 }] });
    const { imageId, exports } = drawn.structuredContent;
    const local = (href) => href.replace("https://estampes.example.test", "http://127.0.0.1:" + s.port);
    const png = await fetch(local(exports.png));
    assert.equal(png.status, 200);
    assert.equal(png.headers.get("content-type"), "image/png");
    const { data, info } = await sharp(Buffer.from(await png.arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => [...data.subarray((Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 3).subarray(0, 3)];
    assert.ok(pixel(0.3, 0.4)[0] > 200 && pixel(0.3, 0.4)[1] < 120, "the solid figure is in the picture");
    const svg = await (await fetch(local(exports.svg))).text();
    assert.match(svg, /^<svg [^>]+>(<image [^>]*href="data:image\/jpeg;base64,|<rect )/);
    assert.match(svg, /fill-opacity="1"/);

    const objects = async () => (await s.call("get_visual_state", { imageId })).structuredContent.objects;
    const ui = await s.open({ imageId });
    await ui.page.waitForFunction(() => window.hostLog.includes("ui/notifications/initialized"));
    const at = async (x, y) => {
      let last = "";
      for (let i = 0; i < 50; i++) {
        await ui.frame.locator("#surface").scrollIntoViewIfNeeded();
        const now = await ui.frame.locator("#surface").evaluate((svg, [x, y]) => {
          const p = svg.createSVGPoint(), vb = svg.getAttribute("viewBox").split(" ").map(Number);
          p.x = vb[0] + x * vb[2]; p.y = vb[1] + y * vb[3]; const q = p.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y };
        }, [x, y]);
        if (JSON.stringify(now) === last) return now;
        last = JSON.stringify(now);
        await ui.page.waitForTimeout(200);
      }
      assert.fail("the page kept moving: " + last);
    };
    const drag = async (from, to, alt) => {
      const a = await at(...from), b = await at(...to);
      await ui.page.mouse.move(a.x, a.y); await ui.page.mouse.down();
      if (alt) await ui.page.keyboard.down("Alt");
      await ui.page.mouse.move(b.x, b.y, { steps: 6 }); await ui.page.mouse.up();
      if (alt) await ui.page.keyboard.up("Alt");
    };
    const until = async (check) => {
      let list;
      for (let i = 0; i < 60; i++) { list = await objects(); if (check(list)) return list; await ui.page.waitForTimeout(150); }
      assert.fail("not reached: " + JSON.stringify(list));
    };
    // A blank canvas is a canvas; it is called a function graph only once it has axes.
    await ui.frame.locator("#caption", { hasText: /^(畫布|照片) / }).waitFor();
    // A line that starts just off the box's corner starts on it.
    await ui.frame.locator('[data-purpose="figure"]').click();
    await ui.frame.locator('[data-mode="d-line"]').click();
    await drag([0.405, 0.608], [0.7, 0.8]);
    let list = await until((l) => l.length === 2);
    assert.deepEqual(list[1].props.points[0], [0.4, 0.6]);
    // Moved so that its end comes near the box's other corner, it lands on it; with Alt it stays where dropped.
    await ui.frame.locator('[data-mode="select"]').click();
    await drag([0.55, 0.7], [0.55 + 0.004, 0.3 + 0.008]);
    list = await until((l) => Math.abs(l[1].props.points[0][1] - 0.2) < 0.05);
    assert.ok(Math.abs(list[1].props.points[0][0] - 0.4) < 1e-6 && Math.abs(list[1].props.points[0][1] - 0.2) < 1e-6, JSON.stringify(list[1].props.points));
    await ui.frame.locator("#shape-copy:enabled").waitFor();
    await drag([0.55, 0.3], [0.555, 0.31], true);
    list = await until((l) => l[1].props.points[0][0] > 0.402);
    assert.ok(Math.abs(list[1].props.points[0][0] - 0.405) < 0.003, JSON.stringify(list[1].props.points));
    assert.equal(await ui.frame.locator("#export-png").isVisible(), true);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});

test("a blank Graph canvas is called a canvas, and a function graph once it has axes", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    await s.enable(["org.estampes.graph"]);
    const { imageId } = (await s.call("present_visual", { blank: {} })).structuredContent;
    assert.match(imageId, /^gph:/);
    const ui = await s.open({ imageId });
    await ui.frame.locator("#caption", { hasText: /^畫布 gph:/ }).waitFor({ state: "attached" });
    const plotted = await s.call("execute_module", { module: "org.estampes.graph", capability: "plot_function", params: { expression: "sin(x)" }, canvas: imageId });
    assert.ok(!plotted.isError, JSON.stringify(plotted.content));
    await ui.frame.locator("#caption", { hasText: /^函數圖 gph:/ }).waitFor({ state: "attached", timeout: 30000 });
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
