// Pavane circuit engine: simulate, check and size analog circuits with the Pavane
// SDK, run by the separate pavane-service. This module builds typed requests,
// keeps designs and results as module models and draws an information card.
// It never simulates, judges or hashes anything itself: every verdict and every
// hash comes from the engine. A simulation result is not a design verification.
import { readFileSync } from "node:fs";
import { PavaneClientError, createPavaneClient } from "../../pavane/client.js";
import { convergenceWarning, isStale, modelName, notConverged, range, shown, failedStages } from "../../pavane/results.js";

export const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));

let deps = { client: null };
export const configure = (next) => { deps = { ...deps, ...next }; };
export const healthKey = "pavane";
export function init({ config }) { configure({ client: createPavaneClient({ socketPath: config.pavaneSocket }) }); }
export async function health() {
  // A server set up without the engine says nothing about it in /healthz.
  if (!deps.client) return undefined;
  try { const h = await deps.client.hello(); return { available: true, engine: { sdk: h.sdkVersion, sdkHash: h.sdkHash, ngspice: h.ngspiceVersion } }; }
  catch (error) { return { available: false, reason: error.message }; }
}

const SIMULATE_MS = 25000, CHECK_MS = 120000, SEARCH_MS = 600000;
const MEANING_CHECK = "simulation check under the listed conditions and models; not a design verification";
const MEANING_SEARCH = "search candidate; check it before treating it as a result";

const engine = () => {
  if (!deps.client) throw new Error("the circuit engine is not configured on this server (set ESTAMPES_PAVANE_SOCKET and use compose.pavane.yaml)");
  return deps.client;
};
const modelsOf = (ctx) => {
  if (!ctx.models) throw new Error("designs and results cannot be stored on this server (no model storage)");
  return ctx.models;
};

const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
const irText = (ir) => {
  const text = JSON.stringify(sortKeys(ir));
  if (text.length > 20000) throw new Error("this circuit is too large to store (" + text.length + " characters of circuit-ir/1; the limit is 20000)");
  return text;
};
const modelNote = (result) => (result.binding?.model_id ? "，" + modelName(result.binding.model_id) + " 模型" : "");
const cut = (s, n) => String(s ?? "").slice(0, n);
const convergenceRows = (evidence) => (notConverged(evidence)
  ? [{ label: "收斂警告", value: evidence.length + " 個條件中有 " + notConverged(evidence) + " 個回報未收斂（"
    + (failedStages(evidence).map((stage) => (stage === "ac" ? "AC 段" : "暫態段")).join("、") || "converged=false") + "），讀值與判定尚未確認" }] : []);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const present = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

const diagnosticsOf = (list) => (list ?? []).slice(0, 16).map((d) => ({ code: cut(d.code, 64), message: cut(d.message, 300), path: cut(d.path ?? (d.line !== undefined ? "line " + d.line : ""), 128) }));
const refusal = (result) => "the circuit engine refused the input: " + diagnosticsOf(result.diagnostics).map((d) => "[" + d.code + "] " + (d.path ? d.path + ": " : "") + d.message).join("; ").slice(0, 600);

// The circuit part of a request: netlist text (the SDK's allow-list parser reads it) or circuit-ir/1.
function circuitOf(p) {
  if ((p.netlist === undefined) === (p.ir_json === undefined)) throw new Error("give either netlist or ir_json");
  if (p.ir_json !== undefined) {
    if (p.subckt !== undefined || p.portMap || p.supplies) throw new Error("subckt, portMap and supplies go with netlist");
    let ir;
    try { ir = JSON.parse(p.ir_json); } catch { throw new Error("ir_json is not JSON"); }
    if (!ir || typeof ir !== "object" || Array.isArray(ir)) throw new Error("ir_json must be a circuit-ir/1 object");
    return { ir };
  }
  return { netlist: p.netlist, ...(p.subckt !== undefined ? { subckt: p.subckt } : {}),
    ...(p.portMap ? { portMap: Object.fromEntries(p.portMap.map((m) => [m.from, m.to])) } : {}),
    ...(p.supplies ? { supplies: Object.fromEntries(p.supplies.map((s) => [s.net, s.volts])) } : {}) };
}

