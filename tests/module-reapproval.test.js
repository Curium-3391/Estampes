import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createModuleHost } from "../src/modules/index.js";
import { pendingApproval } from "../src/modules/permissions.js";
import { convergenceWarning } from "../src/pavane/results.js";
import { cardsOnlySvg } from "../src/scene/card-render.js";
import { renderCanvas } from "../src/scene/canvas-render.js";
import { validateProps } from "../src/scene/objects.js";

const GRAPH = "org.estampes.graph";

test("an enabled module that asks for more than was approved is approved again, never granted by itself", async () => {
  const host = await createModuleHost({ coreVersion: "0.22.0", canvases: {} });
  const approve = async () => {
    const plan = await host.lifecycle.prepare("enable", GRAPH, {}, { by: "user" });
    await host.lifecycle.commit(plan.planId, { consent: plan.consent });
    return plan;
  };
  await approve();
  const wanted = host.registry.record(GRAPH).granted;
  assert.equal(pendingApproval(host.registry.get(GRAPH).manifest, host.registry.record(GRAPH)), null);
  await assert.rejects(host.lifecycle.prepare("enable", GRAPH), /already enabled/);
  // As after an update whose manifest asks for one permission more.
  await host.registry.setRecord(GRAPH, { ...host.registry.record(GRAPH), granted: wanted.slice(1) });
  assert.deepEqual(pendingApproval(host.registry.get(GRAPH).manifest, host.registry.record(GRAPH)), [wanted[0]]);
  assert.deepEqual(host.registry.record(GRAPH).granted, wanted.slice(1));
  const plan = await approve();
  assert.deepEqual(plan.permissions.added.map((p) => p.id), [wanted[0]]);
  assert.deepEqual(host.registry.record(GRAPH).granted, wanted);
});

test("readings that did not converge are said", () => {
  const evidence = [{ converged: false, instrument_failure: null }, { converged: true, instrument_failure: null }];
  assert.match(convergenceWarning(evidence), /1 of 2 condition/);
  assert.equal(convergenceWarning([{ converged: true }]), "");
  assert.equal(convergenceWarning(undefined), "");
});

const card = (id, props = {}) => ({ id, type: "info-card", layer: "L1", visibility: "public",
  props: validateProps("info-card", { title: "結果 <1>", rows: [{ label: "檢查", value: "PASS &\u0001 " + "很長".repeat(100) }], ...props }) });
const entry = (objects, extra = {}) => ({ imageId: "gph:0123456789abcdef", width: 800, height: 500, source: "graph", background: { kind: "solid", color: "#ffffff" },
  objects: new Map(objects.map((o) => [o.id, o])), layers: [{ id: "L1", author: "assistant", name: "a" }], marks: [], ...extra });

test("a canvas with only info cards is not exported blank", async () => {
  const out = await renderCanvas(entry([card("o1")]), { maxSide: 800 });
  const { channels } = await sharp(out.data).stats();
  assert.ok(channels[0].min < 100, "text was drawn");
  assert.match((await renderCanvas(entry([card("o1")]), { format: "svg" })).data.toString(), /結果 &lt;1&gt;/);
});

test("info cards stay off a canvas that holds anything else, and a folded card is not drawn", () => {
  const placed = (o) => ({ object: o, primitives: [] });
  assert.equal(cardsOnlySvg([placed(card("o1")), placed({ type: "shape", props: {} })], 800, 500), "");
  assert.equal(cardsOnlySvg([placed(card("o1", { shown: false }))], 800, 500), "");
});
