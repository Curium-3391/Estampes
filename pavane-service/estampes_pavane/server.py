"""Unix-socket server. Not a network service: its container has no network.

One forked worker per request; the parent enforces the deadline and cancel on
the worker's whole process group. A closed connection cancels its requests."""
import asyncio
import json
import os
import signal
import socket
import struct

from . import ops, protocol
from .limits import Limits, PavaneError
from .worker import child_main

SOCKET = os.environ.get("ESTAMPES_PAVANE_SOCKET", "/run/estampes-pavane/pavane.sock")
ALLOWED_UID = os.environ.get("ESTAMPES_PAVANE_ALLOWED_UID", "")
METHODS = ("hello", "health", "simulate", "check", "search", "cancel")


class Job:
    def __init__(self, method, owner):
        self.method = method
        self.owner = owner
        self.pid = None
        self.cancelled = asyncio.Event()


class Service:
    def __init__(self, limits=None):
        self.limits = limits or Limits()
        self.sem = asyncio.Semaphore(self.limits.workers)
        self.jobs = {}  # (connection, request id) -> Job

    def _find(self, request_id):
        return [j for (_, rid), j in self.jobs.items() if rid == request_id]

    def _stop(self, job):
        """Ask a search to hand back its partial result; kill anything else."""
        job.cancelled.set()
        if job.pid and job.method == "search":
            try:
                os.kill(job.pid, signal.SIGUSR1)
            except ProcessLookupError:
                pass

    async def _run_job(self, job, params, emit):
        if len(self.jobs) > self.limits.workers + self.limits.queue:
            raise PavaneError("resource_limit", "the engine is busy, try again in a moment")
        ceiling = self.limits.search_timeout_ms if job.method == "search" else self.limits.check_timeout_ms
        asked = params.pop("timeoutMs", ceiling)
        timeout_ms = max(500, min(asked, ceiling))
        async with self.sem:
            if job.cancelled.is_set():
                raise PavaneError("cancelled", "the request was cancelled")
            return await self._fork(job, params, timeout_ms, emit)

    async def _fork(self, job, params, timeout_ms, emit):
        read_fd, write_fd = os.pipe()
        # Held back over the fork: a cancel that arrives before the worker has
        # its handler stays pending instead of killing it.
        signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGUSR1})
        pid = os.fork()
        if pid == 0:  # child
            child_main(write_fd, job.method, params, self.limits, timeout_ms)
        signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGUSR1})
        os.close(write_fd)
        job.pid = pid
        loop = asyncio.get_running_loop()
        reader = asyncio.StreamReader(limit=self.limits.max_reply_bytes + 1024)
        transport, _ = await loop.connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), os.fdopen(read_fd, "rb", buffering=0))

        async def pump():
            while True:
                line = await reader.readline()
                if not line.endswith(b"\n"):
                    return None
                message = json.loads(line)
                if "progress" not in message:
                    return message
                await emit(message["progress"])

        async def on_cancel():
            await job.cancelled.wait()
            if job.method == "search":  # give it time to return what it has
                await asyncio.sleep(self.limits.cancel_grace_ms / 1000)

        work, stop = asyncio.create_task(pump()), asyncio.create_task(on_cancel())
        try:
            done, _ = await asyncio.wait({work, stop}, timeout=timeout_ms / 1000, return_when=asyncio.FIRST_COMPLETED)
            if work not in done:
                if job.cancelled.is_set():
                    raise PavaneError("cancelled", "the request was cancelled")
                raise PavaneError("timeout", "the request took longer than %.1f s and was stopped" % (timeout_ms / 1000))
            out = work.result()
        finally:
            work.cancel()
            stop.cancel()
            transport.close()
            self._kill(pid)
            job.pid = None
        if job.cancelled.is_set() and job.method != "search":
            raise PavaneError("cancelled", "the request was cancelled")
        if out is None:
            raise PavaneError("resource_limit", "the engine stopped without an answer (memory, CPU or file limit)")
        if not out.get("ok"):
            raise PavaneError(out["error"]["code"], out["error"]["message"])
        return out["result"]

    def _kill(self, pid):
        """SIGKILL the worker's process group (its ngspice runs), then reap it."""
        for kill in (os.killpg, os.kill):
            try:
                kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass

    async def handle(self, request, connection, emit):
        method, request_id = request.get("method"), request["id"]
        if method not in METHODS:
            raise PavaneError("unsupported", "unknown method")
        params = request.get("params", {})
        if not isinstance(params, dict):
            raise PavaneError("bad_request", "params must be an object")
        if method in ("hello", "health"):
            info = ops.engine_info()
            base = {"protocol": protocol.NAME, "running": len(self.jobs),
                    "sdkVersion": info["sdkVersion"], "ngspiceVersion": info["ngspiceVersion"]}
            if method == "health":
                if info["ngspiceVersion"] == "unavailable":
                    raise PavaneError("engine_unavailable", "ngspice is not installed")
                return base
            limits = self.limits
            return dict(base, **info, methods=list(METHODS), limits={
                "checkTimeoutMs": limits.check_timeout_ms, "searchTimeoutMs": limits.search_timeout_ms,
                "maxRequestBytes": limits.max_request_bytes, "maxReplyBytes": limits.max_reply_bytes,
                "workers": limits.workers, "queue": limits.queue})
        if method == "cancel":
            jobs = self._find(str(params.get("target", ""))[:64])
            for job in jobs:
                self._stop(job)
            return {"cancelled": bool(jobs)}
        ops.validate_params(method, params)
        key = (connection, request_id)
        if key in self.jobs:
            raise PavaneError("bad_request", "request id already in use")
        job = self.jobs[key] = Job(method, connection)
        try:
            return await self._run_job(job, dict(params), emit)
        finally:
            self.jobs.pop(key, None)

    async def client(self, reader, writer):
        if ALLOWED_UID and not self._peer_allowed(writer):
            writer.close()
            return
        connection, tasks = object(), set()

        async def send(message):
            try:
                writer.write(protocol.encode(message, self.limits.max_reply_bytes + 4096))
                await writer.drain()
            except (ConnectionError, PavaneError):
                pass

        async def one(request):
            rid = request["id"]
            try:
                if request.get("v") != protocol.VERSION:
                    raise PavaneError("unsupported", "unsupported protocol version")
                result = await self.handle(request, connection, lambda p: send({"v": 1, "id": rid, "progress": p}))
                await send({"v": 1, "id": rid, "ok": True, "result": result})
            except PavaneError as e:
                await send({"v": 1, "id": rid, "ok": False, "error": {"code": e.code, "message": e.message}})
            except Exception:
                await send({"v": 1, "id": rid, "ok": False, "error": {"code": "internal", "message": "the service failed on this request"}})

        try:
            while True:
                request = await protocol.read_frame(reader, self.limits.max_request_bytes)
                if not isinstance(request, dict) or not isinstance(request.get("id"), str) or not 0 < len(request["id"]) <= 64:
                    break
                task = asyncio.create_task(one(request))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
        except (asyncio.IncompleteReadError, ConnectionError, PavaneError, ValueError, RecursionError):
            pass
        finally:
            # Nobody is left to read the answers.
            for job in list(self.jobs.values()):
                if job.owner is connection:
                    job.cancelled.set()
                    if job.pid:
                        try:
                            os.killpg(job.pid, signal.SIGKILL)
                        except (ProcessLookupError, PermissionError):
                            pass
            writer.close()

    def _peer_allowed(self, writer):
        sock = writer.get_extra_info("socket")
        try:
            raw = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            uid = struct.unpack("3i", raw)[1]
        except OSError:
            return False
        return str(uid) == ALLOWED_UID or uid == 0


async def main():
    service = Service()
    os.makedirs(os.path.dirname(SOCKET), exist_ok=True)
    try:
        os.unlink(SOCKET)
    except FileNotFoundError:
        pass
    old = os.umask(0o177)
    server = await asyncio.start_unix_server(service.client, path=SOCKET)
    os.umask(old)
    os.chmod(SOCKET, 0o600)
    try:  # import the SDK once, so workers start fast and problems show in the log
        info = ops.engine_info()
        print("estampes-pavane listening on", SOCKET, "sdk", info["sdkVersion"], info["ngspiceVersion"], flush=True)
    except PavaneError as e:
        print("estampes-pavane listening on", SOCKET, "without an engine:", e.message, flush=True)
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    await stop.wait()
    server.close()


def run():
    asyncio.run(main())