const conditionRow = (c) => ({ process_corner: c?.process_corner ?? null, temp_c: c?.temp_c ?? null, vsupp_v: c?.vsupp_v ?? null });
// The slew bench used when none is named. It is sent with every request: SDK releases differ in their own default, and under "v1"
// any circuit slewing faster than that bench's 200 ns input ramp is reported as not converged.
const DEFAULT_TRAN_EDGE = "v3";
const analysisInput = (p) => ({ ...(p.conditions?.length ? { conditions: p.conditions } : {}), tran_edge_check: p.tran_edge_check ?? DEFAULT_TRAN_EDGE });
// The spec and analysis of a stored design, always built the same way, so the engine's hashes of them stay the same.
const specOf = (d) => ({ criteria: d.criteria.map(present) });
const analysisOf = (d) => ({ conditions: d.conditions.map(present), tran_edge_check: d.tran_edge_check });

// The two measurement stages apart. Absent when the SDK does not say.
const stagesOf = (e) => Object.fromEntries(["ac", "tran"].flatMap((stage) => (typeof e[stage + "_converged"] === "boolean"
  ? [[stage + "_converged", e[stage + "_converged"]], [stage + "_failure", e[stage + "_failure"] ? cut(e[stage + "_failure"], 64) : null]] : [])));

const bindingOf = (b) => {
  if (!b) return null;
  const { evidence_refs: _refs, ...rest } = b;
  return { ...rest, ngspice_version: cut(rest.ngspice_version, 128), instrument_version: cut(rest.instrument_version, 160) };
};

// ---- simulate ----------------------------------------------------------------
async function simulate(p, ctx) {
  const r = await engine().run("simulate", { ...circuitOf(p), analysis: analysisInput(p) }, { timeoutMs: SIMULATE_MS, signal: ctx.signal });
  const evidence = (r.evidence ?? []).slice(0, 60).map((e, i) => ({
    condition: i, converged: !!e.converged, ...stagesOf(e), instrument_failure: e.instrument_failure ? cut(e.instrument_failure, 64) : null,
    metrics: Object.entries(e.observations ?? {}).filter(([name, v]) => !name.startsWith("opa.") && num(v) !== null).slice(0, 32).map(([name, value]) => ({ name: cut(name, 96), value })),
  }));
  const status = r.status === "OK" || r.status === "SIM_ERROR" ? r.status : "INVALID_INPUT";
  const warned = convergenceWarning(evidence);
  const diagnostics = [...(warned ? [{ code: "NOT_CONVERGED", message: warned, path: "" }] : []), ...diagnosticsOf(r.diagnostics ?? r.importWarnings ?? r.warnings)].slice(0, 16);
  const data = { status, evidence, diagnostics, ...(r.binding ? { model_id: cut(r.binding.model_id, 64) } : {}), independently_verified: false };
  const first = evidence[0]?.metrics.map((m) => m.name + " " + Number(m.value.toPrecision(5))).join(", ");
  return { data, summary: cut(status === "INVALID_INPUT" ? refusal(r) : (warned ? warned + ". " : "") + "simulated " + evidence.length + " condition(s)" + (data.model_id ? " with the " + modelName(data.model_id) + " models" : "") + ", " + status + (first ? ": " + first : "") + " (not a verification)", 300) };
}

// ---- designs -----------------------------------------------------------------
async function findBy(models, name, match) {
  for (const item of await models.list(name)) {
    const instance = await models.read(name, item.id);
    if (match(instance.value)) return instance;
  }
  return null;
}
const change = (model, existing, value) => ({ models: [existing ? { id: existing.id, model, expectedRevision: existing.revision, value } : { ref: "$m1", model, value }] });

async function saveDesign(p, ctx) {
  const models = modelsOf(ctx);
  const criteria = p.criteria.map((c) => ({ id: c.id ?? c.metric, metric: c.metric, min: c.min ?? null, max: c.max ?? null }));
  const conditions = (p.conditions?.length ? p.conditions : [{}]).map(conditionRow);
  const tran_edge_check = p.tran_edge_check ?? DEFAULT_TRAN_EDGE;
  const draft = { criteria, conditions, tran_edge_check };
  const circuit = circuitOf(p);
  ctx.progress?.("checking the circuit and specification");
  // The engine's check is what names the circuit, the spec and the conditions by hash (and refuses bad input).
  const r = await engine().run("check", { ...circuit, spec: specOf(draft), analysis: analysisOf(draft) }, { timeoutMs: CHECK_MS, signal: ctx.signal });
  if (!r.binding) throw new Error(refusal(r));
  const value = { name: p.name, ir_json: irText(r.ir ?? circuit.ir), circuit_ir_hash: r.binding.circuit_ir_hash, candidate_id: r.binding.candidate_id,
    ...draft, constraint_set_hash: r.binding.constraint_set_hash, analysis_config_hash: r.binding.analysis_config_hash, status: "active", superseded_by: null };
  const existing = await findBy(models, "design", (v) => v.name === p.name);
  const data = { ...(existing ? { design_id: existing.id } : {}), created: !existing, candidate_id: value.candidate_id, circuit_ir_hash: value.circuit_ir_hash, diagnostics: diagnosticsOf(r.importWarnings) };
  return { ...change("design", existing, value), data, summary: cut((existing ? "replaced design " : "saved design ") + p.name + " (" + value.candidate_id + ")", 300) };
}

