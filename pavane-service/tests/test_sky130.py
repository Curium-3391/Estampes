"""The SKY130 entry file and the Dockerfile must name the same model files."""
import pathlib
import re
import unittest

SERVICE = pathlib.Path(__file__).resolve().parents[1]


class Sky130Test(unittest.TestCase):
    def test_entry_file_includes_exactly_the_pinned_downloads(self):
        dockerfile = (SERVICE / "Dockerfile").read_text(encoding="utf-8")
        adds = re.findall(
            r"^ADD --checksum=sha256:[0-9a-f]{64} \\\n\s+"
            r"https://raw\.githubusercontent\.com/google/skywater-pdk-libs-sky130_fd_pr/([0-9a-f]{40})/\S+ /sky130/(\S+)$",
            dockerfile, re.M)
        self.assertEqual(len(adds), len(re.findall(r"^ADD ", dockerfile, re.M)), "every download is pinned")
        self.assertEqual(len({commit for commit, _ in adds}), 1)
        downloaded = {path for _, path in adds}
        self.assertIn("LICENSE", downloaded)

        lib = (SERVICE / "sky130" / "sky130.lib.spice").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"^\.lib (\w+)$", lib, re.M), ["tt", "ss", "ff", "sf", "fs"])
        included = set(re.findall(r'^\.include "([^"]+)"$', lib, re.M))
        # A corner file includes its own .pm3 file, which the entry file does not name.
        pm3 = {name.replace(".corner.", ".pm3.") for name in included if re.search(r"__[tsf]{2}\.corner\.", name)}
        self.assertEqual(downloaded - {"LICENSE"}, included | pm3)


if __name__ == "__main__":
    unittest.main()
