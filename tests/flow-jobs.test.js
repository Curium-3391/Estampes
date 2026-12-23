// #86: a step that runs as a background job. The flow starts it once, waits, and the run after it finished hands its result on. The module is
// invented: the flow knows only what its manifest declares.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { canvasObjects } from "../src/scene/scene-ops.js";
import { ensureImage } from "../src/storage.js";
import { FLOW_SCHEMA } from "../src/flow/graph.js";
import { createFlowStore } from "../src/flow/store.js";
import { createFlowService } from "../src/flow/service.js";

const SLOW = "org.example.slow";
const obj = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const num = obj({ n: { type: "number" } }, ["n"]), out = obj({ m: { type: "number" } }, ["m"]);
const cap = (id, more) => ({ id, title: id, description: "An invented step.", target: "none", needs: [], inputSchema: num, outputSchema: out, ...more });
const manifest = { schema: "estampes.module/2", id: SLOW, name: "Slow", description: "An invented module with background work.", version: "1.0.0", publisher: { name: "Example" }, license: "MPL-2.0",
  category: "diagram", coreCompatibility: ">=0.10.0 <1.0.0", permissions: ["canvas.read", "canvas.write", "workspace.write"], runtime: { kind: "builtin", entry: SLOW, abi: 1 },
  capabilities: [cap("work", { async: true }), cap("add_one"), cap("paint", { async: true, target: "document-or-new", needs: ["canvas.read", "canvas.write", "workspace.write"] })] };
let gate, started = 0;
const release = (fail) => gate.shift()(fail);
const module = { manifest, run: async (capability, { n }) => {
  if (capability === "add_one") return { data: { m: n + 1 } };
  started++;
  const fail = await new Promise((resolve) => gate.push(resolve));
  if (fail) throw new Error("the worker broke");
  return { data: { m: n * 10 }, ...(capability === "paint" ? { operations: [{ op: "object.create", type: "shape", props: { kind: "point", x: n / 10, y: 0.5 } }] } : {}) };
} };
let dir, h, store, service, records;

before(async () => {
  gate = [];
  dir = await mkdtemp(join(tmpdir(), "estampes-flow-jobs-"));
  h = await createModuleHost({ storageDir: dir, coreVersion: "0.18.0", builtins: [module], canvases: { ensure: ensureImage, create: createBlankCanvas, save: async () => {} } });
  const plan = await h.lifecycle.prepare("enable", SLOW); await h.lifecycle.commit(plan.planId, { consent: plan.consent });
  records = new Map();
  store = createFlowStore({ records: { read: async (_k, id) => records.get(id) ?? null, list: async () => [...records.keys()], writeMany: async (all) => { for (const w of all) records.set(w.id, structuredClone(w.value)); } } });
  service = createFlowService({ store, router: h.router, registry: h.registry });
});
// The host writes its job list and audit log behind the calls: wait for both before removing their folder.
after(async () => { await h?.jobs.flush(); await h?.audit.flush(); if (dir) await rm(dir, { recursive: true, force: true }); });