async function readDesign(ctx, id) {
  const design = await modelsOf(ctx).read("design", id);
  return { design, value: design.value, ir: JSON.parse(design.value.ir_json) };
}

// ---- check -------------------------------------------------------------------
const violation = (c, v) => Math.max(c.min === null ? -Infinity : c.min - v, c.max === null ? -Infinity : v - c.max);

export function checkValue(design, r) {
  const records = r.evidence ?? [];
  const criteria = (r.criteria ?? []).slice(0, 16).map((row) => {
    const bounds = { min: num(row.min), max: num(row.max) };
    // Over several conditions the engine gives one reading per evidence id: the one furthest past (or nearest) its limit is the worst.
    const readings = row.measured && typeof row.measured === "object"
      ? Object.entries(row.measured).map(([id, v]) => ({ v: num(v), condition: records.findIndex((e) => e.id === id) }))
      : [{ v: num(row.measured), condition: records.length === 1 ? 0 : -1 }];
    const worst = readings.filter((x) => x.v !== null).sort((a, b) => violation(bounds, b.v) - violation(bounds, a.v))[0];
    return { id: cut(row.id, 64), metric: cut(row.metric, 64), ...bounds, status: row.status,
      worst_value: worst?.v ?? null, worst_condition: worst && worst.condition >= 0 ? worst.condition : null };
  });
  const columns = criteria.length ? criteria.map((c) => c.metric) : design.value.criteria.map((c) => c.metric);
  return {
    design_id: design.design.id, design_revision: design.design.revision, verdict: r.verdict, reason: cut(r.reason ?? r.verdict, 64), binding: bindingOf(r.binding),
    axioms: (r.axioms ?? []).slice(0, 16).map((a) => ({ id: cut(a.id, 64), severity: a.severity, status: a.status, note: cut(a.note, 300) })),
    criteria, conditions: design.value.conditions,
    evidence: records.slice(0, 60).map((e, i) => ({ id: cut(e.id, 200), condition: i, converged: !!e.converged, ...stagesOf(e), instrument_failure: e.instrument_failure ? cut(e.instrument_failure, 64) : null,
      values: columns.map((m) => num(e.observations?.[m])) })),
    diagnostics: diagnosticsOf(r.diagnostics ?? r.warnings), independently_verified: false,
  };
}

async function checkDesign(p, ctx) {
  const design = await readDesign(ctx, p.design);
  ctx.progress?.("simulating " + design.value.conditions.length + " condition(s)");
  const r = await engine().run("check", { ir: design.ir, spec: specOf(design.value), analysis: analysisOf(design.value) }, { timeoutMs: CHECK_MS, signal: ctx.signal });
  const value = checkValue(design, r);
  await readDesign(ctx, p.design); // deleted while simulating: nothing to store a result for
  const existing = await findBy(modelsOf(ctx), "check", (v) => v.design_id === design.design.id);
  // Designs saved before v3 became the default hold "v1", and keep it until they are saved again.
  // Only the transient stage depends on the bench.
  const oldBench = design.value.tran_edge_check === "v1" && value.evidence.some((e) => !e.converged && !e.instrument_failure && e.tran_converged !== true);
  const warned = convergenceWarning(value.evidence) + (oldBench ? "; this design uses slew bench v1, save it again with tran_edge_check v3" : "");
  return { ...change("check", existing, value),
    data: { design_id: value.design_id, verdict: value.verdict, reason: value.reason, independently_verified: false, meaning: cut(warned ? warned + ". Not a design verification" : MEANING_CHECK, 200) },
    summary: cut(design.value.name + ": " + value.verdict + " (" + value.reason + "); " + (warned ? warned + "; " : "") + "a simulation check, not a design verification", 300) };
}

