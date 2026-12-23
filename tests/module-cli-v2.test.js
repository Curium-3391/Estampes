// Issue #307: the author CLI (test/try/verify) must accept module/2 exactly when the server does.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifest = () => ({
  schema: "estampes.module/2", id: "org.example.demo", name: "Demo", description: "d", version: "1.0.0",
  publisher: { name: "Me" }, license: "MPL-2.0", coreCompatibility: ">=0.10.0 <1.0.0",
  runtime: { kind: "declarative", entry: "ops", abi: 1 }, permissions: ["canvas.write"],
  capabilities: [{ id: "dot", description: "a dot", target: "document", needs: ["canvas.write"],
    inputSchema: { type: "object", additionalProperties: false, required: ["x"], properties: { x: { type: "number" } } },
    operations: [{ op: "object.create", type: "shape", props: { kind: "point", x: { $param: "x" }, y: 0.5 } }] }],
});
const cli = (storage, extraEnv, ...args) => {
  const env = { ...process.env, ESTAMPES_STORAGE_DIR: storage, ESTAMPES_MODULE_ALLOW_UNSIGNED: "1", ...extraEnv };
  if (extraEnv.ESTAMPES_MODULE_V2 === undefined) delete env.ESTAMPES_MODULE_V2;
  return spawnSync(process.execPath, [join(process.cwd(), "scripts/estampes-module.js"), ...args], { env, encoding: "utf8" });
};

test("author CLI accepts module/2 by default and refuses it when ESTAMPES_MODULE_V2 is off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "estampes-cli-v2-"));
  try {
    const file = join(dir, "module.json");
    await writeFile(file, JSON.stringify(manifest()));
    const pkg = join(dir, "demo.estpkg.json");
    let r = cli(dir, {}, "test", file);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /^OK /);
    r = cli(dir, {}, "pack", file, "--out", pkg);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = cli(dir, {}, "verify", pkg);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    for (const off of ["off", "0", "false"]) {
      r = cli(dir, { ESTAMPES_MODULE_V2: off }, "test", file);
      assert.notEqual(r.status, 0, off);
      assert.match(r.stderr, /module\/2 is not enabled/);
      r = cli(dir, { ESTAMPES_MODULE_V2: off }, "verify", pkg);
      assert.notEqual(r.status, 0, off);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Issue #326: index and fetch (and source sync, which shares the code) follow the same module/2 rule.
test("author CLI index and fetch accept signed module/2 packages unless ESTAMPES_MODULE_V2 is off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "estampes-cli-v2-idx-"));
  try {
    const file = join(dir, "module.json");
    await writeFile(file, JSON.stringify(manifest()));
    const pkg = join(dir, "demo.estpkg.json");
    const run = (env, ...args) => cli(dir, { ...env, ESTAMPES_MODULE_ALLOW_UNSIGNED: "0" }, ...args);
    let r = run({}, "keygen", "me", dir);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = run({}, "pack", file, "--out", pkg, "--key", join(dir, "me.private.pem"), "--key-id", "me");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = run({}, "trust", "me", join(dir, "me.public.pem"), "Me", "org.example");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = run({}, "index", "--out", join(dir, "idx.json"), "--key", join(dir, "me.private.pem"), "--key-id", "me", "--publisher", "Me", "--scope", "org.example", pkg);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = run({}, "fetch", pkg);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = run({ ESTAMPES_MODULE_V2: "off" }, "index", "--out", join(dir, "idx2.json"), "--key", join(dir, "me.private.pem"), "--key-id", "me", "--publisher", "Me", "--scope", "org.example", pkg);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /module\/2 is not enabled/);
    r = run({ ESTAMPES_MODULE_V2: "off" }, "fetch", pkg);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /module\/2 is not enabled/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
