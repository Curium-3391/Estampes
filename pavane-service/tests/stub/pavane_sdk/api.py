import os
import subprocess
import time

SDK_VERSION = "stub"


def ngspice_version():
    return "ngspice-stub"


def _act(ir):
    do = ir.get("do")
    if do == "sleep":
        time.sleep(30)
    if do == "spawn":  # stands in for an ngspice run
        child = subprocess.Popen(["sleep", "30"])
        with open(ir["pidFile"], "w") as handle:
            handle.write(str(child.pid))
        child.wait()
    if do == "crash":
        os._exit(3)
    if do == "raise":
        raise RuntimeError("/secret/path")
    if do == "memory":
        bytearray(8 << 30)
    if do == "big":
        return {"blob": "x" * (8 << 20)}
    return {"echo": do}


def simulate(ir, analysis=None):
    return _act(ir)


def check_design(ir, spec, analysis=None):
    return _act(ir)


def size_search(ir, spec, variables, *, cancelled=None, progress=None, wall_s=1.0, max_evals=40, **_):
    started = time.monotonic()
    for n in range(max_evals):
        _act(ir)
        termination = "cancelled" if cancelled() else "wall_time" if time.monotonic() - started > wall_s else None
        if termination:
            return {"termination": termination, "partial": True, "evals": n}
        progress({"eval": n, "max_evals": max_evals})
        time.sleep(0.05)
    return {"termination": "max_evals", "partial": False, "evals": max_evals}
