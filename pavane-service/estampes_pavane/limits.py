"""Hard limits. Each can be changed with an ESTAMPES_PAVANE_* environment
variable, but never past the range given here."""
import os


def _env(name, default, lo, hi):
    try:
        value = int(os.environ.get("ESTAMPES_PAVANE_" + name, default))
    except ValueError:
        value = default
    return max(lo, min(hi, value))


class Limits:
    def __init__(self):
        self.workers = _env("WORKERS", 2, 1, 8)
        self.queue = _env("QUEUE", 8, 0, 64)
        self.max_request_bytes = _env("MAX_REQUEST_BYTES", 256 * 1024, 4096, 1024 * 1024)
        self.max_reply_bytes = _env("MAX_REPLY_BYTES", 1024 * 1024, 4096, 4 * 1024 * 1024)
        # Per request, all ngspice runs included.
        self.check_timeout_ms = _env("CHECK_TIMEOUT_MS", 120_000, 500, 600_000)
        self.search_timeout_ms = _env("SEARCH_TIMEOUT_MS", 600_000, 500, 1_800_000)
        # After a search is asked to stop, how long it may take to hand back
        # what it has before the whole process group is killed.
        self.cancel_grace_ms = _env("CANCEL_GRACE_MS", 30_000, 100, 120_000)
        self.memory_mb = _env("MEMORY_MB", 1024, 256, 4096)
        self.max_file_mb = _env("MAX_FILE_MB", 32, 1, 256)


class PavaneError(Exception):
    """A typed failure. code: bad_request, unsupported, timeout, cancelled,
    resource_limit, engine_unavailable, internal."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message