// ---- search ------------------------------------------------------------------
const historyRow = (h) => ({ eval: h.eval, candidate_id: h.candidate_id, score: num(h.score), verdict: h.verdict, accepted: !!h.accepted });
const bestOf = (best, hash) => ({ candidate_id: best.candidate_id, circuit_ir_hash: hash, ir_json: irText(best.ir), score: num(best.score), verdict_at_search: best.verdict_at_search, eval: best.eval });

// Variables whose best value sits on the search's own min or max: the search could not look past it, so a wider range may do better.
// The engine rounds a tried value to six significant digits, so a limit with more digits is met to within that.
const onLimit = (v, limit) => Math.abs(v - limit) <= Math.abs(limit) * 1e-5;
export function atBounds(variables, best, modelLimits = []) {
  if (!best) return [];
  const components = JSON.parse(best.ir_json).components ?? [];
  return variables.flatMap((asked) => {
    // The range really searched: the device models may end before the one asked for.
    const limit = modelLimits.find((l) => l.component === asked.component && l.param === asked.param);
    const x = { ...asked, min: limit?.min ?? asked.min, max: limit?.max ?? asked.max };
    const value = num(components.find((c) => c.id === x.component)?.params?.[x.param]);
    // A range of one value is a fixed parameter, not a limit the user could have meant to search past.
    if (value === null || x.min === x.max) return [];
    const bound = onLimit(value, x.max) ? "max" : onLimit(value, x.min) ? "min" : null;
    return bound ? [{ component: x.component, ...(x.match?.length ? { match: x.match } : {}), param: x.param, bound, value, ...(limit?.[bound] === undefined ? {} : { model_limit: true }) }] : [];
  });
}
const listed = (items, text, n, rest) => items.slice(0, n).map(text).join(rest.sep) + (items.length > n ? rest.more(items.length - n) : "");
// Only a range the caller chose can be widened; where the device models end, it cannot.
const limitText = (hits) => {
  const named = (list) => listed(list, (h) => h.component + " " + h.param + " = " + shown(h.value) + " " + h.bound, 2, { sep: ", ", more: (k) => ", " + k + " more" });
  const own = hits.filter((h) => !h.model_limit), model = hits.filter((h) => h.model_limit);
  return [own.length ? "best is at a search limit (" + named(own) + "): widen the range and search again" : "",
    model.length ? "best is at a device model limit (" + named(model) + "): the models cover nothing beyond it" : ""].filter(Boolean).join("; ");
};
const limitRows = (hits) => [[false, "最佳解碰到搜尋邊界，建議放寬範圍再搜一次："], [true, "最佳解已到元件模型的尺寸極限，無法再放寬："]].flatMap(([model, text]) => {
  const list = hits.filter((h) => !!h.model_limit === model);
  return list.length ? [{ label: "範圍提醒", value: cut(text + listed(list, (h) =>
    [h.component, ...(h.match ?? [])].join("／") + " 的 " + h.param + " = " + shown(h.value) + "（" + (h.bound === "max" ? "上限" : "下限") + "）", 3, { sep: "；", more: (k) => "；另有 " + k + " 個" }), 240) }] : [];
});

