// #86: results of one step feed the next with the real calculator: define a function once, differentiate it, solve the derivative = 0, and after
// changing it in one place every later step follows. The flow knows nothing about the calculator: the connections come from its outputSchema.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { ensureImage } from "../src/storage.js";
import { createCasClient } from "../src/cas/client.js";
import { createNotebooks } from "../src/cas/notebooks.js";
import * as cas from "../src/builtin-modules/cas/index.js";
const { configure } = cas;
import { runFlow, emptyState } from "../src/flow/run.js";
import { compileExpression } from "../src/scene/expression.js";
import { validateManifest, runtimeManifest } from "../src/modules/manifest.js";
import { declarativeRuntime } from "../src/modules/runtimes/declarative.js";
import { validateFlow, FLOW_SCHEMA } from "../src/flow/graph.js";

const python = process.env.PYTHON || "python3";
const skip = spawnSync(python, ["-c", "import sympy"]).status === 0 ? false : "python3 with sympy is not installed";
const CAS = "org.estampes.cas", OTHER = "org.example.other";
const obj = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
// An invented module that knows nothing about the calculator: it takes a number.
const other = { schema: "estampes.module/2", id: OTHER, name: "Other", description: "An invented module.", version: "1.0.0", publisher: { name: "Example" }, license: "MPL-2.0", category: "diagram",
  coreCompatibility: ">=0.10.0 <1.0.0", permissions: [], runtime: { kind: "builtin", entry: OTHER, abi: 1 },
  capabilities: [{ id: "double", title: "Double", description: "Doubles a number.", target: "none", needs: [], inputSchema: obj({ x: { type: "number", minimum: 1 } }, ["x"]), outputSchema: obj({ doubled: { type: "number" } }, ["doubled"]) }] };
let proc, dir, h;

