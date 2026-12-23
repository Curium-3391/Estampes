// The Pavane sidecar (pavane-service/) is standard-library Python around an
// optional engine. Its protocol and containment tests run against a stub
// engine, so they need no SDK and no ngspice.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const python = process.env.PYTHON ?? "python3";
const usable = process.platform === "linux" && spawnSync(python, ["--version"]).status === 0;

test("pavane sidecar: protocol, limits, cancel and crash handling", { skip: !usable && "needs Linux and python3" }, () => {
  const run = spawnSync(python, ["-m", "unittest", "discover", "-s", "pavane-service/tests"], { encoding: "utf8", timeout: 120000 });
  assert.equal(run.status, 0, run.stderr);
});