async function sizeSearch(p, ctx) {
  const design = await readDesign(ctx, p.design);
  const existing = await findBy(modelsOf(ctx), "search", (v) => v.design_id === design.design.id);
  const maxEvals = p.max_evals ?? 40;
  // An engine from before matching reads `component` and drops `match` without a word, so ask first.
  const matches = p.variables.flatMap((v) => v.match ?? []);
  if (matches.length) {
    const features = (await engine().hello()).features ?? [];
    if (!features.includes("matched_variables") || (matches.some((m) => typeof m !== "string") && !features.includes("matched_ratios")))
      throw new Error("the circuit engine is too old for this matching; rebuild the pavane service, then search again");
  }
  const base = { design_id: design.design.id, design_revision: design.design.revision, max_evals: maxEvals, wall_s: SEARCH_MS / 1000,
    variables: p.variables, independently_verified: false };
  // What the engine would bind this search to, asked for first: a search stopped part-way has no final answer to take it from.
  const measured = await engine().run("simulate", { ir: design.ir, analysis: analysisOf(design.value) }, { timeoutMs: CHECK_MS, signal: ctx.signal });
  const startBinding = measured.binding ? { ...bindingOf(measured.binding), constraint_set_hash: design.value.constraint_set_hash, seed: p.seed ?? 0 } : null;
  const started = Date.now(), history = [];
  let best = null, limits = [];
  const limited = () => (limits.length ? { model_limits: limits } : {});
  // What is known so far, kept if the job is cancelled or runs out of time. An earlier best candidate is never traded for none.
  const earlierBest = !!existing?.value.best;
  const warning = (found) => { const hits = atBounds(p.variables, found, limits); return hits.length ? "; " + limitText(hits) : ""; };
  const onProgress = (step) => {
    if (step.model_limits) limits = step.model_limits;
    if (step.row) history.push(historyRow(step.row));
    if (step.best?.circuit_ir_hash) best = bestOf(step.best, step.best.circuit_ir_hash);
    ctx.progress?.("evaluation " + step.eval + " of " + step.max_evals + (num(step.best_score) === null ? "" : ", best score " + Number(step.best_score.toPrecision(3))));
    if (best || !earlierBest) ctx.checkpoint?.({ ...change("search", existing, { ...base, ...limited(), state: "partial", termination: "interrupted", evals: step.eval + 1,
      elapsed_s: Math.round((Date.now() - started) / 100) / 10, binding: startBinding, best, history: history.slice(-200), history_truncated: history.length > 200 || history.length < step.eval + 1,
      diagnostics: [] }), summary: cut(design.value.name + ": search stopped early after " + (step.eval + 1) + " evaluation(s)" + warning(best), 300) });
  };
  const r = await engine().run("search", { ir: design.ir, spec: specOf(design.value), analysis: analysisOf(design.value), variables: p.variables,
    maxEvals, seed: p.seed ?? 0, step: p.step ?? 0.25 }, { timeoutMs: SEARCH_MS, signal: ctx.signal, onProgress });
  // A refused request is an error with the engine's reasons, not a result; so is a run with no candidate when an earlier one has one.
  if (r.termination === "invalid_input" || r.status === "INVALID_INPUT" || !r.termination) throw new Error(refusal(r));
  if (!r.best && earlierBest) throw new Error("the search found no candidate (" + r.termination + "); the earlier result is kept");
  if (r.best) {
    // The full hash of the best circuit comes from the engine: from the search itself, or else from measuring that circuit once.
    let hash = r.best.circuit_ir_hash;
    if (!hash) hash = (await engine().run("simulate", { ir: r.best.ir, analysis: analysisOf({ ...design.value, conditions: design.value.conditions.slice(0, 1) }) }, { timeoutMs: SIMULATE_MS, signal: ctx.signal })).binding?.circuit_ir_hash;
    if (!hash) throw new Error("the circuit engine did not identify the best candidate");
    best = bestOf(r.best, hash);
  }
  await readDesign(ctx, p.design); // deleted while searching
  limits = r.model_limits ?? [];
  const state = r.termination === "max_evals" ? "complete" : r.best ? "partial" : "failed";
  const rows = (r.history ?? []).map(historyRow);
  const value = { ...base, ...limited(), state, termination: r.termination, evals: r.evals ?? 0, elapsed_s: num(r.elapsed_s) ?? 0, binding: bindingOf(r.binding), best: r.best ? best : null,
    history: rows.slice(-200), history_truncated: rows.length > 200, diagnostics: diagnosticsOf(r.diagnostics) };
  const hits = atBounds(p.variables, value.best, limits);
  return { ...change("search", existing, value),
    data: { design_id: value.design_id, state, termination: value.termination, evals: value.evals, best_verdict: value.best?.verdict_at_search ?? null,
      best_candidate_id: value.best?.candidate_id ?? null, independently_verified: false, meaning: MEANING_SEARCH, ...limited(),
      ...(hits.length ? { at_bounds: hits, advice: cut(limitText(hits), 300) } : {}) },
    summary: cut(design.value.name + ": search " + state + " (" + value.termination + "), " + value.evals + " evaluation(s)" + (value.best ? ", best " + value.best.candidate_id + " " + value.best.verdict_at_search : "") + "; not verified" + warning(value.best), 300) };
}