before(async () => {
  if (skip) return;
  dir = await mkdtemp(join(tmpdir(), "estampes-flow-cas-"));
  const sock = join(dir, "cas.sock");
  proc = spawn(python, ["-m", "estampes_cas"], { cwd: "cas-service", env: { ...process.env, ESTAMPES_CAS_SOCKET: sock, PYTHONPATH: "cas-service" }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) { try { await access(sock); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  configure({ client: createCasClient({ socketPath: sock }), notebooks: createNotebooks({ dir: join(dir, "nb") }) });
  h = await createModuleHost({ storageDir: dir, coreVersion: "0.18.0", builtins: [cas, { manifest: other, run: async (_c, i) => ({ data: { doubled: 2 * i.x } }) }],
    canvases: { ensure: ensureImage, create: createBlankCanvas, save: async () => {} } });
  for (const id of [CAS, OTHER]) { const plan = await h.lifecycle.prepare("enable", id); await h.lifecycle.commit(plan.planId, { consent: plan.consent }); }
});
after(async () => { proc?.kill("SIGKILL"); if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const node = (id, params) => ({ id, module: CAS, capability: "compute", params });
const edge = (from, fromPort, to, port) => ({ from: { node: from, port: fromPort }, to: { node: to, port } });
const flowOf = (body) => ({ schema: FLOW_SCHEMA,
  nodes: [node("f", { operation: "evaluate", text: body }), node("diff", { operation: "differentiate", variable: "x" }), node("root", { operation: "nsolve", guess: "1.5" })],
  edges: [edge("f", "text", "diff", "text"), edge("diff", "text", "root", "text")] });
const run = (flow, state = emptyState()) => runFlow({ flow, router: h.router, registry: h.registry, state });

test("define, differentiate, solve: one change at the top is followed by every step", { skip }, async () => {
  const first = flowOf("exp(-x/5)*cos(2*x)");
  assert.deepEqual(validateFlow(first, h.registry).errors, []);
  const a = await run(first);
  assert.equal(a.ok, true, JSON.stringify(a.state));
  assert.ok(Math.abs(a.state.nodes.root.data.value - 1.520962) < 1e-5);
  const b = await run(flowOf("exp(-x/2)*cos(2*x)"), a.state);
  assert.deepEqual(b.ran, ["f", "diff", "root"]);
  assert.ok(Math.abs(b.state.nodes.root.data.value - (Math.PI - Math.atan(0.25)) / 2) < 1e-6);
});

test("a result that is not one expression is not passed on, and the next step says so", { skip }, async () => {
  const flow = { schema: FLOW_SCHEMA, nodes: [node("roots", { operation: "solve", text: "x^2-4" }), node("next", { operation: "simplify" })], edges: [edge("roots", "text", "next", "text")] };
  const out = await run(flow);
  assert.deepEqual(out.state.nodes.roots.data.solutions, ["-2", "2"]);
  assert.deepEqual(out.failed, ["next"]);
  assert.match(out.state.nodes.next.message, /has no roots\.text/);
});

test("a calculated number feeds another module's input", { skip }, async () => {
  const flow = { schema: FLOW_SCHEMA, nodes: [{ id: "r", module: CAS, capability: "compute_number", params: { operation: "evaluate", text: "2*sqrt(100/4)" } }, { id: "d", module: OTHER, capability: "double" }], edges: [edge("r", "value", "d", "x")] };
  assert.deepEqual(validateFlow(flow, h.registry).errors, []);
  const out = await run(flow);
  assert.equal(out.ok, true, JSON.stringify(out.state));
  assert.equal(out.state.nodes.d.data.doubled, 20);
});

test("one solution is a number too, and a result the next step could not read is not passed on as text", { skip }, async () => {
  const one = await run({ schema: FLOW_SCHEMA, nodes: [{ id: "n", module: CAS, capability: "compute_number", params: { operation: "solve", text: "x-2" } }, node("c", { operation: "evaluate", text: "ceil(x)" })], edges: [] });
  assert.equal(one.state.nodes.n.data.value, 2);
  assert.equal(one.state.nodes.c.data.text, undefined);
  const set = await run({ schema: FLOW_SCHEMA, nodes: [node("s", { operation: "solve", text: "x=x", variable: "x", domain: "real" })], edges: [] });
  assert.equal(set.state.nodes.s.data.text, undefined, "a set of solutions is not an expression");
  const odd = await run({ schema: FLOW_SCHEMA, nodes: [node("u", { operation: "evaluate", text: "0^(-1)" }), node("s", { operation: "solve", text: "x-2" })], edges: [] });
  assert.deepEqual(Object.keys(odd.state.nodes.u.data), ["status"], "nothing to pass on from an undefined result");
  assert.deepEqual(odd.state.nodes.s.data, { status: "exact", text: "2", value: 2, solutions: ["2"] });
  // A constant the parser does not know would read back as a variable: the number passes, the text does not.
  const gamma = await run({ schema: FLOW_SCHEMA, nodes: [node("g", { operation: "integrate", text: "exp(-x)*ln(x)", variable: "x", lower: "0", upper: "oo" })], edges: [] });
  assert.equal(gamma.state.nodes.g.data.text, undefined, JSON.stringify(gamma.state.nodes.g));
  assert.ok(Math.abs(gamma.state.nodes.g.data.value + 0.5772156649) < 1e-6);
});

test("a calculated number outside the input's range fails that step when it arrives", { skip }, async () => {
  const out = await run({ schema: FLOW_SCHEMA, nodes: [{ id: "r", module: CAS, capability: "compute_number", params: { operation: "evaluate", text: "1/2" } }, { id: "d", module: OTHER, capability: "double" }], edges: [edge("r", "value", "d", "x")] });
  assert.deepEqual(out.failed, ["d"]);
  assert.match(out.state.nodes.d.message, />= 1/);
});

// A code-free package module (a circuit drawn as text, say): a calculated value is written into its text by the template.
test("a declarative module composes text from a calculated number and hands it on", { skip }, async () => {
  const str = { type: "string", maxLength: 200 };
  const manifest = { schema: "estampes.module/2", id: "org.example.netlist", name: "Netlist", description: "An invented declarative module.", version: "1.0.0", publisher: { name: "Example" }, license: "MPL-2.0",
    category: "diagram", coreCompatibility: ">=0.10.0 <1.0.0", permissions: [], runtime: { kind: "declarative", entry: "none", abi: 1 },
    capabilities: [{ id: "resistor", title: "Resistor line", description: "A netlist line.", target: "none", needs: [], inputSchema: obj({ ohms: { type: "number", minimum: 0 } }, ["ohms"]),
      outputSchema: obj({ line: str }, ["line"]), data: { line: { $concat: ["r 0 0 ", { $param: "ohms" }, "\n"] } } }] };
  validateManifest(manifest, { coreVersion: "0.18.0", v2: true });
  const data = await declarativeRuntime.run({ manifest: runtimeManifest(validateManifest(manifest, { coreVersion: "0.18.0", v2: true })) }, "resistor", { ohms: 4700 });
  assert.deepEqual(data.data, { line: "r 0 0 4700\n" });
  assert.throws(() => validateManifest({ ...manifest, runtime: { kind: "builtin", entry: "none", abi: 1 } }, { coreVersion: "0.18.0", v2: true, builtin: true }), /data template is only for the declarative runtime/);
});

test("a calculated result is substituted into the next expression", { skip }, async () => {
  const flow = (z) => ({ schema: FLOW_SCHEMA, nodes: [node("gamma", { operation: "evaluate", text: "abs((" + z + " - 50)/(" + z + " + 50))" }), node("vswr", { operation: "substitute", text: "(1+g)/(1-g)", subs: [{ name: "g" }] })], edges: [edge("gamma", "text", "vswr", "subs.0.value")] });
  assert.deepEqual(validateFlow(flow("(25+30*I)"), h.registry).errors, []);
  const a = await run(flow("(25+30*I)"));
  assert.ok(Math.abs(a.state.nodes.vswr.data.value - 2.87178445) < 1e-6, JSON.stringify(a.state));
  const b = await run(flow("100"), a.state);
  assert.ok(Math.abs(b.state.nodes.vswr.data.value - 2) < 1e-9, JSON.stringify(b.state));
});

// One convention on both sides: log is base 10 and ln is natural, in what the calculator reads, what it writes (text and LaTeX) and what the graph draws.
test("a logarithm means the same in the calculator's results and on the graph", { skip }, async () => {
  const run = async (capability, params) => (await h.router.execute({ module: CAS, capability, params })).data;
  for (const [input, at100] of [["log(x)", 2], ["ln(x)", Math.log(100)], ["log(x)+ln(x)", 2 + Math.log(100)]]) {
    const out = await run("compute", { operation: "evaluate", text: input });
    assert.ok(Math.abs(compileExpression(out.text)(100) - at100) < 1e-9, input + " -> " + out.text);
  }
  const latex = async (input) => (await createCasClient({ socketPath: join(dir, "cas.sock") }).compute({ operation: "evaluate", input, params: {}, env: { definitions: {}, assumptions: {} }, angle: "rad", precision: 12, timeoutMs: 8000 }));
  const natural = await latex({ text: "ln(x)" });
  const shown = (natural.result ?? natural).exact;
  assert.match(shown.latex, /\\ln/);
  const back = await latex({ latex: shown.latex });
  assert.equal((back.result ?? back).exact.plain, "ln(x)", "the LaTeX of a result reads back as the same function");
});

test("values given to an operation that does not substitute are refused with the one that does", { skip }, async () => {
  const out = await run({ schema: FLOW_SCHEMA, nodes: [node("v", { operation: "evaluate", text: "(1+g)/(1-g)", subs: [{ name: "g", value: "1/3" }] })], edges: [] });
  assert.deepEqual(out.failed, ["v"]);
  assert.match(out.state.nodes.v.message, /use operation substitute/);
});
