// #86: replacing what a drawing step drew before. The deletions the core adds do not count against the module's batch limit, and marks in a layer
// the person locked stay where they are.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { canvasObjects } from "../src/scene/scene-ops.js";
import { ensureImage } from "../src/storage.js";
import { runFlow, emptyState } from "../src/flow/run.js";
import { FLOW_SCHEMA } from "../src/flow/graph.js";
import { createFlowStore } from "../src/flow/store.js";
import { createFlowService } from "../src/flow/service.js";

const MARKS = "org.example.marks";
const manifest = { schema: "estampes.module/2", id: MARKS, name: "Marks", description: "An invented module that draws dots.", version: "1.0.0", publisher: { name: "Example" }, license: "MPL-2.0",
  category: "diagram", coreCompatibility: ">=0.10.0 <1.0.0", permissions: ["canvas.read", "canvas.write", "workspace.write"], runtime: { kind: "builtin", entry: MARKS, abi: 1 },
  capabilities: [{ id: "dots", title: "Dots", description: "Draws a row of dots.", target: "document-or-new", needs: ["canvas.read", "canvas.write", "workspace.write"],
    inputSchema: { type: "object", additionalProperties: false, properties: { count: { type: "integer", minimum: 1, maximum: 64 }, framed: { type: "boolean" } }, required: ["count"] } }] };
const module = { manifest, run: async (_c, { count, framed }) => ({ operations: framed ? [{ op: "object.create", ref: "a", type: "axes-2d", props: { xRange: [0, count], yRange: [0, count] } }, { op: "object.create", type: "function-plot", props: { expression: "x", frame: "$a" } }] : Array.from({ length: count }, (_, i) => ({ op: "object.create", type: "shape", props: { kind: "point", x: (i + 1) / 100, y: count / 100 } })) }) };
let dir, h;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "estampes-flow-draw-"));
  h = await createModuleHost({ storageDir: dir, coreVersion: "0.18.0", builtins: [module], canvases: { ensure: ensureImage, create: createBlankCanvas, save: async () => {} } });
  const plan = await h.lifecycle.prepare("enable", MARKS); await h.lifecycle.commit(plan.planId, { consent: plan.consent });
});
after(async () => { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const run = (count, state = emptyState(), framed) => runFlow({ flow: { schema: FLOW_SCHEMA, nodes: [{ id: "d", module: MARKS, capability: "dots", params: { count, ...(framed ? { framed } : {}) } }], edges: [] }, router: h.router, registry: h.registry, state });

test("a rerun replaces more drawing than fits one batch with its deletions, and leaves a locked layer alone", async () => {
  const a = await run(40);
  assert.equal(a.ok, true, JSON.stringify(a.state));
  const { canvas } = a.state.nodes.d;
  const b = await run(41, a.state);
  assert.equal(b.ok, true, JSON.stringify(b.state));
  const entry = await ensureImage(canvas);
  assert.equal(canvasObjects(entry).length, 41);

  for (const layer of entry.layers) layer.locked = true;
  const c = await run(3, b.state);
  assert.equal(c.ok, true, JSON.stringify(c.state));
  assert.equal(canvasObjects(await ensureImage(canvas)).length, 44);
  // Everything this step still has on the canvas is remembered, so it can be replaced once the layer is unlocked.
  assert.equal(c.state.nodes.d.objects.length, 44);
  for (const layer of (await ensureImage(canvas)).layers) layer.locked = false;
  const d = await run(2, c.state);
  assert.equal(d.ok, true, JSON.stringify(d.state));
  assert.equal(canvasObjects(await ensureImage(canvas)).length, 2);
});

test("axes a step drew with its own plot go with it on the next run", async () => {
  const a = await run(5, emptyState(), true);
  assert.equal(a.ok, true, JSON.stringify(a.state));
  const b = await run(6, a.state, true);
  assert.equal(b.ok, true, JSON.stringify(b.state));
  const left = canvasObjects(await ensureImage(b.state.nodes.d.canvas));
  assert.deepEqual(left.map((o) => o.type).sort(), ["axes-2d", "function-plot"]);
  assert.deepEqual(left.find((o) => o.type === "axes-2d").props.xRange, [0, 6]);
});

test("a drawing made while the flow was edited is still the step's own on the next run", async () => {
  const records = new Map();
  const store = createFlowStore({ records: { read: async (_k, id) => records.get(id) ?? null, list: async () => [...records.keys()], writeMany: async (all) => { for (const w of all) records.set(w.id, structuredClone(w.value)); } } });
  const step = (count) => ({ schema: FLOW_SCHEMA, nodes: [{ id: "d", module: MARKS, capability: "dots", params: { count } }], edges: [] });
  let during = null;
  const router = { execute: async (request) => { const done = await h.router.execute(request); await during?.(); return done; } };
  const service = createFlowService({ store, router, registry: h.registry });
  const { id } = await store.create({ name: "Dots", flow: step(3) });
  during = () => store.edit({ id, commandId: "c1", expectedRevision: 1, flow: step(4) });
  const first = await service.run({ id });
  assert.equal(first.resultsKept, false);
  const { canvas } = first.results.d;
  during = null;
  const second = await service.run({ id });
  assert.equal(second.resultsKept, true);
  assert.equal(second.results.d.canvas, canvas);
  assert.equal(canvasObjects(await ensureImage(canvas)).length, 4);
});
