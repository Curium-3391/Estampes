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
