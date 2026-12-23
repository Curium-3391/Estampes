// #86: a step that draws. The calculator's derivative is plotted by Graph as a step of the same flow; running again replaces that plot on the same
// canvas, and leaves one the person edited. The flow knows neither module.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModuleHost } from "../src/modules/index.js";
import { createBlankCanvas } from "../src/scene/blank-canvas.js";
import { canvasObjects } from "../src/scene/scene-ops.js";
import { ensureImage } from "../src/storage.js";
import { createCasClient } from "../src/cas/client.js";
import { createNotebooks } from "../src/cas/notebooks.js";
import { configure } from "../src/builtin-modules/cas/index.js";
import { runFlow, emptyState } from "../src/flow/run.js";
import { validateFlow, FLOW_SCHEMA } from "../src/flow/graph.js";

const python = process.env.PYTHON || "python3";
const skip = spawnSync(python, ["-c", "import sympy"]).status === 0 ? false : "python3 with sympy is not installed";
const CAS = "org.estampes.cas", GRAPH = "org.estampes.graph";
let proc, dir, h;

before(async () => {
  if (skip) return;
  dir = await mkdtemp(join(tmpdir(), "estampes-flow-canvas-"));
  const sock = join(dir, "cas.sock");
  proc = spawn(python, ["-m", "estampes_cas"], { cwd: "cas-service", env: { ...process.env, ESTAMPES_CAS_SOCKET: sock, PYTHONPATH: "cas-service" }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) { try { await access(sock); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  configure({ client: createCasClient({ socketPath: sock }), notebooks: createNotebooks({ dir: join(dir, "nb") }) });
  h = await createModuleHost({ storageDir: dir, coreVersion: "0.18.0", canvases: { ensure: ensureImage, create: createBlankCanvas, save: async () => {} } });
  for (const id of [CAS, GRAPH]) { const plan = await h.lifecycle.prepare("enable", id); await h.lifecycle.commit(plan.planId, { consent: plan.consent }); }
});
// The store may still be finishing a write when the tests end, so removal retries instead of failing with ENOTEMPTY.
after(async () => { proc?.kill("SIGKILL"); if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const edge = (from, fromPort, to, port) => ({ from: { node: from, port: fromPort }, to: { node: to, port } });
const flowOf = (body) => ({ schema: FLOW_SCHEMA, nodes: [
  { id: "diff", module: CAS, capability: "compute", params: { operation: "differentiate", variable: "x", text: body } },
  { id: "plot", module: GRAPH, capability: "plot_function" }], edges: [edge("diff", "text", "plot", "expression")] });
const run = (flow, state = emptyState()) => runFlow({ flow, router: h.router, registry: h.registry, state });
const plots = async (imageId) => canvasObjects(await ensureImage(imageId)).filter((o) => o.type === "function-plot");

test("the derivative is plotted as a step; a rerun replaces the plot on the same canvas", { skip }, async () => {
  const first = flowOf("exp(-x/5)*cos(2*x)");
  assert.deepEqual(validateFlow(first, h.registry).errors, []);
  const a = await run(first);
  assert.equal(a.ok, true, JSON.stringify(a.state));
  const { canvas } = a.state.nodes.plot;
  assert.equal((await plots(canvas)).length, 1);
  assert.match((await plots(canvas))[0].props.expression, /(exp|e\^)/);
  const b = await run(flowOf("exp(-x/2)*cos(2*x)"), a.state);
  assert.equal(b.ok, true, JSON.stringify(b.state));
  assert.equal(b.state.nodes.plot.canvas, canvas);
  const now = await plots(canvas);
  assert.equal(now.length, 1, "the old plot is gone");
  assert.match(now[0].props.expression, /x\/2/);
  const axes = canvasObjects(await ensureImage(canvas)).filter((o) => o.type === "axes-2d");
  assert.equal(axes.length, 1);

  // A plot the person edited is theirs: it stays beside the new one.
  now[0].provenance.editedByUser = true;
  const c = await run(flowOf("sin(x)"), b.state);
  assert.equal(c.ok, true, JSON.stringify(c.state));
  assert.equal((await plots(canvas)).length, 2);
});

test("a step that does not draw takes no canvas", { skip }, async () => {
  const flow = flowOf("x");
  flow.nodes[0].canvas = "img:0123456789abcdef";
  assert.deepEqual(validateFlow(flow, h.registry).errors.map((e) => e.code), ["unsupported-target"]);
});

test("a plot placed on a tilted screen runs again on the axes it made", { skip }, async () => {
  const quad = [[0.1, 0.1], [0.9, 0.15], [0.88, 0.8], [0.12, 0.85]];
  const placed = (body) => { const flow = flowOf(body); flow.nodes[1].params = { quad }; return flow; };
  const a = await run(placed("x^2"));
  assert.equal(a.ok, true, JSON.stringify(a.state));
  const b = await run(placed("x^3"), a.state);
  assert.equal(b.ok, true, JSON.stringify(b.state));
  assert.equal((await plots(b.state.nodes.plot.canvas)).length, 1);
});
