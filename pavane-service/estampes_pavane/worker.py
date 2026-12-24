"""One request in a forked child that leads its own process group, so the
parent can kill it together with every ngspice it started. The child writes
JSON lines to the pipe: progress lines, then one final line."""
import json
import os
import resource
import signal
import time

from . import ops
from .limits import PavaneError


def apply_limits(limits, timeout_ms):
    cpu = int(timeout_ms / 1000) + 5
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
    # ngspice writes its input and measurements to /tmp, so files are bounded
    # rather than forbidden.
    size = limits.max_file_mb * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
    for what, value in ((resource.RLIMIT_AS, limits.memory_mb * 1024 * 1024), (resource.RLIMIT_CORE, 0)):
        try:
            resource.setrlimit(what, (value, value))
        except (ValueError, OSError):
            pass


def child_main(fd, method, params, limits, timeout_ms):
    """Never returns."""
    code = 0
    try:
        os.setsid()
        # Keep nothing of the parent's but the pipe: not the listening socket,
        # not other clients' connections, not the event loop's wake-up pipe.
        signal.set_wakeup_fd(-1)
        os.closerange(3, fd)
        os.closerange(fd + 1, os.sysconf("SC_OPEN_MAX"))
        stop = []
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        signal.signal(signal.SIGUSR1, lambda *_: stop.append(True))
        signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGUSR1})
        out_file = os.fdopen(fd, "w", encoding="utf-8")

        def send(obj):
            text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
            if len(text.encode("utf-8")) > limits.max_reply_bytes:
                text = json.dumps({"ok": False, "error": {"code": "resource_limit", "message": "the result is too large"}})
            out_file.write(text + "\n")
            out_file.flush()

        try:
            apply_limits(limits, timeout_ms)
            # A search stops by itself before the deadline and keeps its best.
            wall_s = max(0.1, (timeout_ms - min(limits.cancel_grace_ms, timeout_ms // 4)) / 1000)
            started = time.monotonic()
            result = ops.run(method, params, wall_s, lambda: bool(stop),
                             lambda p: send({"progress": dict(p, elapsed_s=round(time.monotonic() - started, 1))}))
            send({"ok": True, "result": result})
        except PavaneError as e:
            send({"ok": False, "error": {"code": e.code, "message": e.message}})
        except MemoryError:
            send({"ok": False, "error": {"code": "resource_limit", "message": "the request needs too much memory"}})
        except Exception:  # never leak a traceback or a path to the client
            send({"ok": False, "error": {"code": "internal", "message": "the engine failed on this input"}})
        out_file.close()
    except BaseException:
        code = 1
    finally:
        os._exit(code)
