// A read-only view of what the Pavane engine module stored: designs, checks and searches, read through ctx.shared (#389).
// It runs no engine, writes no model and computes no verdict or hash.
import { readFileSync } from "node:fs";
import { convergenceWarning, isStale, modelName, notConverged, range, shown, failedStages } from "../../pavane/results.js";

export const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));

const modelNote = (result) => (result.binding?.model_id ? "，" + modelName(result.binding.model_id) + " 模型" : "");
const cut = (s, n) => String(s ?? "").slice(0, n);
const convergenceRows = (evidence) => (notConverged(evidence)
  ? [{ label: "收斂警告", value: evidence.length + " 個條件中有 " + notConverged(evidence) + " 個回報未收斂（"
    + (failedStages(evidence).map((stage) => (stage === "ac" ? "AC 段" : "暫態段")).join("、") || "converged=false") + "），讀值與判定尚未確認" }] : []);
const shared = (ctx) => {
  if (!ctx.shared) throw new Error("the circuit engine's results cannot be read; enable org.estampes.pavane and approve this module in the Store");
  return ctx.shared;
};

// The design's last check or search, if any: there is one of each per design.
async function results(ctx, model) {
  const byDesign = new Map();
  for (const item of await shared(ctx).list(model)) {
    const value = (await shared(ctx).read(model, item.id)).value;
    byDesign.set(value.design_id, value);
  }
  return byDesign;
}
async function readDesign(ctx, id) {
  const design = await shared(ctx).read("design", id);
  return { design, value: design.value };
}

async function listDesigns(_p, ctx) {
  const checks = await results(ctx, "check"), searches = await results(ctx, "search");
  const designs = [];
  for (const item of (await shared(ctx).list("design")).slice(0, 16)) {
    const design = await readDesign(ctx, item.id);
    const check = checks.get(item.id), search = searches.get(item.id);
    designs.push({ design_id: item.id, name: design.value.name, verdict: check?.verdict ?? null, check_stale: !!check && isStale(design, check),
      ...(notConverged(check?.evidence) ? { not_converged: notConverged(check.evidence) } : {}),
      search_state: search?.state ?? null, search_stale: !!search && isStale(design, search) });
  }
  return { data: { designs }, summary: cut(designs.length ? designs.map((d) => d.name + ": " + (d.verdict ?? "not checked") + (d.check_stale ? " (out of date)" : "") + (d.not_converged ? " (" + d.not_converged + " condition(s) did not converge)" : "")).join("; ") : "no designs saved", 300) };
}

const condition = (c) => [c.process_corner, c.temp_c === null ? null : c.temp_c + " °C", c.vsupp_v === null ? null : "±" + c.vsupp_v + " V"].filter(Boolean).join(", ") || "預設";

async function showDesign(p, ctx) {
  const design = await readDesign(ctx, p.design);
  const check = (await results(ctx, "check")).get(p.design);
  const stale = !!check && isStale(design, check);
  const rows = [{ label: "設計", value: cut(design.value.name + "（" + design.value.candidate_id + "）", 240) },
    ...design.value.criteria.map((c) => ({ label: cut("規格 " + c.id, 40), value: cut(c.metric + " " + range(c), 240) }))];
  if (!check) rows.push({ label: "檢查", value: "尚未檢查" });
  else {
    rows.splice(1, 0, ...convergenceRows(check.evidence));
    rows.push({ label: "檢查", value: cut((stale ? "已過期：" : "") + check.verdict + "（" + check.reason + "）" + modelNote(check), 240) });
    // Readings are stored in the order of the criteria of the design they were made for.
    const metrics = check.criteria.length ? check.criteria.map((c) => c.metric) : design.value.criteria.map((c) => c.metric);
    for (const e of check.evidence) {
      rows.push({ label: cut(condition(check.conditions[e.condition] ?? {}), 40),
        value: cut(e.instrument_failure ? "量測失敗：" + e.instrument_failure : metrics.map((m, i) => m + " " + shown(e.values[i])).join("，"), 240) });
    }
  }
  const note = { label: "注意", value: "模擬結果，不是設計驗證" };
  const kept = rows.length > 23 ? [...rows.slice(0, 22), { label: "其餘", value: "還有 " + (rows.length - 22) + " 列沒有顯示" }] : rows;
  return { operations: [{ op: "object.create", type: "info-card", props: { title: "Pavane 量測", rows: [...kept, note] } }],
    method: "Pavane results stored for " + p.design, data: { design_id: p.design, stale }, summary: cut(design.value.name + ": " + (check ? check.verdict : "not checked") + (stale ? " (out of date)" : "") + (convergenceWarning(check?.evidence) ? "; " + convergenceWarning(check.evidence) : ""), 300) };
}

async function showHistory(p, ctx) {
  const design = await readDesign(ctx, p.design);
  const search = (await results(ctx, "search")).get(p.design);
  if (!search) throw new Error("this design has no size search yet");
  const points = [];
  let best = null;
  for (const h of search.history) {
    if (h.score !== null && (best === null || h.score > best)) best = h.score;
    if (best !== null) points.push([h.eval, best]);
  }
  if (!points.length) throw new Error("no evaluation of this search produced a score");
  const stale = isStale(design, search);
  // Its own axes, fitted to these points. A second set of axes over another plot cannot be read, so that canvas is left as it is.
  if (ctx.canvas?.objects?.some((o) => o.type === "axes-2d" || o.type === "plot-3d")) throw new Error("this canvas already has a plot; show the history on a new canvas (leave out canvas and pass newCanvas: {})");
  const span = (values) => { const lo = Math.min(...values), hi = Math.max(...values), pad = (hi - lo || 1) * 0.1; return [lo - pad, hi + pad]; };
  const operations = [
    { op: "object.create", ref: "axes", type: "axes-2d", props: { xRange: span(points.map((p) => p[0])), yRange: span(points.map((p) => p[1])), xLabel: "評估次數", yLabel: "最佳分數" } },
    { op: "object.create", type: "shape", label: cut((stale ? "已過期 " : "") + design.value.name + " 最佳分數（模擬）", 64),
      props: { kind: points.length > 1 ? "polyline" : "dots", space: "frame", frame: "$axes", points, style: { color: "blue" } } },
  ];
  return { operations, method: "best score so far per evaluation of the stored Pavane search", data: { design_id: p.design, stale, points: points.length },
    summary: cut(design.value.name + ": " + points.length + " point(s), best score " + shown(best) + (stale ? " (out of date)" : "") + "; a search score, not a verification", 300) };
}

const CAPABILITIES = { list_designs: listDesigns, show_design: showDesign, show_history: showHistory };

export async function run(capability, params, ctx) {
  const handler = CAPABILITIES[capability];
  if (!handler) throw new Error("unknown capability " + capability);
  return handler(params, ctx);
}
