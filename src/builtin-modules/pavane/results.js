// How a stored Pavane result is read, shared by the engine module and the explorer. Hashes are only compared, never computed here.

// Whether a result was made for something else than what the design is now.
export function isStale(design, result) {
  const b = result.binding;
  if (!b) return result.design_revision !== design.design.revision;
  return b.circuit_ir_hash !== design.value.circuit_ir_hash || b.analysis_config_hash !== design.value.analysis_config_hash
    || (b.constraint_set_hash !== null && b.constraint_set_hash !== design.value.constraint_set_hash);
}

export const shown = (v) => (v === null || v === undefined ? "—" : String(Number(v.toPrecision(4))));
export const range = (c) => (c.min === null ? "≤ " + shown(c.max) : c.max === null ? "≥ " + shown(c.min) : shown(c.min) + " … " + shown(c.max));

// Which device models a stored result was simulated with.
export const modelName = (id) => (id === "level1" ? "Level-1" : id === "sky130" ? "SKY130" : String(id));

// The engine says per condition whether the simulation converged. A verdict can be PASS over readings that did not, so this is said wherever results are.
export const notConverged = (evidence) => (evidence ?? []).filter((e) => e.converged === false && !e.instrument_failure).length;
// Which measurement stages gave no reading, where the stored evidence says (results kept before SDK 16c2b10 do not).
export const failedStages = (evidence) => ["ac", "tran"].filter((stage) => (evidence ?? []).some((e) => e[stage + "_converged"] === false && !e.instrument_failure));
const STAGE_NAMES = { ac: "AC", tran: "transient" };
export const convergenceWarning = (evidence) => {
  const n = notConverged(evidence);
  if (!n) return "";
  const stages = failedStages(evidence).map((stage) => STAGE_NAMES[stage]).join(" and ");
  return "WARNING: " + n + " of " + evidence.length + " condition(s) did not converge (" + (stages || "converged=false") + "); readings and verdict are unconfirmed";
};

export const convergenceRows = (evidence, label = "收斂警告") => (notConverged(evidence)
  ? [{ label, value: evidence.length + " 個條件中有 " + notConverged(evidence) + " 個回報未收斂（"
    + (failedStages(evidence).map((stage) => (stage === "ac" ? "AC 段" : "暫態段")).join("、") || "converged=false") + "），讀值與判定尚未確認" }] : []);

const finite = (v) => (Number.isFinite(v) ? v : null);

// The variables whose best value sits on a bound, as the engine reports them, in the shape results are stored and answered in.
export const boundsOf = (rows) => (rows ?? []).slice(0, 32).map((h) => ({ component: h.component, ...(h.match?.length ? { match: h.match.map((m) => (typeof m === "string" ? m : m.component)) } : {}),
  param: h.param, bound: h.bound, value: h.value, ...(h.limit === "model" ? { model_limit: true } : {}) }));

// Searches stored before the engine reported bounds hold none; they are read as they were then. Nothing new is judged this way.
const onLimit = (v, limit) => Math.abs(v - limit) <= Math.abs(limit) * 1e-5;
export function boundsBefore({ variables, best, model_limits: modelLimits = [] }) {
  if (!best) return [];
  const components = JSON.parse(best.ir_json).components ?? [];
  return variables.flatMap((wanted) => {
    const limit = modelLimits.find((l) => l.component === wanted.component && l.param === wanted.param);
    const x = { ...wanted, min: limit?.min ?? wanted.min, max: limit?.max ?? wanted.max };
    const value = finite(components.find((c) => c.id === x.component)?.params?.[x.param]);
    if (value === null || x.min === x.max) return [];
    const bound = onLimit(value, x.max) ? "max" : onLimit(value, x.min) ? "min" : null;
    return bound ? boundsOf([{ component: x.component, match: x.match, param: x.param, bound, value, limit: limit?.[bound] === undefined ? "search" : "model" }]) : [];
  });
}