// ---- delete ------------------------------------------------------------------
// Two steps, so there is something to show the person first: without `confirm` nothing is written and the answer says what would go;
// with the code from that answer it goes. The code names the revisions, so anything saved since asks again. The server cannot tell
// whether the person really answered; the capability description and this text tell the assistant to ask.
async function deleteDesign(p, ctx) {
  const models = modelsOf(ctx);
  const design = await models.read("design", p.design);
  const designs = new Set((await models.list("design")).map((d) => d.id));
  const own = [], orphans = [];
  for (const model of ["check", "search"]) {
    for (const item of await models.list(model)) {
      const one = await models.read(model, item.id);
      // A result whose design is already gone (a job that outlived it) goes too.
      if (one.value.design_id === design.id) own.push({ ...one, model });
      else if (!designs.has(one.value.design_id)) orphans.push({ ...one, model });
    }
  }
  const all = [{ ...design, model: "design" }, ...own];
  const code = "delete-" + design.id.slice(3) + "-" + all.map((i) => i.revision).join(".");
  const what = { design_id: design.id, name: design.value.name, check_result: own.some((i) => i.model === "check"), search_result: own.some((i) => i.model === "search") };
  if (p.confirm !== code) {
    return { data: { ...what, deleted: false, confirm: code },
      summary: cut("NOT deleted. Ask the user whether to delete design " + design.value.name + (own.length ? " and its " + own.map((i) => i.model).join(" and ") + " result" : "") +
        "; it cannot be undone. Only after they agree, call delete_design again with confirm " + code, 300) };
  }
  return { models: [...all, ...orphans].slice(0, 8).map((i) => ({ id: i.id, model: i.model, expectedRevision: i.revision, delete: true })),
    data: { ...what, deleted: true }, summary: cut("deleted design " + design.value.name, 300) };
}

// ---- card --------------------------------------------------------------------
async function showResult(p, ctx) {
  const design = await readDesign(ctx, p.design);
  const models = modelsOf(ctx);
  const check = (await findBy(models, "check", (v) => v.design_id === design.design.id))?.value;
  const search = (await findBy(models, "search", (v) => v.design_id === design.design.id))?.value;
  const stale = [check, search].some((r) => r && isStale(design, r));
  const rows = [{ label: "設計", value: cut(design.value.name + "（" + design.value.candidate_id + "）", 240) }];
  if (!check) rows.push({ label: "檢查", value: "尚未檢查" });
  else {
    rows.push({ label: "檢查", value: cut((isStale(design, check) ? "已過期：" : "") + check.verdict + "（" + check.reason + "）" + modelNote(check), 240) });
    for (const c of check.criteria) rows.push({ label: cut(c.id, 40), value: cut(c.status + "：最差 " + shown(c.worst_value) + "，要求 " + range(c), 240) });
    for (const a of check.axioms.filter((x) => x.status === "FAIL" || x.status === "ERROR")) rows.push({ label: a.severity + " 規則", value: cut(a.id + (a.note ? "：" + a.note : ""), 240) });
  }
  if (search) rows.push({ label: "尺寸搜尋", value: cut((isStale(design, search) ? "已過期：" : "") + search.state + "（" + search.termination + "），" + search.evals + " 次" + (search.best ? "，最佳 " + search.best.candidate_id + " " + search.best.verdict_at_search : "") + modelNote(search), 240) });
  // Next to the design name, so a long list of criteria and rules cannot push it off the card.
  const hits = search && !isStale(design, search) ? atBounds(search.variables, search.best, search.model_limits) : [];
  rows.splice(1, 0, ...convergenceRows(check?.evidence), ...limitRows(hits));
  const note = { label: "注意", value: "模擬結果，不是設計驗證" };
  return { operations: [{ op: "object.create", type: "info-card", props: { title: "Pavane 電路結果", rows: [...rows.slice(0, 23), note] } }],
    method: "Pavane SDK results stored for " + design.design.id, data: { design_id: design.design.id, stale },
    summary: cut(design.value.name + ": " + (check ? check.verdict : "not checked") + (stale ? " (out of date)" : "") + (convergenceWarning(check?.evidence) ? "; " + convergenceWarning(check.evidence) : ""), 300) };
}

const CAPABILITIES = { simulate_netlist: simulate, save_design: saveDesign, check_design: checkDesign, size_search: sizeSearch, delete_design: deleteDesign, show_result: showResult };

export async function run(capability, params, ctx) {
  const handler = CAPABILITIES[capability];
  if (!handler) throw new Error("unknown capability " + capability);
  try { return await handler(params, ctx); }
  catch (error) {
    if (error instanceof PavaneClientError) throw new Error("circuit engine (" + error.code + "): " + error.message);
    throw error;
  }
}
