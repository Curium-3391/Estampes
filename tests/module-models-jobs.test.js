// #390: a background job writes its module's model instances: once, when it ends, under the checks a capability that answers at once has.
// With `partialOnCancel` it may also report what it has so far, which is kept, marked partial, if it is cancelled or runs out of time.
// Invented module; real record store over a fake UVA document service.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { ensureImage } from "../src/storage.js";
import { createRecordStore } from "../src/uva/record-store.js";
import { createModelStore } from "../src/models/store.js";
import { exportModels } from "../src/models/export.js";
import { collectModels, installModels } from "../src/models/bundle-extras.js";
import { hashJson } from "../src/documents/validation.js";

const MOD = "org.example.search";
const NONE = { type: "object", properties: {}, additionalProperties: false };
const BEST = { id: "best", dataVersion: 1, schema: { type: "object", additionalProperties: false, properties: { score: { type: "integer", minimum: 0, maximum: 100 } }, required: ["score"] } };
const PERMS = ["module.storage.write"];
const cap = (id, extra = {}) => ({ id, title: id, description: "Test capability " + id + ".", target: "none", needs: PERMS, inputSchema: NONE, async: true, writes: ["best"], ...extra });
const manifest = (jobMs) => ({ schema: "estampes.module/2", id: MOD, name: "Search", description: "An invented module that searches.", version: "1.0.0", publisher: { name: "Example" },
  license: "MPL-2.0", category: "diagram", coreCompatibility: ">=0.10.0 <1.0.0", permissions: PERMS, models: [BEST], ...(jobMs ? { limits: { jobMs } } : {}),
  capabilities: [cap("search", { partialOnCancel: true }), cap("search_whole")], runtime: { kind: "builtin", entry: "search", abi: 1 } });

