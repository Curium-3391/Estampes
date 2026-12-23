// #86 F1-3: running a Flow. One `router.execute` per node, in dependency order, so every node keeps the router's checks (the module is enabled, its
// permissions, input validation, the declared outputSchema, audit). The runner keeps nothing itself: it is given the flow and the per-node results
// of earlier runs (`state`) and returns the new state, so whoever stores a flow decides where that lives.
//
// A node's result is kept with the hash of exactly what it was computed from (module version, capability, literal and fed inputs). A node is fresh
// when that hash still matches what its inputs are now, so a run only recomputes what changed, and a node whose new result is identical to its old
// one does not make the nodes after it recompute (early cutoff). A node that fails leaves the nodes that need it blocked, not wrong.
import { createHash } from "node:crypto";
import { validateFlow, describeNode, portPath, valueAt } from "./graph.js";

const stable = (v) => Array.isArray(v) ? "[" + v.map(stable).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}" : JSON.stringify(v ?? null);
const sha = (v) => createHash("sha256").update(stable(v)).digest("hex");
const short = (e) => String(e?.message ?? e).slice(0, 300);

export const emptyState = () => ({ nodes: {} });

// A kept result is good for these inputs when it has data and was computed from exactly them. A node that was blocked or failed keeps its last good
// data and its hash, so going back to inputs it already has an answer for needs no run.
const holds = (kept, hash) => kept?.data !== undefined && kept.inputsHash === hash;
const lastGood = (kept) => (kept?.data !== undefined ? { data: kept.data, revision: kept.revision, inputsHash: kept.inputsHash, at: kept.at } : {});

// What a node would be computed from now, or the reason it cannot be computed yet.
function inputsOf(flow, node, results) {
  const inputs = structuredClone(node.params ?? {}), missing = [];
  for (const e of flow.edges) {
    if (e.to.node !== node.id) continue;
    const up = results[e.from.node];
    if (!up || up.status !== "fresh") return { blockedBy: e.from.node };
    // An optional output the upstream result does not have: the input stays unset, and the run says so instead of silently using a default.
    const value = valueAt(up.data, portPath(e.from.port)), into = portPath(e.to.port);
    if (value === undefined) missing.push(e.from.node + "." + e.from.port);
    else valueAt(inputs, into.slice(0, -1))[into[into.length - 1]] = value;
  }
  return { inputs, missing };
}
const hashOf = (registry, node, inputs) => sha({ module: node.module, version: registry.get(node.module)?.manifest.version ?? null, capability: node.capability, inputs, ...(node.canvas ? { canvas: node.canvas } : {}) });
// A new result. An identical one keeps its revision: what depends on it sees no change.
function computed(kept, inputsHash, data, now) {
  const same = kept?.data !== undefined && stable(kept.data) === stable(data);
  return { revision: same ? kept.revision : (kept?.revision ?? 0) + 1, inputsHash, data, at: same ? kept.at : now() };
}
// What a drawing step keeps between runs, whatever its state: the document it draws on and the objects it made there.
const drawn = (kept) => (kept?.canvas ? { canvas: kept.canvas, objects: kept.objects ?? [] } : {});

// A step whose capability is a background job keeps the job ({ job, jobHash: the inputs it was started with }). While it works the step is `running`
// and what needs it waits; the run after it finished takes its result. The same inputs never start a second job while one is working.
function settle(router, kept) {
  if (!kept?.job) return { kept };
  const job = router.jobs?.get(kept.job) ?? null;
  if (job?.status === "running") return { running: true, kept };
  const { job: id, jobHash, status, ...rest } = kept;
  // What the job drew is the step's own, whether or not its result is still wanted.
  if (job?.status === "done" && job.canvas) {
    const gone = new Set(job.deleted ?? []), before = rest.canvas === job.canvas ? rest.objects ?? [] : [];
    rest.canvas = job.canvas;
    rest.objects = [...new Set([...before.filter((o) => !gone.has(o)), ...(job.created ?? [])])];
    // Data computed for other inputs no longer matches what is drawn.
    if (rest.inputsHash !== jobHash) delete rest.inputsHash;
  }
  return { kept: { status: "stale", ...rest }, finished: job ? { ...job, jobHash } : null };
}

// What a run would do, without running anything: per node `fresh` (its result still matches its inputs), `stale` (it would be recomputed),
// `running` (its background job is still working, when `jobs` can tell) or `blocked` (an upstream node has no good result). Reading it costs nothing
// and runs no module.
export function plan(flow, registry, state = emptyState(), { job = () => null } = {}) {
  const checked = validateFlow(flow, registry);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const view = {}, out = {};
  for (const id of checked.order) {
    const node = flow.nodes.find((n) => n.id === id), got = inputsOf(flow, node, view);
    if (state.nodes[id]?.job && job(state.nodes[id].job)?.status === "running") { out[id] = { status: "running" }; view[id] = { status: "stale" }; continue; }
    if (got.blockedBy) {
      // Behind a node that has no good result: blocked if that node failed or is itself blocked, otherwise just waiting for it to be recomputed.
      const up = state.nodes[got.blockedBy], broken = out[got.blockedBy].status === "blocked" || (out[got.blockedBy].status === "stale" && !out[got.blockedBy].pending && up?.status === "error");
      out[id] = broken ? { status: "blocked", by: got.blockedBy } : { status: "stale", pending: got.blockedBy };
      view[id] = { status: "stale" }; continue;
    }
    const kept = state.nodes[id];
    const same = !got.missing.length && holds(kept, hashOf(registry, node, got.inputs));
    out[id] = { status: same ? "fresh" : "stale" };
    view[id] = same ? kept : { status: "stale" };
  }
  return { ok: true, order: checked.order, nodes: out };
}

