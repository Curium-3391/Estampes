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
