// #389: a module reads another module's shared model instances, read-only. Both manifests declare it, the person approves the list, and every
// read checks both modules again. Invented modules; real module host, real record store over a fake UVA document service.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { validateManifest } from "../src/modules/manifest.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { ensureImage } from "../src/storage.js";
import { createRecordStore } from "../src/uva/record-store.js";
import { createModelStore } from "../src/models/store.js";
import { createSurfaceStore } from "../src/surface/store.js";
import { createSurfaceService } from "../src/surface/service.js";
import { moduleViewsOf } from "../src/surface/module-views.js";
import { hashJson } from "../src/documents/validation.js";

const CORE = "org.example.core", EXPLORER = "org.example.explorer";
const SCHEMA = { type: "object", additionalProperties: false, required: ["n"], properties: { n: { type: "integer" } } };
const base = (id, extra) => ({ schema: "estampes.module/2", id, name: id, description: "An invented module.", version: "1.0.0", publisher: { name: "Example" }, license: "MPL-2.0",
  category: "diagram", coreCompatibility: ">=0.10.0 <1.0.0", runtime: { kind: "builtin", entry: "m", abi: 1 }, ...extra });
const nothing = { type: "object", additionalProperties: false, properties: {} };
const core = base(CORE, { permissions: ["module.storage.write"],
  models: [{ id: "design", dataVersion: 1, schema: SCHEMA, exports: ["read"] }, { id: "secret", dataVersion: 1, schema: SCHEMA }],
  capabilities: [{ id: "save", title: "save", description: "Saves.", target: "none", needs: ["module.storage.write"], writes: ["design"], inputSchema: nothing }] });
const SHARED = { module: CORE, model: "design", dataVersions: [1] };
const view = (reads, root = { type: "readout", label: "N", model: "design", path: "/n" }) => ({ id: "panel", title: "Explorer", reads, actions: [],
  renderer: { type: "declarative", schema: "estampes.renderer.declarative/1", payload: { root } } });
const look = { id: "look", title: "look", description: "Reads.", target: "none", needs: ["module.models.read"], reads: [SHARED], inputSchema: { type: "object", additionalProperties: false, properties: { id: { type: "string", maxLength: 20 } } } };
const explorer = base(EXPLORER, { permissions: ["module.models.read"], capabilities: [look], views: [view([SHARED])] });
const check = (m) => validateManifest(m, { coreVersion: "0.10.0", v2: true, builtin: true });

test("the manifest refuses a read without the permission, of itself, under a taken name, or written through a view", () => {
  check(core); check(explorer);
  assert.throws(() => check({ ...explorer, permissions: [], capabilities: [{ ...look, needs: [], reads: undefined }] }), /module\.models\.read/);
  assert.throws(() => check({ ...explorer, views: [view([{ ...SHARED, module: EXPLORER }])] }), /own models by id/);
  assert.throws(() => check({ ...explorer, views: [view([SHARED, { ...SHARED, module: "org.example.other" }])] }), /read twice/);
  assert.throws(() => check({ ...explorer, views: [view([{ ...SHARED, dataVersions: undefined }])] }), /reads/);
  const toggle = { type: "toggle", label: "N", model: "design", path: "/n", action: "look" };
  assert.throws(() => check({ ...explorer, views: [{ ...view([SHARED], toggle), actions: ["look"] }] }), /only be shown with a readout/);
});

