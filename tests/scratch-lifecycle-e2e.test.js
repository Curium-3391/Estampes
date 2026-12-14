// #242: the lifecycle of the model's scratch objects: create, look at them, publish, discard.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack } from "./helpers/widget-host.js";

const G = "org.estampes.graph";

test("scratch objects: private until published; the model can list, preview, publish and discard them", { timeout: 90000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const prepared = await s.call("prepare_module_change", { action: "enable", module: G });
    await s.call("store_commit_plan", { planId: prepared.structuredContent.plan.planId, consent: prepared._meta["estampes/consent"].consent });
    const pub = await s.call("execute_module", { module: G, capability: "plot_function", params: { expression: "x^2" }, present: false });
    const canvas = pub.structuredContent.imageId;
    const scr = await s.call("execute_module", { module: G, capability: "plot_function", canvas, visibility: "scratch", present: false, params: { expression: "2*x^2-2" } });
    assert.ok(!scr.isError, JSON.stringify(scr.content));
    const scratchId = scr.structuredContent.module.created[0];

    // The public render leaves it out; the scratch-inclusive render shows it and changes nothing.
    const before = (await s.call("get_visual_state", { imageId: canvas })).structuredContent;
    const plain = await s.call("render_canvas", { imageId: canvas });
    assert.equal(plain.structuredContent.included.objects.includes(scratchId), false);
    assert.equal(plain.structuredContent.excluded.scratch, true);
    const withScratch = await s.call("render_canvas", { imageId: canvas, includeScratch: true });
    assert.equal(withScratch.structuredContent.included.objects.includes(scratchId), true);
    assert.equal(withScratch.structuredContent.excluded.scratch, false);
    assert.equal(withScratch.structuredContent.revision, plain.structuredContent.revision, "looking changes nothing");
    assert.deepEqual((await s.call("get_visual_state", { imageId: canvas })).structuredContent, before);

    const listed = await s.call("manage_scratch_objects", { canvas, action: "list" });
    assert.deepEqual(listed.structuredContent.objects.map((o) => o.id), [scratchId]);

    // Publish: same id, now in the public render.
    const published = await s.call("manage_scratch_objects", { canvas, action: "publish", ids: [scratchId] });
    assert.ok(!published.isError, JSON.stringify(published.content));
    assert.deepEqual(published.structuredContent.published, [scratchId]);
    assert.equal((await s.call("render_canvas", { imageId: canvas })).structuredContent.included.objects.includes(scratchId), true);
    // Public objects are not this tool's to touch.
    const refused = await s.call("manage_scratch_objects", { canvas, action: "discard", ids: [scratchId] });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /public/);

    // Discard another scratch object; a stale revision is refused.
    const second = await s.call("execute_module", { module: G, capability: "plot_function", canvas, visibility: "scratch", present: false, params: { expression: "x" } });
    const id2 = second.structuredContent.module.created[0];
    const stale = await s.call("manage_scratch_objects", { canvas, action: "discard", ids: [id2], expectedRevision: 0 });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /revision/i);
    const gone = await s.call("manage_scratch_objects", { canvas, action: "discard", ids: [id2] });
    assert.deepEqual(gone.structuredContent.deleted, [id2]);
    assert.deepEqual((await s.call("manage_scratch_objects", { canvas, action: "list" })).structuredContent.objects, []);
    assert.equal((await s.call("render_canvas", { imageId: canvas })).structuredContent.included.objects.includes(scratchId), true, "unrelated public objects stay");
  } finally { await s.close(); }
});
