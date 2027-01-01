"""Protocol, limits, timeout, cancel and crash behaviour with the stub SDK."""
import asyncio
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
STUB = os.path.join(HERE, "stub")
sys.path.insert(0, ROOT)
from estampes_pavane.ops import compact  # noqa: E402


class Conn:
    def __init__(self, reader, writer):
        self.r, self.w = reader, writer

    async def send(self, method, params=None, rid="1", v=1):
        body = json.dumps({"v": v, "id": rid, "method": method, "params": params or {}}).encode()
        self.w.write(struct.pack(">I", len(body)) + body)
        await self.w.drain()

    async def recv(self):
        n = struct.unpack(">I", await asyncio.wait_for(self.r.readexactly(4), 10))[0]
        return json.loads(await self.r.readexactly(n))

    async def call(self, method, params=None, rid="1", v=1):
        await self.send(method, params, rid, v)
        while True:
            message = await self.recv()
            if "ok" in message:
                return message


def read(path):
    with open(path) as handle:
        return handle.read()


def alive(pid):
    try:
        with open("/proc/%d/stat" % pid) as handle:
            return handle.read().split(") ")[1][0] != "Z"
    except FileNotFoundError:
        return False


@unittest.skipUnless(sys.platform == "linux", "the service runs in a Linux container")
class ServerTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.dir = tempfile.mkdtemp()
        self.sock = os.path.join(self.dir, "p.sock")
        env = dict(os.environ, ESTAMPES_PAVANE_SOCKET=self.sock, ESTAMPES_PAVANE_CHECK_TIMEOUT_MS="1500",
                   ESTAMPES_PAVANE_SEARCH_TIMEOUT_MS="8000", ESTAMPES_PAVANE_CANCEL_GRACE_MS="1000",
                   ESTAMPES_PAVANE_WORKERS="2", ESTAMPES_PAVANE_QUEUE="1", PYTHONPATH=os.pathsep.join([ROOT, STUB]))
        env.pop("ESTAMPES_PAVANE_ALLOWED_UID", None)
        self.proc = subprocess.Popen([sys.executable, "-m", "estampes_pavane"], env=env, stdout=subprocess.PIPE)
        await asyncio.wait_for(asyncio.to_thread(self.proc.stdout.readline), 15)
        self.c = await self.connect()

    async def connect(self):
        return Conn(*await asyncio.open_unix_connection(self.sock))

    async def asyncTearDown(self):
        self.c.w.close()
        self.proc.terminate()
        self.proc.wait(5)
        self.proc.stdout.close()

    async def code(self, *args, **kwargs):
        return (await self.c.call(*args, **kwargs))["error"]["code"]

    async def wait_for_pid(self, path):
        for _ in range(100):
            if os.path.exists(path) and read(path):
                return int(read(path))
            await asyncio.sleep(0.05)
        self.fail("the worker never started its child")

    async def test_hello_health_and_socket_mode(self):
        hello = (await self.c.call("hello"))["result"]
        self.assertEqual(hello["protocol"], "pavane-rpc/1")
        self.assertEqual(hello["sdkVersion"], "stub")
        self.assertTrue(hello["sdkHash"].startswith("sha256:"))
        self.assertEqual(hello["models"][0]["id"], "level1")
        self.assertTrue((await self.c.call("health"))["ok"])
        self.assertEqual(os.stat(self.sock).st_mode & 0o777, 0o600)

    async def test_refused_requests(self):
        self.assertEqual(await self.code("exec"), "unsupported")
        self.assertEqual(await self.code("hello", v=2), "unsupported")
        self.assertEqual(await self.code("check", {"ir": {}}), "bad_request")
        self.assertEqual(await self.code("simulate", {"ir": {}, "netlist": "x"}), "bad_request")
        self.assertEqual(await self.code("simulate", {}), "bad_request")
        self.assertEqual(await self.code("simulate", {"ir": {}, "portMap": {}}), "bad_request")
        self.assertEqual(await self.code("simulate", {"netlist": "x", "path": "/etc/passwd"}), "bad_request")
        self.assertEqual(await self.code("simulate", {"ir": {}, "timeoutMs": "soon"}), "bad_request")

    async def test_oversized_and_malformed_frames_close_the_connection_only(self):
        for frame in (struct.pack(">I", 1 << 30), struct.pack(">I", 3) + b"{{{", struct.pack(">I", 2) + b"[]",
                      struct.pack(">I", 7) + b"[NaN]  "):
            bad = await self.connect()
            bad.w.write(frame)
            await bad.w.drain()
            self.assertEqual(await asyncio.wait_for(bad.r.read(), 5), b"")
            bad.w.close()
        self.assertTrue((await self.c.call("health"))["ok"])

    async def test_failures_are_typed_and_leak_nothing(self):
        self.assertEqual(await self.code("simulate", {"ir": {"do": "crash"}}), "resource_limit")
        self.assertEqual(await self.code("simulate", {"ir": {"do": "memory"}}), "resource_limit")
        self.assertEqual(await self.code("simulate", {"ir": {"do": "big"}}), "resource_limit")
        reply = await self.c.call("simulate", {"ir": {"do": "raise"}})
        self.assertEqual(reply["error"]["code"], "internal")
        self.assertNotIn("secret", json.dumps(reply))
        self.assertTrue((await self.c.call("simulate", {"ir": {"do": "ok"}}))["ok"])

    async def test_timeout_kills_the_whole_process_group(self):
        pid_file = os.path.join(self.dir, "pid")
        self.assertEqual(await self.code("check", {"ir": {"do": "spawn", "pidFile": pid_file}, "spec": {}}), "timeout")
        pid = await self.wait_for_pid(pid_file)
        await asyncio.sleep(0.2)
        self.assertFalse(alive(pid))

    async def test_cancel_and_disconnect_kill_the_children(self):
        for how in ("cancel", "disconnect"):
            pid_file = os.path.join(self.dir, how)
            conn = await self.connect()
            await conn.send("check", {"ir": {"do": "spawn", "pidFile": pid_file}, "spec": {}}, rid=how)
            pid = await self.wait_for_pid(pid_file)
            if how == "cancel":
                self.assertTrue((await self.c.call("cancel", {"target": how}))["result"]["cancelled"])
                self.assertEqual((await conn.recv())["error"]["code"], "cancelled")
            conn.w.close()
            for _ in range(20):
                if not alive(pid):
                    break
                await asyncio.sleep(0.05)
            self.assertFalse(alive(pid), how)

    async def test_search_reports_progress_and_keeps_a_partial_result_on_cancel(self):
        params = {"ir": {}, "spec": {}, "variables": [], "maxEvals": 1000}
        await self.c.send("search", params, rid="s")
        self.assertEqual((await self.c.recv())["progress"]["eval"], 0)
        other = await self.connect()
        await other.call("cancel", {"target": "s"})
        other.w.close()
        while True:
            message = await self.c.recv()
            if "ok" in message:
                break
        self.assertEqual((message["result"]["termination"], message["result"]["partial"]), ("cancelled", True))

    async def test_search_stops_itself_before_the_deadline(self):
        params = {"ir": {}, "spec": {}, "variables": [], "maxEvals": 1000, "timeoutMs": 2000}
        reply = await self.c.call("search", params)
        self.assertEqual(reply["result"]["termination"], "wall_time")

    async def test_busy_is_refused(self):
        for n in range(3):
            await self.c.send("simulate", {"ir": {"do": "sleep"}}, rid=str(n))
        self.assertEqual((await self.c.call("simulate", {"ir": {}}, rid="x"))["error"]["code"], "resource_limit")




class CompactTest(unittest.TestCase):
    def test_history_rows_drop_their_per_evaluation_details(self):
        row = {"eval": 1, "candidate_id": "c", "score": 0.5, "verdict": "FAIL", "accepted": True, "stages": [{}], "moves": [{}]}
        self.assertEqual(sorted(compact(row)), ["accepted", "candidate_id", "eval", "score", "verdict"])


if __name__ == "__main__":
    unittest.main()
