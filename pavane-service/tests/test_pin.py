import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from estampes_pavane import pin  # noqa: E402


class PinTest(unittest.TestCase):
    def test_source_hash_follows_names_and_content_not_caches(self):
        with tempfile.TemporaryDirectory() as root:
            def write(name, text):
                path = os.path.join(root, name)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w") as handle:
                    handle.write(text)

            write("a.py", "1")
            first = pin.source_hash(root)
            write("__pycache__/a.pyc", "x")
            self.assertEqual(pin.source_hash(root), first)
            write("a.py", "2")
            self.assertNotEqual(pin.source_hash(root), first)

    def test_any_difference_is_reported(self):
        with open(os.path.join(ROOT, "sdk.pin")) as handle:
            pinned = json.load(handle)
        found = {k: pinned[k] for k in ("version", "sourceSha256", "wheelSha256")}
        self.assertEqual(pin.mismatches(pinned, found), [])
        for key in found:
            self.assertEqual(len(pin.mismatches(pinned, dict(found, **{key: "other"}))), 1, key)


if __name__ == "__main__":
    unittest.main()
