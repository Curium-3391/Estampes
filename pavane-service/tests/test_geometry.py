"""Sizes SKY130 has no model for are refused with a reason, and a search stays inside them."""
import importlib.util
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
STUB = os.path.join(HERE, "stub")
sys.path.insert(0, os.path.dirname(HERE))

from estampes_pavane import geometry  # noqa: E402

# Without the SDK the stub's table stands in, only while these tests run: the
# other test files ask which SDK can be imported.
added = []


def setUpModule():
    if importlib.util.find_spec("pavane_sdk") is None:
        sys.path.insert(0, STUB)
        added.append(STUB)


def tearDownModule():
    if added:
        sys.path.remove(added.pop())
        for name in [n for n in sys.modules if n.split(".")[0] == "pavane_sdk"]:
            del sys.modules[name]


def mos(cid, kind="nmos", w=8e-5, model="sky130"):
    return {"id": cid, "type": kind, "model": model, "params": {"w": w, "l": 5e-7}}


class GeometryTest(unittest.TestCase):
    def test_sizes_outside_the_models_are_named(self):
        ir = {"components": [mos("m1", w=3.2e-4), mos("m2", "pmos", w=4e-7), mos("m3", w=1e-4)]}
        rows = geometry.outside(ir)
        self.assertEqual([r["path"] for r in rows], ["m1.w", "m2.w"])
        self.assertIn("320", rows[0]["message"])
        self.assertEqual(geometry.outside({"components": [mos("m1", w=3.2e-4, model="level1")]}), [])
        self.assertEqual(geometry.outside({"components": "nonsense"}), [])

    def test_search_bounds_are_pulled_inside_the_models(self):
        ir = {"components": [mos("m1", w=2e-5), mos("m2", w=6e-5)]}
        asked = [{"component": "m1", "param": "w", "min": 1e-7, "max": 1e-3}]
        clamped, rows = geometry.clamp(ir, asked)
        self.assertEqual((clamped[0]["min"], clamped[0]["max"]), (3.6e-7, 1e-4))
        self.assertEqual(rows, [{"component": "m1", "param": "w", "min": 3.6e-7, "max": 1e-4}])
        self.assertEqual(asked[0]["max"], 1e-3, "the request itself is not changed")

    def test_a_matched_ratio_keeps_every_member_inside(self):
        ir = {"components": [mos("m1", w=2e-5), mos("m2", w=6e-5)]}
        clamped, _ = geometry.clamp(ir, [{"component": "m1", "param": "w", "min": 1e-6, "max": 1e-3,
                                          "match": [{"component": "m2", "ratio": 3}]}])
        self.assertLessEqual(float("%.6g" % (clamped[0]["max"] * 3)), 1e-4)
        self.assertAlmostEqual(clamped[0]["max"], 1e-4 / 3, delta=1e-9)

    def test_nothing_changes_inside_the_range_or_for_input_the_sdk_must_refuse(self):
        ir = {"components": [mos("m1")]}
        for asked in ([{"component": "m1", "param": "w", "min": 1e-6, "max": 1e-4}],
                      [{"component": "nope", "param": "w", "min": 1e-6, "max": 1e-3}],
                      [{"component": "m1", "param": "w", "min": 2e-4, "max": 3e-4}],
                      [{"component": "m1"}], ["x"], "x"):
            clamped, rows = geometry.clamp(ir, asked)
            self.assertEqual((clamped, rows), (asked, []))


if __name__ == "__main__":
    unittest.main()
