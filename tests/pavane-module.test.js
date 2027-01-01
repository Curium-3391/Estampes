// The Pavane module: designs, checks and searches kept as models, and Estampes
// unaffected when the engine is absent or down. The engine here is either a fake
// that speaks pavane-rpc/1, or (when PAVANE_SDK_SRC names a checkout's sdk/src
// and ngspice is installed) the real sidecar and SDK.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { canvasObjects } from "../src/scene/scene-ops.js";
import { ensureImage } from "../src/storage.js";
import { createRecordStore } from "../src/uva/record-store.js";
import { createModelStore } from "../src/models/store.js";
import { exportModels } from "../src/models/export.js";
import { hashJson } from "../src/documents/validation.js";
import { createPavaneClient } from "../src/builtin-modules/pavane/client.js";
import { configure, health } from "../src/builtin-modules/pavane/index.js";
import { boundsBefore, convergenceWarning } from "../src/builtin-modules/pavane/results.js";

const PAVANE = "org.estampes.pavane", GRAPH = "org.estampes.graph";
const H = (c) => "sha256:" + c.repeat(64);
const IR = { schema: "circuit-ir/1", components: [{ id: "r1", type: "resistor", params: { r: 1000 } }] };
const CRITERIA = [{ metric: "dc_gain_db", min: 30 }];

const binding = (ir, spec) => ({ circuit_ir_hash: H(ir.components[0].params.r === 1000 ? "a" : "b"), candidate_id: "cand-" + (ir.components[0].params.r === 1000 ? "a" : "b").repeat(16),
  analysis_config_hash: H("c"), constraint_set_hash: spec ? H("d") : null, model_id: "level1", model_hash: H("e"), pdk_hash: null, sdk_version: "fake",
  ngspice_version: "ngspice-fake", instrument_version: "fake", seed: null, evidence_refs: ["ev-1", "ev-2"] });
const checkReply = ({ ir, spec }) => ({ verdict: "FAIL", reason: "CRITERION_FAIL", axioms: [{ id: "a.rule", severity: "HARD", status: "PASS", note: "", description: "x" }],
  criteria: [{ id: "dc_gain_db", metric: "dc_gain_db", min: 30, max: null, status: "FAIL", measured: { "ev-1": 40, "ev-2": 20 }, worst_condition: {}, worst_value: 20, worst_condition_index: 1, note: "", evidence_refs: [] }],
  evidence: ["ev-1", "ev-2"].map((id, i) => ({ id, converged: true, instrument_failure: null, observations: { dc_gain_db: i ? 20 : 40 } })),
  binding: binding(ir, spec), warnings: [], independently_verified: false });

// What the SDK says it used: the named conditions and bench, or its defaults.
const effective = (analysis) => ({ conditions: analysis?.conditions ?? [{ temp_c: 27, vsupp_v: 0.9 }], tran_edge_check: analysis?.tran_edge_check ?? "v3" });

// A fake sidecar. `behaviour.search` may send progress frames and never answer. `behaviour.old` leaves out what an older SDK did not say.
async function fakeEngine(t, behaviour = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pv-")), path = join(dir, "p.sock"), seen = [], closed = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    const send = (m) => { const body = Buffer.from(JSON.stringify(m)), head = Buffer.alloc(4); head.writeUInt32BE(body.length); socket.write(Buffer.concat([head, body])); };
    socket.on("error", () => {});
    socket.on("close", () => closed.push(true));
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      const { id, method, params } = JSON.parse(buf.subarray(4).toString("utf8"));
      seen.push({ method, params });
      const ok = (result) => send({ v: 1, id, ok: true, result: result.binding && !behaviour.old ? { effective_analysis: effective(params.analysis), ...result } : result });
      const progress = (p) => send({ v: 1, id, progress: p });
      if (behaviour[method]) return behaviour[method]({ params, ok, progress });
      if (method === "hello") return ok({ protocol: "pavane-rpc/1", sdkVersion: "fake", sdkHash: H("f"), ngspiceVersion: "ngspice-fake" });
      if (method === "check") return ok(checkReply(params));
      if (method === "simulate") return ok({ status: "OK", evidence: [{ id: "ev-1", converged: true, instrument_failure: null, observations: { dc_gain_db: 40, "opa.internal": 1 } }], binding: binding(params.ir), independently_verified: false });
      return send({ v: 1, id, ok: false, error: { code: "unsupported", message: "no" } });
    });
  });
  await new Promise((r) => server.listen(path, r));
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  return { path, seen, closed };
}

function fakeService() {
  const held = new Map();
  return { noteMirror() {}, recordKeys: async () => [...held.keys()], recordState: async (key) => held.get(key) ?? null,
    async syncRecord({ key, value, seq, log }) { held.set(key, { value, seq, log, valueHash: hashJson(value) }); return { status: "created", sourceHash: hashJson(value), logHash: hashJson(log ?? []), seq }; } };
}