const flowOf = (n, capability = "work") => ({ schema: FLOW_SCHEMA, nodes: [{ id: "w", module: SLOW, capability, params: { n } }, { id: "next", module: SLOW, capability: "add_one" }], edges: [{ from: { node: "w", port: "m" }, to: { node: "next", port: "n" } }] });
const settled = async () => { for (let i = 0; i < 100 && (await h.router.jobs.list()).some((j) => j.status === "running"); i++) await new Promise((r) => setTimeout(r, 10)); };
const begun = async (count) => { for (let i = 0; i < 100 && gate.length < count; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(gate.length, count); };

test("a background step starts once, holds what needs it, and the run after it finished goes on", async () => {
  const { id } = await store.create({ name: "Slow", flow: flowOf(2) });
  const a = await service.run({ id });
  assert.equal(a.ok, true);
  assert.deepEqual(a.waiting, ["w", "next"]);
  assert.equal(a.plan.w.status, "running");
  await begun(1);
  const b = await service.run({ id });
  assert.deepEqual(b.waiting, ["w", "next"]);
  assert.equal(started, 1, "the same work is not sent again");
  release(); await settled();
  assert.equal((await service.get(id)).plan.w.status, "stale", "a run collects it");
  const c = await service.run({ id });
  assert.deepEqual(c.ran, ["w", "next"]);
  assert.equal(c.results.next.data.m, 21);
  assert.equal((await service.run({ id })).reused.length, 2);
  assert.equal(started, 1);
});

test("a failed job fails its step, and the next run starts it again", async () => {
  const { id } = await store.create({ name: "Fails", flow: flowOf(3) });
  await service.run({ id }); await begun(1);
  release(true); await settled();
  const b = await service.run({ id });
  assert.deepEqual(b.failed, ["w"]);
  assert.match(b.results.w.message, /the worker broke/);
  const before = started;
  await service.run({ id }); await begun(1);
  assert.equal(started, before + 1);
  release(); await settled();
  assert.equal((await service.run({ id })).results.next.data.m, 31);
});

test("changed inputs wait for the working job, then start the new one; its drawing is replaced", async () => {
  const { id } = await store.create({ name: "Paint", flow: flowOf(1, "paint") });
  const a = await service.run({ id }); await begun(1);
  const { canvas } = a.results.w;
  await store.edit({ id, commandId: "c1", expectedRevision: 1, flow: flowOf(2, "paint") });
  const before = started;
  assert.deepEqual((await service.run({ id })).waiting, ["w", "next"]);
  assert.equal(started, before);
  release(); await settled();
  assert.deepEqual((await service.run({ id })).waiting, ["w", "next"]);
  await begun(1);
  release(); await settled();
  const d = await service.run({ id });
  assert.equal(d.results.next.data.m, 21);
  assert.equal(d.results.w.canvas, canvas);
  const marks = canvasObjects(await ensureImage(canvas));
  assert.equal(marks.length, 1);
  assert.equal(marks[0].props.x, 0.2);
});

test("a job started while the flow was edited is still the step's job", async () => {
  const { id } = await store.create({ name: "Edited", flow: flowOf(4) });
  const router = { jobs: h.router.jobs, execute: async (request) => { const done = await h.router.execute(request); await store.edit({ id, commandId: "c2", expectedRevision: 1, flow: flowOf(4) }); return done; } };
  const editing = createFlowService({ store: { ...store }, router, registry: h.registry });
  const before = started;
  assert.equal((await editing.run({ id })).resultsKept, false);
  await begun(1);
  assert.deepEqual((await service.run({ id })).waiting, ["w", "next"]);
  assert.equal(started, before + 1);
  release(); await settled();
  assert.equal((await service.run({ id })).results.next.data.m, 41);
});

test("a job that finished while the step before it was busy again is used, not sent again", async () => {
  const flow = (n) => ({ schema: FLOW_SCHEMA, nodes: [{ id: "a", module: SLOW, capability: "work", params: { n } }, { id: "b", module: SLOW, capability: "work" }], edges: [{ from: { node: "a", port: "m" }, to: { node: "b", port: "n" } }] });
  const { id } = await store.create({ name: "Held", flow: flow(1) });
  await service.run({ id }); await begun(1); release(); await settled();
  await service.run({ id }); await begun(1); // b works
  await store.edit({ id, commandId: "c3", expectedRevision: 1, flow: flow(2) });
  await service.run({ id }); await begun(2); // a works again
  const before = started;
  release(); // b's
  for (let i = 0; i < 100 && h.router.jobs.list().filter((j) => j.status === "running").length > 1; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual((await service.run({ id })).waiting, ["a", "b"]);
  release(); await settled();
  await store.edit({ id, commandId: "c4", expectedRevision: 2, flow: flow(1) });
  const done = await service.run({ id });
  assert.equal(done.results.b.data.m, 100, JSON.stringify(done.results));
  assert.equal(started, before, "nothing was sent again");
});

test("a working job is not forgotten however many newer ones there are", async () => {
  const { createJobs } = await import("../src/modules/jobs.js");
  const jobs = createJobs();
  const slow = jobs.create({ module: SLOW, capability: "work" });
  for (let i = 0; i < 150; i++) jobs.finish(jobs.create({ module: SLOW, capability: "work" }).id, { status: "done" });
  assert.equal(jobs.get(slow.id).status, "running");
  assert.equal(jobs.list(1000).length, 100);
});
