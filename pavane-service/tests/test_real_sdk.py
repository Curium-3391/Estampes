"""The same socket, the real SDK and a real ngspice. Skipped where either is
missing (the SDK is not on a package index; see ../README.md)."""
import asyncio
import importlib.util
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAVE = bool(shutil.which("ngspice")) and importlib.util.find_spec("pavane_sdk") is not None \
    and importlib.util.find_spec("pavane_sdk.api") is not None


NETLIST = """* five-transistor OTA
.subckt imported_ota INP INM OUT VDD VSS
Mu1_ml MIRR INP TAIL VSS NMOS_OTA W=80u L=0.35u
Mu1_mr OUT INM TAIL VSS NMOS_OTA W=80u L=0.35u
Mu2_mref MIRR MIRR VDD VDD PMOS_OTA W=10u L=0.35u
Mu2_mout OUT MIRR VDD VDD PMOS_OTA W=10u L=0.35u
Iu3_i TAIL VSS DC 10u
.ends
"""


def five_transistor_ota():
    def mos(cid, kind, d, g, s, b, w):
        return {"id": cid, "type": kind, "pins": {"d": d, "g": g, "s": s, "b": b}, "params": {"w": w, "l": 3.5e-7}, "model": "level1"}

    return {
        "schema": "circuit-ir/1",
        "components": [
            mos("m1", "nmos", "MIRR", "INP", "TAIL", "VSS", 8e-5),
            mos("m2", "nmos", "OUT", "INM", "TAIL", "VSS", 8e-5),
            mos("m3", "pmos", "MIRR", "MIRR", "VDD", "VDD", 1e-5),
            mos("m4", "pmos", "OUT", "MIRR", "VDD", "VDD", 1e-5),
            {"id": "i1", "type": "isource", "pins": {"p": "VSS", "n": "TAIL"}, "params": {"i": 1e-5}},
        ],
        "supplies": {"VDD": 2.0, "VSS": -2.0},
        "ports": {name: name for name in ("INP", "INM", "OUT", "VDD", "VSS")},
    }


@unittest.skipUnless(HAVE and sys.platform == "linux", "needs the Pavane SDK and ngspice")
class RealSdkTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        sock = os.path.join(tempfile.mkdtemp(), "p.sock")
        env = dict(os.environ, ESTAMPES_PAVANE_SOCKET=sock, PYTHONPATH=os.pathsep.join(filter(None, [ROOT, os.environ.get("PYTHONPATH")])))
        self.proc = subprocess.Popen([sys.executable, "-m", "estampes_pavane"], env=env, stdout=subprocess.PIPE)
        await asyncio.wait_for(asyncio.to_thread(self.proc.stdout.readline), 30)
        self.r, self.w = await asyncio.open_unix_connection(sock)

    async def asyncTearDown(self):
        self.w.close()
        self.proc.terminate()
        self.proc.wait(5)
        self.proc.stdout.close()

    async def call(self, method, params=None):
        body = json.dumps({"v": 1, "id": method, "method": method, "params": params or {}}).encode()
        self.w.write(struct.pack(">I", len(body)) + body)
        await self.w.drain()
        while True:
            n = struct.unpack(">I", await asyncio.wait_for(self.r.readexactly(4), 180))[0]
            message = json.loads(await self.r.readexactly(n))
            if "ok" in message:
                self.assertTrue(message["ok"], message)
                return message["result"]

    async def test_measure_check_and_search(self):
        hello = await self.call("hello")
        self.assertIn("ngspice", hello["ngspiceVersion"].lower())
        ir = five_transistor_ota()
        sim = await self.call("simulate", {"ir": ir})
        self.assertEqual(sim["status"], "OK")
        gain = sim["evidence"][0]["observations"]["dc_gain_db"]
        self.assertTrue(math.isfinite(gain))
        spec = {"criteria": [{"metric": "dc_gain_db", "min": gain - 3}]}
        self.assertEqual((await self.call("check", {"ir": ir, "spec": spec}))["verdict"], "PASS")
        spec = {"criteria": [{"metric": "dc_gain_db", "min": gain + 40}]}
        self.assertEqual((await self.call("check", {"ir": ir, "spec": spec}))["verdict"], "FAIL")
        result = await self.call("search", {"ir": ir, "spec": spec, "maxEvals": 3,
                                            "variables": [{"component": "m1", "param": "w", "min": 2e-5, "max": 1e-4}]})
        self.assertEqual((result["termination"], result["evals"]), ("max_evals", 3))
        self.assertFalse(result["independently_verified"])

    async def test_netlist_goes_through_the_allow_list_parser(self):
        ok = await self.call("simulate", {"netlist": NETLIST})
        self.assertEqual(ok["status"], "OK", ok)
        self.assertEqual(ok["ir"]["schema"], "circuit-ir/1")
        for line in (".include /etc/passwd", ".lib /etc/passwd tt", ".control", "V1 VDD 0 5"):
            refused = await self.call("simulate", {"netlist": NETLIST + line + "\n"})
            self.assertEqual(refused["status"], "INVALID_INPUT", line)
            self.assertNotIn("root:", json.dumps(refused))

    async def test_injected_names_and_unknown_models_are_refused(self):
        ir = five_transistor_ota()
        ir["components"][0]["pins"]["g"] = "INP\n.include /etc/passwd"
        self.assertEqual((await self.call("simulate", {"ir": ir}))["status"], "INVALID_INPUT")
        ir = five_transistor_ota()
        ir["components"][0]["model"] = "/etc/passwd"
        self.assertEqual((await self.call("simulate", {"ir": ir}))["status"], "INVALID_INPUT")


if __name__ == "__main__":
    unittest.main()