function fakeService() {
  const held = new Map();
  return { noteMirror() {}, recordKeys: async () => [...held.keys()], recordState: async (key) => held.get(key) ?? null,
    async syncRecord({ key, value, seq, log }) { held.set(key, { value, seq, log, valueHash: hashJson(value) }); return { status: "created", sourceHash: hashJson(value), logHash: hashJson(log ?? []), seq }; } };
}
async function setup(t, { run = () => ({}), manifests = [core, explorer] } = {}) {
  process.env.ESTAMPES_MODULE_V2 = "on";
  const storage = await mkdtemp(join(tmpdir(), "shared-models-"));
  t.after(() => rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const h = await createModuleHost({ storageDir: storage, coreVersion: "0.10.0", builtins: manifests.map((manifest) => ({ manifest, run: (cap, input, ctx) => run(cap, input, ctx, h) })),
    canvases: { ensure: ensureImage, create: async (o) => createBlankCanvas(o), save: async () => {} } });
  const records = await createRecordStore({ service: fakeService(), storageDir: storage, idleMs: 600000, retryEveryMs: 0 });
  t.after(() => records.close());
  h.models = createModelStore({ records });
  const change = async (action, id) => { const p = await h.lifecycle.prepare(action, id); await h.lifecycle.commit(p.planId, { consent: p.consent }); return p; };
  const make = (model, n) => h.models.create({ module: CORE, type: h.registry.get(CORE).manifest.v2.models[model], value: { n }, commandId: "c" + Math.random() });
  const get = (id, model = "design") => h.router.execute({ module: EXPLORER, capability: "models.shared.get", params: { module: CORE, model, id } });
  return { h, change, make, get };
}

test("the person sees the reads when enabling; the host then reads, and only what was declared and exported", async (t) => {
  const s = await setup(t);
  await s.change("enable", CORE);
  const one = await s.make("design", 7), hidden = await s.make("secret", 1);
  await assert.rejects(s.get(one.id), /disabled|available|not enabled/i);
  const plan = await s.change("enable", EXPLORER);
  assert.deepEqual(plan.reads.map((r) => [r.module, r.model]), [[CORE, "design"]]);
  assert.deepEqual((await s.get(one.id)).data.instance.value, { n: 7 });
  const list = await s.h.router.execute({ module: EXPLORER, capability: "models.shared.list", params: { module: CORE, model: "design" } });
  assert.deepEqual(list.data.instances.map((i) => i.id), [one.id]);
  await assert.rejects(s.get(hidden.id, "secret"), /did not declare/);
  await assert.rejects(s.get(hidden.id), /is a secret, not a design/);
  await assert.rejects(s.h.router.execute({ module: EXPLORER, capability: "models.get", params: { model: "design", id: one.id } }), /no capability/);
});

test("a model that is not exported is refused even when declared and approved", async (t) => {
  const closed = { ...core, models: core.models.map(({ exports: _, ...m }) => m) };
  const s = await setup(t, { manifests: [closed, explorer] });
  await s.change("enable", CORE); await s.change("enable", EXPLORER);
  const one = await s.make("design", 7);
  await assert.rejects(s.get(one.id), /does not share/);
});

test("disabling the provider ends the read; a grant without the approved list reads nothing", async (t) => {
  const s = await setup(t);
  await s.change("enable", CORE); await s.change("enable", EXPLORER);
  const one = await s.make("design", 7);
  await s.change("disable", CORE);
  await assert.rejects(s.get(one.id), /not enabled/);
  await s.change("enable", CORE);
  assert.equal((await s.get(one.id)).data.instance.value.n, 7);
  await s.h.registry.setRecord(EXPLORER, { ...s.h.registry.get(EXPLORER).record, grantedReads: [] });
  await assert.rejects(s.get(one.id), /not approved/);
});

test("a data version the reader does not name is incompatible", async (t) => {
  const newer = { ...core, models: [{ ...core.models[0], dataVersion: 2, readsVersions: [1] }, core.models[1]] };
  const s = await setup(t, { manifests: [newer, explorer] });
  await s.change("enable", CORE); await s.change("enable", EXPLORER);
  const one = await s.make("design", 7);
  await assert.rejects(s.get(one.id), (e) => e.code === "incompatible");
});

test("a capability reads through ctx.shared, cannot write the other module's instance, and its result is dropped if the provider goes", async (t) => {
  let disableMidway = false, attack = false;
  const s = await setup(t, { run: async (cap, input, ctx, h) => {
    assert.equal(ctx.models, undefined, "a module without models of its own gets no own-model access");
    if (attack) return { models: [{ id: input.id, model: "design", expectedRevision: 1, value: { n: 0 } }] };
    const one = await ctx.shared.read("design", input.id);
    if (disableMidway) { const p = await h.lifecycle.prepare("disable", CORE); await h.lifecycle.commit(p.planId, { consent: p.consent }); }
    return { data: { n: one.value.n, listed: (await (disableMidway ? [] : ctx.shared.list("design"))).length } };
  } });
  await s.change("enable", CORE); await s.change("enable", EXPLORER);
  const one = await s.make("design", 7);
  const call = () => s.h.router.execute({ module: EXPLORER, capability: "look", params: { id: one.id } });
  assert.deepEqual((await call()).data, { n: 7, listed: 1 });
  attack = true;
  await assert.rejects(call(), /does not declare writes/);
  attack = false; disableMidway = true;
  await assert.rejects(call(), (e) => e.code === "revoked");
  assert.deepEqual((await s.h.models.peek(one.id)).value, { n: 7 });
});

test("a view is given the other module's instances, and nothing once the provider is disabled", async (t) => {
  const s = await setup(t);
  await s.change("enable", CORE); await s.change("enable", EXPLORER);
  const one = await s.make("design", 7);
  const service = createSurfaceService({ store: createSurfaceStore({ dir: "" }), registry: s.h.registry, notebooks: null, models: () => s.h.models });
  const state = await service.apply("gph:0123456789abcdef", { ops: [{ op: "open-panel", module: EXPLORER, panel: "view-panel", models: { design: one.id } }] });
  const widget = async () => Object.values(await moduleViewsOf({ view: state, registry: s.h.registry, models: s.h.models }))[0];
  let v = await widget();
  assert.deepEqual(v.reads, ["design"]);
  assert.deepEqual(v.sources, { design: { module: CORE, model: "design" } });
  assert.equal(v.bound.design, one.id);
  await s.change("disable", CORE);
  v = await widget();
  assert.deepEqual(v.blocked, { design: "disabled" });
  assert.equal(v.bound.design, null);
  assert.deepEqual(v.instances.design, []);
});