// Runs what is stale. `signal` (an AbortSignal) is checked between nodes: a cancelled run keeps every result it has already produced and
// reports the rest as `cancelled`. Returns { ok, state, ran, reused, failed, blocked, waiting, cancelled } (node ids); `waiting` are the steps whose
// background job is still working and those that need them, which a later run picks up.
export async function runFlow({ flow, router, registry, state = emptyState(), signal = null, now = () => new Date().toISOString() }) {
  const checked = validateFlow(flow, registry);
  if (!checked.ok) return { ok: false, errors: checked.errors, state };
  const next = { nodes: {} };
  for (const id of checked.order) if (state.nodes[id]) next.nodes[id] = state.nodes[id];
  const report = { ran: [], reused: [], failed: [], blocked: [], waiting: [], cancelled: [] };
  for (const [i, id] of checked.order.entries()) {
    if (signal?.aborted) { report.cancelled.push(...checked.order.slice(i)); break; }
    const node = flow.nodes.find((n) => n.id === id), got = inputsOf(flow, node, next.nodes);
    const settled = settle(router, next.nodes[id]), { finished } = settled;
    if (settled.kept) next.nodes[id] = settled.kept;
    if (settled.running) { report.waiting.push(id); continue; }
    if (got.blockedBy) {
      const waits = report.waiting.includes(got.blockedBy);
      // A finished job whose inputs cannot be compared yet is held until the steps before this one have their results again.
      const held = finished ? { job: finished.id, jobHash: finished.jobHash } : {};
      next.nodes[id] = { status: "blocked", by: got.blockedBy, ...held, ...drawn(next.nodes[id]), ...lastGood(next.nodes[id]) };
      (waits ? report.waiting : report.blocked).push(id); continue;
    }
    const inputsHash = hashOf(registry, node, got.inputs), kept = next.nodes[id];
    if (got.missing.length) {
      next.nodes[id] = { status: "error", code: "missing-input", message: "the result it is connected to has no " + got.missing.join(", "), ...drawn(kept), ...lastGood(kept) };
      report.failed.push(id); continue;
    }
    // A job that finished for the inputs the step has now is the step's result; one for other inputs is let go.
    if (finished && finished.jobHash === inputsHash) {
      if (finished.status !== "done") {
        next.nodes[id] = { status: "error", code: "job", message: short(finished.error ?? "the background job " + finished.status), ...drawn(kept), ...lastGood(kept) };
        report.failed.push(id); continue;
      }
      next.nodes[id] = { status: "fresh", ...computed(kept, inputsHash, finished.data ?? {}, now), ...drawn(kept) };
      report.ran.push(id); continue;
    }
    if (holds(kept, inputsHash)) { next.nodes[id] = { status: "fresh", ...drawn(kept), ...lastGood(kept) }; report.reused.push(id); continue; }
    try {
      // A step that draws keeps its document: the one it names, else the one it was given or made before, else a new one now.
      const target = describeNode(registry, node).target, draws = target !== "none", canvas = draws ? node.canvas ?? kept?.canvas : undefined;
      const replaces = draws && canvas === kept?.canvas ? kept?.objects : undefined;
      const run = await router.execute({ module: node.module, capability: node.capability, params: got.inputs, ...(canvas ? { canvas } : draws ? { newCanvas: {} } : {}), ...(replaces?.length ? { replaces } : {}) });
      if (run.job) {
        next.nodes[id] = { status: "running", job: run.job.id, jobHash: inputsHash, ...(draws ? { canvas: run.entry.imageId, objects: replaces ?? [] } : {}), ...lastGood(kept) };
        report.waiting.push(id); continue;
      }
      const gone = new Set(run.scene?.deleted ?? []), made = run.scene?.created ?? [];
      next.nodes[id] = { status: "fresh", ...computed(kept, inputsHash, run.data ?? {}, now),
        ...(draws ? { canvas: run.entry.imageId, // Every object of this step still on the canvas, so a later run can replace it (bounded by what a canvas holds).
          objects: [...(replaces ?? []).filter((o) => !gone.has(o)), ...made].filter((o) => run.entry.objects?.has(o) ?? true) } : {}) };
      report.ran.push(id);
    } catch (error) {
      next.nodes[id] = { status: "error", code: error?.code ?? "run", message: short(error), ...drawn(kept), ...lastGood(kept) };
      report.failed.push(id);
    }
  }
  return { ok: report.failed.length === 0 && report.cancelled.length === 0, state: next, ...report };
}
