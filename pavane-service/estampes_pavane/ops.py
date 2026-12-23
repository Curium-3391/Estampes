"""The only place that calls the Pavane SDK. A request carries `circuit-ir/1`,
or netlist text that the SDK's allow-list parser turns into it; never a path.
The SDK builds what ngspice runs and inserts only registered models."""
import hashlib
from functools import lru_cache
from pathlib import Path

from .limits import PavaneError

CIRCUIT = {"ir", "netlist", "subckt", "portMap", "supplies"}
FIELDS = {
    "simulate": (set(), {"analysis"}),
    "check": ({"spec"}, {"analysis"}),
    "search": ({"spec", "variables"}, {"analysis", "seed", "maxEvals", "step"}),
}


def validate_params(method, params):
    """Shape only; the SDK validates the circuit, the spec and the budget."""
    if not isinstance(params, dict):
        raise PavaneError("bad_request", "params must be an object")
    required, optional = FIELDS[method]
    missing = sorted(required - set(params))
    unknown = sorted(set(params) - required - optional - CIRCUIT - {"timeoutMs"})
    if missing:
        raise PavaneError("bad_request", "missing %s" % ", ".join(missing))
    if unknown:
        raise PavaneError("bad_request", "unknown field %s" % ", ".join(k[:32] for k in unknown[:8]))
    if ("ir" in params) == ("netlist" in params):
        raise PavaneError("bad_request", "send either ir or netlist")
    if "ir" in params and set(params) & {"subckt", "portMap", "supplies"}:
        raise PavaneError("bad_request", "subckt, portMap and supplies go with netlist")
    for name, kind in (("netlist", str), ("subckt", str), ("portMap", dict), ("supplies", dict)):
        if name in params and not isinstance(params[name], kind):
            raise PavaneError("bad_request", "%s has the wrong type" % name)
    for key, value in list(params.get("portMap", {}).items()):
        if not isinstance(value, str):
            raise PavaneError("bad_request", "portMap values must be strings")
    for value in params.get("supplies", {}).values():
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise PavaneError("bad_request", "supplies values must be numbers")
    for name in ("seed", "maxEvals", "timeoutMs"):
        if name in params and (isinstance(params[name], bool) or not isinstance(params[name], int)):
            raise PavaneError("bad_request", name + " must be an integer")
    if "step" in params and (isinstance(params["step"], bool) or not isinstance(params["step"], (int, float))):
        raise PavaneError("bad_request", "step must be a number")


@lru_cache(maxsize=1)
def engine_info():
    """SDK and ngspice versions, registered model hashes, and a hash of the
    installed SDK sources so a result can be traced to exact code."""
    try:
        import pavane_sdk
        from pavane_sdk import api
        from pavane_sdk.models.registry import ModelRegistry
    except Exception as exc:
        raise PavaneError("engine_unavailable", "the Pavane SDK cannot be imported (%s)" % type(exc).__name__)
    root = Path(pavane_sdk.__file__).parent
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            digest.update(str(path.relative_to(root)).encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    try:
        models = ModelRegistry.from_env().describe()
    except Exception as exc:  # a configured model that is missing or changed
        raise PavaneError("engine_unavailable", "a configured device model was refused (%s)" % type(exc).__name__)
    return {
        "sdkVersion": api.SDK_VERSION,
        "sdkHash": "sha256:" + digest.hexdigest(),
        "ngspiceVersion": api.ngspice_version(),
        "models": models,
    }


def import_netlist(params):
    """netlist text -> (ir, warnings, None) or (None, None, refusal)."""
    from pavane_sdk.netlist.parse import NetlistImportError, parse_netlist, to_circuit_ir

    def rows(diagnostics):
        return [{"line": d.line, "code": d.code, "message": d.message[:300]} for d in diagnostics[:50]]

    try:
        parsed = parse_netlist(params["netlist"], subckt=params.get("subckt"))
        ir, warnings = to_circuit_ir(parsed, port_map=params.get("portMap"), supplies=params.get("supplies"))
    except NetlistImportError as exc:
        return None, None, {"status": "INVALID_INPUT", "verdict": "INVALID_INPUT",
                            "diagnostics": rows(exc.diagnostics), "independently_verified": False}
    return ir, rows(warnings), None


def run(method, params, wall_s, cancelled, progress):
    if "netlist" not in params:
        return measure(method, params["ir"], params, wall_s, cancelled, progress)
    ir, warnings, refusal = import_netlist(params)
    if refusal:
        return refusal
    # Say what was actually simulated.
    return dict(measure(method, ir, params, wall_s, cancelled, progress), ir=ir, importWarnings=warnings)


def measure(method, ir, params, wall_s, cancelled, progress):
    from pavane_sdk import api

    analysis = params.get("analysis")
    if method == "simulate":
        return api.simulate(ir, analysis)
    if method == "check":
        return api.check_design(ir, params["spec"], analysis)
    return api.size_search(
        ir, params["spec"], params["variables"], analysis=analysis,
        seed=params.get("seed", 0), max_evals=params.get("maxEvals", 40), step=params.get("step", 0.25),
        wall_s=wall_s, cancelled=cancelled, progress=progress,
    )
