"""The sizes SKY130 has models for. Outside them ngspice finds no model bin, so
a simulation would end with no readings and no reason, and a search would spend
evaluations on candidates that cannot be measured. The ranges are the SDK's own
(the ones its `check` judges by)."""
import math
from decimal import Decimal

KEYS = ("w", "l")


def _ranges(ir):
    """(component id, "w" or "l") -> (kind, min, max) in metres, for SKY130 transistors.
    Anything else that is wrong with the circuit is left for the SDK to say."""
    components = ir.get("components") if isinstance(ir, dict) else None
    found = [c for c in components if isinstance(c, dict) and c.get("model") == "sky130"
             and c.get("type") in ("nmos", "pmos")] if isinstance(components, list) else []
    if not found:
        return {}
    from pavane_sdk.opa.device_models import SKY130_GEOMETRY_UM

    out = {}
    for comp in found:
        for key in KEYS:
            limits = SKY130_GEOMETRY_UM.get((comp["type"], key + "_um"))
            if limits and isinstance(comp.get("id"), str):
                out[comp["id"], key] = (comp["type"], *(float(Decimal(repr(v)).scaleb(-6)) for v in limits))
    return out


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def outside(ir):
    """One diagnostic per transistor size that has no model."""
    ranges, rows = _ranges(ir), []
    if not ranges:
        return rows
    for comp in ir["components"]:
        if not isinstance(comp, dict) or not isinstance(comp.get("params"), dict):
            continue
        for key in KEYS:
            known, value = ranges.get((comp.get("id"), key)), comp["params"].get(key)
            if known and _number(value) and not known[1] <= value <= known[2]:
                rows.append({"code": "MODEL_GEOMETRY", "path": "%s.%s" % (comp["id"][:64], key), "severity": "error",
                             "message": "%s 的 %s = %g µm 超出 SKY130 %s 模型的範圍 %g..%g µm" % (
                                 comp["id"][:64], key.upper(), value * 1e6, comp["type"], known[1] * 1e6, known[2] * 1e6)})
    return rows


def _six(value, up):
    """Six significant digits (what the SDK rounds a tried value to), rounded inwards."""
    step = 10.0 ** (math.floor(math.log10(value)) - 5)
    units = value / step
    units = math.ceil(units - 1e-6) if up else math.floor(units + 1e-6)
    return float("%.6g" % (units * step))


def clamp(ir, variables):
    """Search variables with `min`/`max` pulled inside what the models cover (ratios of a
    matched group included), and a row for each one that changed. The circuit must already
    be inside the range."""
    ranges = _ranges(ir)
    if not ranges or not isinstance(variables, list):
        return variables, []
    clamped, rows = [], []
    for var in variables:
        clamped.append(var)
        try:
            param = var["param"]
            members = [(var["component"], 1.0)]
            for other in var.get("match") or []:
                members.append((other, 1.0) if isinstance(other, str) else (other["component"], float(other["ratio"])))
            low, high = float(var["min"]), float(var["max"])
            start = next(c for c in ir["components"] if c.get("id") == var["component"])["params"][param]
            known = [(ranges[cid, param], ratio) for cid, ratio in members if (cid, param) in ranges]
            floor = max(k[1] / ratio for k, ratio in known)
            ceiling = min(k[2] / ratio for k, ratio in known)
            if not (_number(start) and 0 < low <= high and 0 < floor <= ceiling):
                continue
        except (KeyError, TypeError, ValueError, ZeroDivisionError, StopIteration, AttributeError):
            continue  # malformed: the SDK says what is wrong
        change = {}
        # Never past the start value, which rounding could otherwise leave outside.
        if low < floor:
            change["min"] = min(_six(floor, True), max(start, floor))
        if high > ceiling:
            change["max"] = max(_six(ceiling, False), min(start, ceiling))
        if change and change.get("min", low) <= change.get("max", high):
            clamped[-1] = dict(var, **change)
            rows.append(dict({"component": var["component"], "param": param}, **change))
    return clamped, rows