async function setup(t, socketPath) {
  const storage = await mkdtemp(join(tmpdir(), "pavane-module-"));
  t.after(() => rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const h = await createModuleHost({ storageDir: storage, coreVersion: "0.22.0", canvases: { ensure: ensureImage, create: createBlankCanvas, save: async () => {} } });
  configure({ client: createPavaneClient({ socketPath }) });
  t.after(() => configure({ client: null }));
  const records = await createRecordStore({ service: fakeService(), storageDir: storage, idleMs: 600000, retryEveryMs: 0 });
  t.after(() => records.close());
  h.models = createModelStore({ records });
  const change = async (action, id) => { const plan = await h.lifecycle.prepare(action, id); return h.lifecycle.commit(plan.planId, { consent: plan.consent }); };
  const run = (capability, params, extra = {}) => h.router.execute({ module: PAVANE, capability, params, ...extra });
  const job = async (capability, params, ms = 60000) => {
    const out = await h.router.jobs.wait((await run(capability, params)).job.id, ms);
    assert.equal(out.status, "done", out.error);
    return out;
  };
  const stored = async (model) => (await exportModels({ records })).instances.filter((i) => i.model === model);
  return { h, change, run, job, stored };
}

test("with no engine configured or running, Estampes works and the module says why it cannot", async (t) => {
  const s = await setup(t, "");
  await s.change("enable", GRAPH);
  const plot = await s.h.router.execute({ module: GRAPH, capability: "plot_function", params: { expression: "x^2" }, newCanvas: {} });
  assert.equal(canvasObjects(plot.entry).length > 0, true);
  await assert.rejects(s.run("simulate_netlist", { netlist: "x" }), /Only the user can enable/);
  await s.change("enable", PAVANE);
  await assert.rejects(s.run("simulate_netlist", { netlist: "x" }), /not configured/);
  assert.equal(await health(), undefined, "a server without the engine leaves it out of /healthz");
  configure({ client: createPavaneClient({ socketPath: join(tmpdir(), "no-such-pavane.sock") }) });
  await assert.rejects(s.run("simulate_netlist", { netlist: "x" }), /not reachable/);
  assert.equal((await health()).available, false);
});

test("an engine speaking another protocol is reported unavailable", async (t) => {
  const engine = await fakeEngine(t, { hello: ({ ok }) => ok({ protocol: "pavane-rpc/9" }) });
  await setup(t, engine.path);
  const h = await health();
  assert.equal(h.available, false);
  assert.match(h.reason, /pavane-rpc\/9/);
});

test("matched components: refused on an older engine, sent and stored on one that has them", async (t) => {
  const variables = [{ component: "r1", match: ["r2"], param: "r", min: 1, max: 2000 }];
  let features;
  const engine = await fakeEngine(t, {
    hello: ({ ok }) => ok({ protocol: "pavane-rpc/1", sdkVersion: "fake", sdkHash: H("f"), ngspiceVersion: "ngspice-fake", features }),
    search: ({ ok }) => ok({ status: "OK", termination: "max_evals", evals: 1, elapsed_s: 0, history: [], best: null, binding: binding(IR, {}) }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const saved = await s.job("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA });
  const design = saved.models[0].id;
  await assert.rejects(s.job("size_search", { design, variables }), /too old for this matching/);
  assert.equal(engine.seen.some((c) => c.method === "search"), false);
  features = ["matched_variables"];
  await s.job("size_search", { design, variables });
  assert.deepEqual(engine.seen.find((c) => c.method === "search").params.variables, variables);
  assert.deepEqual((await s.stored("search"))[0].value.variables, variables);
  // a ratio needs an engine that says it keeps ratios
  const ratioed = [{ component: "r1", match: [{ component: "r2", ratio: 2 }], param: "r", min: 1, max: 2000 }];
  await assert.rejects(s.job("size_search", { design, variables: ratioed }), /too old for this matching/);
  features = ["matched_variables", "matched_ratios"];
  await s.job("size_search", { design, variables: ratioed });
  assert.deepEqual((await s.stored("search"))[0].value.variables, ratioed);
});

test("a best candidate on a search limit is reported as the engine said it, in the answer and on the card", async (t) => {
  let hit = null;
  const engine = await fakeEngine(t, {
    search: ({ ok }) => ok({ status: "OK", termination: "max_evals", evals: 1, elapsed_s: 0, history: [], binding: binding(IR, {}), at_bounds: hit ? [hit] : [],
      best: { candidate_id: "cand-" + "b".repeat(16), circuit_ir_hash: H("b"), ir: IR, score: 1, verdict_at_search: "PASS", eval: 0 } }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const design = (await s.job("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  const search = () => s.job("size_search", { design, variables: [{ component: "r1", param: "r", min: 1, max: 2000 }] });
  const rows = async () => canvasObjects((await s.run("show_result", { design }, { newCanvas: {} })).entry).at(-1).props.rows;
  for (const [value, bound, zh] of [[2000, "max", "上限"], [1, "min", "下限"]]) {
    hit = { component: "r1", param: "r", bound, value, limit: "search" };
    const out = await search();
    assert.deepEqual(out.data.at_bounds, [{ component: "r1", param: "r", bound, value }]);
    assert.match(out.data.advice, /widen the range and search again/);
    assert.match(out.summary, /at a search limit/);
    assert.match((await rows())[1].value, new RegExp(zh));
  }
  hit = null; // the best value is what the engine says, not what the module can work out from the range
  const out = await search();
  assert.equal(out.data.at_bounds, undefined);
  assert.doesNotMatch(out.summary, /search limit/);
  assert.equal((await rows()).some((r) => r.label === "範圍提醒"), false);
});

test("a best candidate on a device model's limit is not told to widen the range, and the card names the model", async (t) => {
  const engine = await fakeEngine(t, {
    search: ({ ok }) => ok({ status: "OK", termination: "max_evals", evals: 1, elapsed_s: 0, history: [], binding: { ...binding(IR, {}), model_id: "sky130" },
      best: { candidate_id: "cand-" + "b".repeat(16), circuit_ir_hash: H("b"), ir: IR, score: 1, verdict_at_search: "PASS", eval: 0 },
      at_bounds: [{ component: "r1", param: "r", bound: "max", value: 500, limit: "model", match: ["r2", { component: "r3", ratio: 2 }] }],
      model_limits: [{ component: "r1", param: "r", max: 500 }] }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const design = (await s.job("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  const out = await s.job("size_search", { design, variables: [{ component: "r1", param: "r", min: 1, max: 2000 }] });
  assert.deepEqual(out.data.model_limits, [{ component: "r1", param: "r", max: 500 }]);
  assert.deepEqual(out.data.at_bounds, [{ component: "r1", match: ["r2", "r3"], param: "r", bound: "max", value: 500, model_limit: true }]);
  assert.match(out.data.advice, /device model limit/);
  assert.doesNotMatch(out.data.advice, /widen/);
  const rows = canvasObjects((await s.run("show_result", { design }, { newCanvas: {} })).entry).at(-1).props.rows;
  assert.match(rows.find((r) => r.label === "範圍提醒").value, /尺寸極限/);
  assert.match(rows.find((r) => r.label === "尺寸搜尋").value, /SKY130 模型/);
});

test("a search stored before the engine reported bounds is still read", () => {
  const ir_json = JSON.stringify({ components: [{ id: "x1", params: { w: 100 } }, { id: "x3", params: { w: 2 } }] });
  const stored = { variables: [{ component: "x1", match: ["x2"], param: "w", min: 2, max: 500 }, { component: "x3", param: "w", min: 2, max: 50 }], best: { ir_json },
    model_limits: [{ component: "x1", param: "w", max: 100 }] };
  assert.deepEqual(boundsBefore(stored), [{ component: "x1", match: ["x2"], param: "w", bound: "max", value: 100, model_limit: true },
    { component: "x3", param: "w", bound: "min", value: 2 }]);
  assert.deepEqual(boundsBefore({ ...stored, best: null }), []);
});

test("a search names its strategy only when asked, and keeps whether the best readings converged", async (t) => {
  const stages = { converged: false, ac_converged: true, tran_converged: false, ac_failure: null, tran_failure: "TRAN_NOT_SETTLED", instrument_failure: null };
  const engine = await fakeEngine(t, {
    search: ({ ok, params }) => ok({ status: "OK", termination: "max_evals", evals: 1, elapsed_s: 0, history: [], binding: binding(IR, {}), strategy: params.strategy ?? "joint",
      best: { candidate_id: "cand-" + "b".repeat(16), circuit_ir_hash: H("b"), ir: IR, score: 1, verdict_at_search: "INCOMPLETE", eval: 0, evidence: [{ id: "ev-1", observations: {}, ...stages }], warnings: [] } }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const design = (await s.job("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  const variables = [{ component: "r1", param: "r", min: 1, max: 2000 }];
  const sent = () => engine.seen.filter((c) => c.method === "search").at(-1).params;
  const out = await s.job("size_search", { design, variables });
  assert.equal("strategy" in sent(), false);
  assert.match(out.summary, /did not converge \(transient\)/);
  const [stored] = await s.stored("search");
  assert.deepEqual([stored.value.strategy, stored.value.best.evidence[0].tran_failure], ["joint", "TRAN_NOT_SETTLED"]);
  assert.deepEqual(stored.value.effective_analysis, effective({ conditions: [{}] }));
  const rows = canvasObjects((await s.run("show_result", { design }, { newCanvas: {} })).entry).at(-1).props.rows;
  assert.ok(rows.some((r) => r.label === "最佳解收斂"));
  await s.job("size_search", { design, variables, strategy: "coordinate" });
  assert.equal(sent().strategy, "coordinate");
});

test("readings that did not converge are said in the replies and on the card", async (t) => {
  const engine = await fakeEngine(t, {
    simulate: ({ ok, params }) => ok({ status: "OK", evidence: [{ id: "ev-1", converged: false, instrument_failure: null, observations: { dc_gain_db: 40 } }], binding: binding(params.ir), independently_verified: false }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const r = await s.run("simulate_netlist", { ir_json: JSON.stringify(IR) });
  assert.equal(r.data.diagnostics[0].code, "NOT_CONVERGED");
  assert.match(r.summary, /did not converge/);
});

test("the stage that did not converge is named, and kept with the result", async (t) => {
  const stages = { converged: false, ac_converged: true, tran_converged: false, ac_failure: null, tran_failure: "TRAN_NOT_SETTLED" };
  const engine = await fakeEngine(t, {
    simulate: ({ ok, params }) => ok({ status: "OK", evidence: [{ id: "ev-1", instrument_failure: null, observations: { dc_gain_db: 40 }, ...stages }], binding: binding(params.ir), independently_verified: false }),
    check: ({ ok, params }) => ok({ ...checkReply(params), evidence: checkReply(params).evidence.map((e) => ({ ...e, ...stages })) }),
  });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const r = await s.run("simulate_netlist", { ir_json: JSON.stringify(IR) });
  assert.match(r.summary, /did not converge \(transient\)/);
  assert.equal(r.data.evidence[0].tran_failure, "TRAN_NOT_SETTLED");
  const design = (await s.job("save_design", { name: "ota", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  await s.job("check_design", { design });
  const [stored] = await s.stored("check");
  assert.equal(stored.value.evidence[0].tran_converged, false);
  assert.equal(stored.value.evidence[0].ac_converged, true);
});

test("the engine chooses the slew bench unless the caller names one, and what it used is stored", async (t) => {
  const engine = await fakeEngine(t, { check: ({ ok, params }) => ok({ ...checkReply(params), evidence: checkReply(params).evidence.map((e) => ({ ...e, converged: params.analysis.tran_edge_check !== "v1" })) }) });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const sent = (method) => engine.seen.filter((c) => c.method === method).at(-1).params.analysis;
  const simulated = await s.run("simulate_netlist", { ir_json: JSON.stringify(IR) });
  assert.equal("tran_edge_check" in sent("simulate"), false);
  assert.deepEqual(simulated.data.effective_analysis, effective());
  const save = async (name, extra) => (await s.job("save_design", { name, ir_json: JSON.stringify(IR), criteria: CRITERIA, ...extra })).models[0].id;
  const fresh = await save("new");
  assert.equal("tran_edge_check" in sent("check"), false);
  assert.equal((await s.stored("design")).find((d) => d.id === fresh).value.tran_edge_check, "v3", "what the engine used");
  assert.deepEqual((await s.stored("design")).find((d) => d.id === fresh).value.conditions, [{ process_corner: null, temp_c: null, vsupp_v: null }], "the conditions stay as asked for, so the analysis hash does not move");
  const checked = await s.job("check_design", { design: fresh });
  assert.equal(sent("check").tran_edge_check, "v3");
  assert.doesNotMatch(checked.summary, /slew bench v1/);
  assert.deepEqual((await s.stored("check")).at(-1).value.effective_analysis, effective({ conditions: [{}] }));
  const old = await save("old", { tran_edge_check: "v1" });
  const stale = await s.job("check_design", { design: old });
  assert.equal(sent("check").tran_edge_check, "v1", "a stored choice is kept");
  assert.match(stale.summary, /save it again without tran_edge_check/);
});

test("an engine older than the module is refused with what to do", async (t) => {
  const engine = await fakeEngine(t, { old: true });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  await assert.rejects(s.run("simulate_netlist", { ir_json: JSON.stringify(IR) }), /rebuild the pavane service/);
  const out = await s.h.router.jobs.wait((await s.run("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA })).job.id, 10000);
  assert.match(out.error, /rebuild the pavane service/);
  assert.deepEqual(await s.stored("design"), []);
});

test("warnings are said beside an empty list of diagnostics", async (t) => {
  const engine = await fakeEngine(t, { check: ({ ok, params }) => ok({ ...checkReply(params), diagnostics: [], warnings: [{ code: "SOME_WARNING", message: "look" }] }) });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const design = (await s.job("save_design", { name: "d", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  await s.job("check_design", { design });
  assert.equal((await s.stored("check"))[0].value.diagnostics[0].code, "SOME_WARNING");
});

test("simulate stores nothing and leaves out internal readings", async (t) => {
  const engine = await fakeEngine(t);
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const r = await s.run("simulate_netlist", { ir_json: JSON.stringify(IR) });
  assert.deepEqual(r.data.evidence[0].metrics, [{ name: "dc_gain_db", value: 40 }]);
  assert.equal(r.data.independently_verified, false);
  assert.deepEqual(await s.stored("design"), []);
});

test("save, check and show: results are bound to the design and go stale when it changes", async (t) => {
  const engine = await fakeEngine(t);
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const saved = await s.job("save_design", { name: "amp", ir_json: JSON.stringify(IR), criteria: CRITERIA });
  const id = saved.models[0].id;
  await s.job("check_design", { design: id });
  await s.job("check_design", { design: id });
  const [check, ...more] = await s.stored("check");
  assert.equal(more.length, 0, "one check instance per design, updated in place");
  assert.equal(check.revision, 2);
  assert.equal(check.value.verdict, "FAIL");
  assert.deepEqual([check.value.criteria[0].worst_value, check.value.criteria[0].worst_condition], [20, 1]);
  assert.deepEqual(check.value.evidence.map((e) => e.values), [[40], [20]]);
  assert.equal(check.value.independently_verified, false);

  const card = await s.run("show_result", { design: id }, { newCanvas: {} });
  assert.equal(card.data.stale, false);
  const object = canvasObjects(card.entry).find((o) => o.type === "info-card");
  assert.ok(object.props.rows.some((r) => r.value.includes("FAIL")));
  assert.ok(object.props.rows.some((r) => r.value.includes("Level-1 模型")), "the card says which models the result came from");
  assert.ok(object.props.rows.some((r) => r.value.includes("不是設計驗證")));

  const again = await s.job("save_design", { name: "amp", ir_json: JSON.stringify({ ...IR, components: [{ ...IR.components[0], params: { r: 2000 } }] }), criteria: CRITERIA });
  assert.equal(again.models[0].id, id, "the same name replaces the design");
  assert.equal((await s.run("show_result", { design: id }, { newCanvas: {} })).data.stale, true);
});

test("a refused circuit is not saved", async (t) => {
  const engine = await fakeEngine(t, { check: ({ ok }) => ok({ verdict: "INVALID_INPUT", status: "INVALID_INPUT", diagnostics: [{ line: 3, code: "NETLIST_LINE", message: "not allowed" }] }) });
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const out = await s.h.router.jobs.wait((await s.run("save_design", { name: "bad", netlist: ".include /etc/passwd", criteria: CRITERIA })).job.id, 10000);
  assert.equal(out.status, "failed");
  assert.match(out.error, /line 3: not allowed/);
  assert.deepEqual(await s.stored("design"), []);
});

const best = { ir: IR, candidate_id: "cand-" + "a".repeat(16), score: -0.2, verdict_at_search: "FAIL", eval: 0 };
const variables = [{ component: "r1", param: "r", min: 100, max: 5000 }];
const row = { eval: 0, candidate_id: best.candidate_id, score: -0.2, verdict: "FAIL", accepted: true };
async function designed(t, behaviour) {
  const engine = await fakeEngine(t, behaviour);
  const s = await setup(t, engine.path);
  await s.change("enable", PAVANE);
  const id = (await s.job("save_design", { name: "amp", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  return { ...s, engine, id };
}

test("a finished search stores its history and best candidate, unverified", async (t) => {
  const s = await designed(t, { search: ({ ok }) => ok({ status: "OK", termination: "max_evals", partial: false, evals: 1, best, history: [{ ...row, move: null }], elapsed_s: 1,
    binding: { ...binding(IR, {}), seed: 0 }, independently_verified: false }) });
  const out = await s.job("size_search", { design: s.id, variables });
  assert.equal(out.data.state, "complete");
  const [search] = await s.stored("search");
  assert.equal(search.value.best.circuit_ir_hash, H("a"), "the hash comes from the engine");
  assert.deepEqual(search.value.history, [row]);
  assert.equal(search.value.independently_verified, false);
});

test("cancelling a search keeps what it had reported and stops the engine", async (t) => {
  const s = await designed(t, { search: ({ progress }) => progress({ eval: 0, max_evals: 40, best_score: -0.2, best_verdict: "FAIL", row, best: { ...best, circuit_ir_hash: H("a") } }) });
  const { job } = await s.run("size_search", { design: s.id, variables });
  for (let i = 0; i < 100 && !s.h.router.jobs.get(job.id).progress; i++) await new Promise((r) => setTimeout(r, 20));
  const before = s.engine.closed.length;
  await s.h.router.cancelJob(job.id).ending;
  for (let i = 0; i < 100 && s.engine.closed.length === before; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.engine.closed.length > before, true, "the connection is closed, which kills the engine's work");
  const [search] = await s.stored("search");
  assert.equal(search.partial, true);
  assert.equal(search.value.state, "partial");
  assert.equal(search.value.best.candidate_id, best.candidate_id);
  assert.deepEqual([search.value.binding.circuit_ir_hash, search.value.binding.constraint_set_hash, search.value.binding.seed], [H("a"), H("d"), 0], "a partial result says what it was made for");
  assert.deepEqual(search.value.history, [row]);
});

test("a refused or empty search fails and keeps the earlier result", async (t) => {
  const good = { termination: "max_evals", evals: 1, best, history: [row], elapsed_s: 1, binding: { ...binding(IR, {}), seed: 0 } };
  const replies = [good, { status: "INVALID_INPUT", termination: "invalid_input", diagnostics: [{ code: "VARIABLE", message: "no such component" }] },
    { termination: "wall_time", evals: 0, history: [], elapsed_s: 1 }];
  const s = await designed(t, { search: ({ ok }) => ok(replies.shift()) });
  await s.job("size_search", { design: s.id, variables });
  for (const why of [/no such component/, /earlier result is kept/]) {
    const out = await s.h.router.jobs.wait((await s.run("size_search", { design: s.id, variables })).job.id, 10000);
    assert.equal(out.status, "failed");
    assert.match(out.error, why);
  }
  const [search] = await s.stored("search");
  assert.equal(search.revision, 1);
  assert.equal(search.value.best.candidate_id, best.candidate_id);
});

test("cancelling a search that has no candidate yet keeps the earlier best one", async (t) => {
  let runs = 0;
  const s = await designed(t, { search: ({ ok, progress }) => runs++ === 0
    ? ok({ termination: "max_evals", evals: 1, best, history: [row], elapsed_s: 1, binding: { ...binding(IR, {}), seed: 0 } })
    : progress({ eval: 0, max_evals: 40, best_score: -0.2 }) });
  await s.job("size_search", { design: s.id, variables });
  const { job } = await s.run("size_search", { design: s.id, variables });
  for (let i = 0; i < 100 && !s.h.router.jobs.get(job.id).progress; i++) await new Promise((r) => setTimeout(r, 20));
  await s.h.router.cancelJob(job.id).ending;
  const [search] = await s.stored("search");
  assert.equal(search.revision, 1);
  assert.equal(search.value.best.candidate_id, best.candidate_id);
});

test("an engine that does not answer is reported unavailable within Docker's health check time", async (t) => {
  const engine = await fakeEngine(t, { hello: () => {} });
  await setup(t, engine.path);
  const started = Date.now();
  assert.equal((await health()).available, false);
  assert.ok(Date.now() - started < 4000);
});

test("disabled: nothing runs, stored designs stay, and enabling brings them back", async (t) => {
  const engine = await fakeEngine(t);
  const s = await setup(t, engine.path);
  await s.change("enable", GRAPH);
  await s.change("enable", PAVANE);
  const id = (await s.job("save_design", { name: "amp", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;
  await s.change("disable", PAVANE);
  const calls = engine.seen.length;
  await assert.rejects(s.run("check_design", { design: id }), /Only the user can enable/);
  await assert.rejects(s.run("show_result", { design: id }, { newCanvas: {} }), /Only the user can enable/);
  assert.equal(engine.seen.length, calls, "the engine is not asked");
  assert.equal((await s.stored("design")).length, 1);
  const plot = await s.h.router.execute({ module: GRAPH, capability: "plot_function", params: { expression: "x^2" }, newCanvas: {} });
  assert.equal(canvasObjects(plot.entry).length > 0, true);
  await s.change("enable", PAVANE);
  await s.job("check_design", { design: id });
});

test("delete_design reports first, then removes the design and its results and frees the slot", async (t) => {
  const s = await designed(t);
  await s.job("check_design", { design: s.id });
  const other = (await s.job("save_design", { name: "keep", ir_json: JSON.stringify(IR), criteria: CRITERIA })).models[0].id;

  const ask = await s.run("delete_design", { design: s.id });
  assert.deepEqual([ask.data.deleted, ask.data.name, ask.data.check_result, ask.data.search_result], [false, "amp", true, false]);
  assert.equal((await s.stored("design")).length, 2, "nothing is deleted before the confirm code");
  assert.equal((await s.run("delete_design", { design: s.id, confirm: "yes" })).data.deleted, false);
  await s.job("check_design", { design: s.id });
  assert.equal((await s.run("delete_design", { design: s.id, confirm: ask.data.confirm })).data.deleted, false, "a code from before a change asks again");

  const { confirm } = (await s.run("delete_design", { design: s.id })).data;
  const out = await s.run("delete_design", { design: s.id, confirm });
  assert.equal(out.data.deleted, true);
  assert.deepEqual(out.models.instances.map((i) => i.deleted), [true, true]);
  assert.deepEqual((await s.stored("design")).map((d) => d.id), [other]);
  assert.deepEqual(await s.stored("check"), []);
  assert.deepEqual((await s.h.models.list({ module: PAVANE })).map((i) => i.id), [other]);
  await assert.rejects(s.run("delete_design", { design: s.id }), /no model instance/);
  await assert.rejects(s.run("show_result", { design: s.id }, { newCanvas: {} }), /no model instance/);
  const again = await s.job("save_design", { name: "amp", ir_json: JSON.stringify(IR), criteria: CRITERIA });
  assert.notEqual(again.models[0].id, s.id, "a new design, not the deleted one");
});

const EXPLORER = "org.estampes.pavane-explorer";
test("the explorer only reads: approval, listing, a card per condition and a history plot, with the engine gone", async (t) => {
  const s = await designed(t, { search: ({ ok }) => ok({ status: "OK", termination: "max_evals", partial: false, evals: 3, best, elapsed_s: 1,
    history: [{ ...row, score: null }, { ...row, eval: 1, score: -0.2 }, { ...row, eval: 2, score: -0.5 }], binding: { ...binding(IR, {}), seed: 0 }, independently_verified: false }) });
  await s.job("check_design", { design: s.id });
  await s.job("size_search", { design: s.id, variables });
  const look = (capability, params = {}, extra = {}) => s.h.router.execute({ module: EXPLORER, capability, params, ...extra });
  await s.change("enable", EXPLORER);
  configure({ client: null });
  const before = JSON.stringify([await s.stored("design"), await s.stored("check"), await s.stored("search")]);
  assert.deepEqual((await look("list_designs")).data.designs, [{ design_id: s.id, name: "amp", verdict: "FAIL", check_stale: false, search_state: "complete", search_stale: false }]);
  const card = await look("show_design", { design: s.id }, { newCanvas: {} });
  const rows = canvasObjects(card.entry).find((o) => o.type === "info-card").props.rows;
  assert.equal(rows.filter((r) => r.value.startsWith("dc_gain_db ") && !r.label.startsWith("規格")).length, 2, "one row per condition reading");
  const plot = await look("show_history", { design: s.id }, { newCanvas: {} });
  assert.equal(plot.data.points, 2);
  const objects = canvasObjects(plot.entry);
  const line = objects.find((o) => o.type === "shape");
  const { xRange, yRange } = objects.find((o) => o.id === line.props.frame).props;
  assert.ok(line.props.points.every(([x, y]) => x >= xRange[0] && x <= xRange[1] && y >= yRange[0] && y <= yRange[1]), "every point is inside its axes");
  // A canvas that already has a plot, its own history included, is left as it is.
  await s.change("enable", GRAPH);
  const other = await s.h.router.execute({ module: GRAPH, capability: "plot_function", params: { expression: "sin(x)" }, newCanvas: {} });
  for (const imageId of [other.entry.imageId, plot.entry.imageId]) await assert.rejects(look("show_history", { design: s.id }, { canvas: imageId }), /already has a plot/);
  assert.equal(canvasObjects(other.entry).filter((o) => o.type === "axes-2d").length, 1);
  assert.equal(JSON.stringify([await s.stored("design"), await s.stored("check"), await s.stored("search")]), before);
  await s.change("disable", PAVANE);
  await assert.rejects(look("list_designs"), /not enabled/);
});

// ---- the real engine ---------------------------------------------------------
const sdk = process.env.PAVANE_SDK_SRC ?? "";
const real = sdk && existsSync(join(sdk, "pavane_sdk")) && spawnSync("ngspice", ["-v"]).status === 0;

async function realEngine(t) {
  const dir = await mkdtemp(join(tmpdir(), "pv-real-")), path = join(dir, "p.sock");
  const child = spawn(process.env.PYTHON ?? "python3", ["-m", "estampes_pavane"], { stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ESTAMPES_PAVANE_SOCKET: path, PYTHONPATH: ["pavane-service", sdk].join(":") } });
  t.after(async () => { child.kill(); await rm(dir, { recursive: true, force: true }); });
  await new Promise((r, j) => { child.stdout.once("data", r); child.once("exit", (c) => j(new Error("sidecar exited " + c))); });
  const s = await setup(t, path);
  await s.change("enable", PAVANE);
  return s;
}

test("real SDK and ngspice: netlist to saved design, check and search", { skip: !real && "set PAVANE_SDK_SRC to the SDK's sdk/src and install ngspice", timeout: 300000 }, async (t) => {
  const s = await realEngine(t);
  const netlist = await readFile(new URL("./fixtures/pavane-5t-level1.sp", import.meta.url), "utf8");
  assert.equal((await s.run("simulate_netlist", { netlist })).data.status, "OK");
  const id = (await s.job("save_design", { name: "5T", netlist, criteria: [{ metric: "dc_gain_db", min: 30 }, { metric: "gbw_hz", min: 1e12 }],
    conditions: [{ temp_c: 27 }, { temp_c: 85 }] }, 200000)).models[0].id;
  assert.equal((await s.job("check_design", { design: id }, 200000)).data.verdict, "FAIL");
  const [checked] = await s.stored("check");
  const gain = checked.value.criteria.find((c) => c.metric === "dc_gain_db"), column = checked.value.criteria.indexOf(gain);
  assert.equal(gain.worst_value, Math.min(...checked.value.evidence.map((e) => e.values[column])), "the engine's worst reading is the lowest of a minimum criterion");
  assert.equal(checked.value.evidence[gain.worst_condition].values[column], gain.worst_value);
  assert.deepEqual([checked.value.effective_analysis.tran_edge_check, checked.value.effective_analysis.conditions.map((c) => c.temp_c)], ["v3", [27, 85]]);
  assert.equal((await s.run("show_result", { design: id }, { newCanvas: {} })).data.stale, false);
  const [design] = await s.stored("design");
  const first = JSON.parse(design.value.ir_json).components.find((c) => c.params.w);
  const out = await s.job("size_search", { design: id, variables: [{ component: first.id, param: "w", min: first.params.w / 4, max: first.params.w * 4 }], max_evals: 3 }, 200000);
  assert.equal(out.data.state, "complete");
  const [search] = await s.stored("search");
  assert.match(search.value.best.circuit_ir_hash, /^sha256:/);
  assert.equal(search.value.history.length, 3);
  // A range too narrow to leave: the engine stops on the limit, and the answer says so.
  const narrow = await s.job("size_search", { design: id, variables: [{ component: first.id, param: "w", min: first.params.w * 0.999, max: first.params.w * 1.0000123456 }], max_evals: 12 }, 200000);
  assert.equal(narrow.data.at_bounds?.[0].bound, "max");
});

test("real SDK and SKY130: corners, matched sizes and the model's width limit", { skip: !(real && process.env.PAVANE_SKY130_LIB) && "also set PAVANE_SKY130_LIB to the SKY130 entry file", timeout: 600000 }, async (t) => {
  const s = await realEngine(t);
  const netlist = [".subckt ota INP INM OUT VDD VSS", "X1 MIRR INP TAIL VSS sky130_fd_pr__nfet_01v8 w=20 l=0.5", "X2 OUT INM TAIL VSS sky130_fd_pr__nfet_01v8 w=20 l=0.5",
    "X3 MIRR MIRR VDD VDD sky130_fd_pr__pfet_01v8 w=10 l=0.5", "X4 OUT MIRR VDD VDD sky130_fd_pr__pfet_01v8 w=10 l=0.5", "I1 TAIL VSS DC 20u", ".ends"].join("\n");
  const supplies = [{ net: "VDD", volts: 0.9 }, { net: "VSS", volts: -0.9 }];
  const conditions = [{ process_corner: "tt", temp_c: 27 }, { process_corner: "ss", temp_c: 85 }];
  const id = (await s.job("save_design", { name: "sky", netlist, supplies, conditions, criteria: [{ metric: "gbw_hz", min: 1e12 }] }, 300000)).models[0].id;
  await s.job("check_design", { design: id }, 300000);
  assert.deepEqual((await s.stored("check"))[0].value.effective_analysis.conditions.map((c) => c.process_corner), ["tt", "ss"]);
  const parts = JSON.parse((await s.stored("design"))[0].value.ir_json).components.filter((c) => c.params.w);
  // Start the pair on the model's 100 um limit, so that whatever the search does not improve stays there.
  const wide = (await s.job("save_design", { name: "wide", netlist: netlist.replaceAll("w=20", "w=100"), supplies, conditions, criteria: [{ metric: "dc_gain_db", min: 300 }] }, 300000)).models[0].id;
  const out = await s.job("size_search", { design: wide, variables: [{ component: parts[0].id, match: [parts[1].id], param: "w", min: 99.999e-6, max: 500e-6 }], max_evals: 6 }, 300000);
  assert.deepEqual(out.data.at_bounds, [{ component: parts[0].id, match: [parts[1].id], param: "w", bound: "max", value: 1e-4, model_limit: true }]);
  assert.deepEqual(out.data.model_limits.map((l) => [l.component, l.max]), [[parts[0].id, 1e-4]]);
  assert.equal((await s.stored("search"))[0].value.strategy, "joint");
  const refused = (await s.run("simulate_netlist", { netlist: netlist.replace("w=20", "w=200"), supplies })).data;
  assert.equal(refused.status, "INVALID_INPUT");
  assert.deepEqual([refused.diagnostics[0].code, refused.diagnostics[0].path], ["MODEL_GEOMETRY", "components[0].params.w"]);
});

test("the summary of readings that did not converge counts the conditions", () => {
  const evidence = [{ converged: false, instrument_failure: null }, { converged: true, instrument_failure: null }];
  assert.match(convergenceWarning(evidence), /1 of 2 condition/);
  assert.equal(convergenceWarning([{ converged: true }]), "");
  assert.equal(convergenceWarning(undefined), "");
});