function fakeService() {
  const held = new Map();
  return { held, noteMirror() {}, recordKeys: async () => [...held.keys()], recordState: async (key) => held.get(key) ?? null,
    async syncRecord({ key, value, seq, log }) { held.set(key, { value, seq, log, valueHash: hashJson(value) }); return { status: "created", sourceHash: hashJson(value), logHash: hashJson(log ?? []), seq }; } };
}
async function setup(t, run, { jobMs } = {}) {
  process.env.ESTAMPES_MODULE_V2 = "on";
  const storage = await mkdtemp(join(tmpdir(), "models-jobs-"));
  t.after(() => rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const h = await createModuleHost({ storageDir: storage, coreVersion: "0.10.0", builtins: [{ manifest: manifest(jobMs), run }],
    canvases: { ensure: ensureImage, create: async (o) => createBlankCanvas(o), save: async () => {} } });
  const records = await createRecordStore({ service: fakeService(), storageDir: storage, idleMs: 600000, retryEveryMs: 0 });
  t.after(() => records.close());
  h.models = createModelStore({ records });
  const plan = await h.lifecycle.prepare("enable", MOD); await h.lifecycle.commit(plan.planId, { consent: plan.consent });
  const start = async (capability = "search") => (await h.router.execute({ module: MOD, capability })).job;
  const stored = async () => (await exportModels({ records })).instances;
  return { h, records, start, stored, done: (job) => h.router.jobs.wait(job.id, 5000) };
}
const create = (score) => ({ models: [{ ref: "$m1", model: "best", value: { score } }] });
const update = (id, expectedRevision, score) => ({ models: [{ id, model: "best", expectedRevision, value: { score } }] });
// A job that reports `first` and then works until it is stopped or `finish` is called.
function searching(first) {
  let finish;
  const run = (_c, _p, ctx) => new Promise((resolve, reject) => {
    finish = resolve;
    if (first) ctx.checkpoint?.(first());
    ctx.signal.addEventListener("abort", () => reject(new Error("stopped")));
  });
  return { run, finish: (value) => finish(value) };
}

test("a job that ends writes its instance once, and the job names it", async (t) => {
  const work = searching();
  const s = await setup(t, work.run);
  const job = await s.start();
  assert.equal((await s.start()).id, job.id, "asking again while it works is the same job");
  assert.deepEqual(await s.stored(), [], "nothing before it ends");
  work.finish(create(7));
  const out = await s.done(job);
  assert.equal(out.status, "done", out.error);
  const [one, ...more] = await s.stored();
  assert.equal(more.length, 0);
  assert.deepEqual(one.value, { score: 7 });
  assert.equal(one.partial, undefined);
  assert.deepEqual(out.models, [{ id: one.id, model: "best", revision: 1, created: true }]);
});

test("a job writes nothing when the module was disabled meanwhile, or the instance has changed", async (t) => {
  let answer;
  const work = searching();
  const s = await setup(t, (c, p, ctx) => (answer ? answer : work.run(c, p, ctx)));
  const made = await s.h.models.create({ module: MOD, type: BEST, value: { score: 1 } });
  const stale = await s.start();
  await s.h.models.commit({ module: MOD, commandId: "by-the-person", changes: [{ id: made.id, type: BEST, expectedRevision: 1, value: { score: 2 } }] });
  work.finish(update(made.id, 1, 9));
  const out = await s.done(stale);
  assert.equal(out.status, "failed");
  assert.match(out.error, /changed since revision/);
  const late = await s.start("search_whole");
  const plan = await s.h.lifecycle.prepare("disable", MOD); await s.h.lifecycle.commit(plan.planId, { consent: plan.consent });
  work.finish(create(9));
  assert.match((await s.done(late)).error, /disabled, updated or given other permissions/);
  assert.deepEqual((await s.stored()).map((i) => i.value.score), [2]);
});

test("cancelling keeps the latest partial result, marked partial, only when the capability declares it", async (t) => {
  let report;
  const work = searching(() => create(3));
  const s = await setup(t, (c, p, ctx) => { report = ctx.checkpoint; const running = work.run(c, p, ctx); ctx.checkpoint?.(create(4)); return running; });

  const whole = await s.start("search_whole");
  assert.equal(report, undefined);
  const nothing = s.h.router.cancelJob(whole.id);
  assert.equal(nothing.job.status, "cancelled");
  assert.match(nothing.job.error, /nothing was applied/);
  assert.deepEqual(await s.stored(), []);

  const job = await s.start();
  const out = s.h.router.cancelJob(job.id);
  assert.equal(out.cancelled, true);
  assert.equal(s.h.router.cancelJob(job.id).applying, true, "too late to cancel while it is being written");
  report(create(99));
  await out.ending;
  const done = s.h.jobs.get(job.id);
  assert.equal(done.status, "cancelled");
  assert.match(done.error, /partial result it had reported was kept/);
  const [one, ...more] = await s.stored();
  assert.equal(more.length, 0);
  assert.deepEqual(one.value, { score: 4 });
  assert.equal(one.partial, true);
  assert.deepEqual(done.models, [{ id: one.id, model: "best", revision: 1, created: true, partial: true }]);
  assert.equal((await s.h.models.read({ module: MOD, type: BEST, id: one.id })).partial, true);
});

test("a job that runs out of time keeps its partial result and is failed", async (t) => {
  const s = await setup(t, searching(() => create(5)).run, { jobMs: 1000 });
  const job = await s.start();
  const out = await s.done(job);
  assert.equal(out.status, "failed");
  assert.match(out.error, /longer than 1 s.*partial result it had reported was kept/);
  assert.deepEqual((await s.stored()).map((i) => [i.value.score, i.partial]), [[5, true]]);
});

test("a partial result is refused when it is stale, and a failing job keeps none", async (t) => {
  let fail, first;
  const work = searching(() => first);
  const s = await setup(t, (c, p, ctx) => (fail ? (ctx.checkpoint(create(6)), Promise.reject(new Error("broke"))) : work.run(c, p, ctx)));
  const made = await s.h.models.create({ module: MOD, type: BEST, value: { score: 1 } });
  first = update(made.id, 1, 8);
  const job = await s.start();
  await s.h.models.commit({ module: MOD, commandId: "by-the-person", changes: [{ id: made.id, type: BEST, expectedRevision: 1, value: { score: 2 } }] });
  await s.h.router.cancelJob(job.id).ending;
  assert.match(s.h.jobs.get(job.id).error, /partial result was not written: changed since revision/);
  fail = true;
  assert.equal((await s.done(await s.start())).status, "failed");
  assert.deepEqual((await s.stored()).map((i) => i.value.score), [2]);
});

test("a partial mark holds until the next change, returns on undo, and travels with a bundle", async (t) => {
  const s = await setup(t, searching(() => create(4)).run);
  await s.h.router.cancelJob((await s.start()).id).ending;
  const [{ id }] = await s.stored();
  const items = await collectModels({ store: s.h.models, surface: { panels: [{ models: { best: id } }] } });
  assert.equal(items[0].partial, true);
  await s.h.models.commit({ module: MOD, commandId: "checked", changes: [{ id, type: BEST, expectedRevision: 1, value: { score: 10 } }] });
  assert.equal((await s.stored())[0].partial, undefined);
  await s.h.models.undo({ module: MOD, types: { best: BEST }, commandId: "checked", undoCommandId: "back" });
  assert.equal((await s.stored())[0].partial, true);

  const other = await setup(t, () => ({}));
  const result = await installModels({ store: other.h.models, registry: other.h.registry, items });
  assert.equal(result.restored, 1, result.notes.join(" "));
  assert.equal((await other.stored())[0].partial, true);
});
