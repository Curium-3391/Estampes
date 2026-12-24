"""Which SDK this image may contain. `sdk.pin` names one version, the hash of
its sources and the hash of the wheel built from them; the image build fails
on anything else.

  python -m estampes_pavane.pin check sdk.pin WHEEL   (used by the Dockerfile)
  python -m estampes_pavane.pin print WHEEL           (to write a new pin)
"""
import hashlib
import json
import sys
from pathlib import Path


def source_hash(root):
    """Hash of every file of the installed package, names included."""
    digest = hashlib.sha256()
    for path in sorted(Path(root).rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            digest.update(path.relative_to(root).as_posix().encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return "sha256:" + digest.hexdigest()


def installed(wheel):
    from importlib.metadata import version

    import pavane_sdk

    return {
        "version": version("pavane-sdk"),
        "sourceSha256": source_hash(Path(pavane_sdk.__file__).parent),
        "wheelSha256": "sha256:" + hashlib.sha256(Path(wheel).read_bytes()).hexdigest(),
    }


def mismatches(pin, found):
    return ["%s: pinned %s, found %s" % (key, pin.get(key), value) for key, value in found.items() if pin.get(key) != value]


def main(argv):
    if len(argv) == 2 and argv[0] == "print":
        print(json.dumps(installed(argv[1]), indent=2))
        return 0
    if len(argv) == 3 and argv[0] == "check":
        wrong = mismatches(json.loads(Path(argv[1]).read_text(encoding="utf-8")), installed(argv[2]))
        for line in wrong:
            print("the SDK is not the pinned one: " + line, file=sys.stderr)
        return 1 if wrong else 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
