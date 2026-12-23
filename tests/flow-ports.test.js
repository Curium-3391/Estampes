// #86: a connection into (or out of) a value inside a field. The module is invented: the flow knows only its schemas.
import test from "node:test";
import assert from "node:assert/strict";
import { validateFlow, FLOW_SCHEMA } from "../src/flow/graph.js";
import { runFlow } from "../src/flow/run.js";

const obj = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const text = { type: "string", maxLength: 40 };
const manifest = { id: "org.example.text", version: "1.0.0", capabilities: [
  { id: "split", target: "none", inputSchema: obj({ text }, ["text"]) },
  { id: "fill", target: "none", inputSchema: obj({ template: text, subs: { type: "array", maxItems: 2, items: obj({ name: text, value: text }, ["name", "value"]) } }, ["template", "subs"]) },
], v2: { outputs: { split: obj({ parts: { type: "array", maxItems: 4, items: text } }, ["parts"]), fill: obj({ text }, ["text"]) } } };
const registry = { get: (id) => (id === manifest.id ? { manifest } : null) };
const router = { execute: async ({ capability, params }) => ({ data: capability === "split" ? { parts: params.text.split(" ") } : { text: params.subs.map((s) => params.template.replace(s.name, s.value)).join("") } }) };
const flow = (params, edges = [{ from: { node: "a", port: "parts.1" }, to: { node: "b", port: "subs.0.value" } }]) => ({ schema: FLOW_SCHEMA, edges,
  nodes: [{ id: "a", module: manifest.id, capability: "split", params: { text: "zero one" } }, { id: "b", module: manifest.id, capability: "fill", params }] });
const codes = (f) => validateFlow(f, registry).errors.map((e) => e.code);

test("an item of a list result fills one field inside an input", async () => {
  const f = flow({ template: "x = g", subs: [{ name: "g" }] });
  assert.deepEqual(codes(f), []);
  const first = await runFlow({ flow: f, router, registry });
  assert.equal(first.state.nodes.b.data.text, "x = one", JSON.stringify(first.state));
  assert.deepEqual(f.nodes[1].params.subs, [{ name: "g" }], "the graph is not written into");
});

test("a place that is not declared, not held by the params or already written is refused", () => {
  const to = (port) => flow({ template: "g", subs: [{ name: "g" }] }, [{ from: { node: "a", port: "parts.0" }, to: { node: "b", port } }]);
  assert.ok(codes(to("subs.0.other")).includes("unknown-input"));
  assert.ok(codes(to("subs.2.value")).includes("unknown-input"));
  assert.ok(codes(to("subs.__proto__")).includes("unknown-input"));
  assert.ok(codes(flow({ template: "g" })).includes("missing-container"));
  assert.ok(codes(flow({ template: "g", subs: [{ name: "g", value: "1" }] })).includes("literal-and-edge"));
});

test("a list result shorter than the item asked for fails the step", async () => {
  const f = flow({ template: "g", subs: [{ name: "g" }] }, [{ from: { node: "a", port: "parts.3" }, to: { node: "b", port: "subs.0.value" } }]);
  const run = await runFlow({ flow: f, router, registry });
  assert.equal(run.state.nodes.b.code, "missing-input");
});

test("positions added to a list count towards its minimum and may not leave a gap", async () => {
  const list = { type: "array", minItems: 1, maxItems: 4, items: text };
  const m = { id: "org.example.list", version: "1.0.0", capabilities: [manifest.capabilities[0], { id: "join", target: "none", inputSchema: obj({ values: list }, ["values"]) }], v2: { outputs: { split: manifest.v2.outputs.split } } };
  const reg = { get: () => ({ manifest: m }) };
  const f = (...ports) => ({ schema: FLOW_SCHEMA, edges: ports.map((port) => ({ from: { node: "a", port: "parts.0" }, to: { node: "b", port } })),
    nodes: [{ id: "a", module: m.id, capability: "split", params: { text: "x y" } }, { id: "b", module: m.id, capability: "join", params: { values: [] } }] });
  assert.deepEqual(validateFlow(f("values.0"), reg).errors, []);
  assert.deepEqual(validateFlow(f("values.1", "values.0"), reg).errors, []);
  assert.deepEqual(validateFlow(f("values.2"), reg).errors.map((e) => e.code), ["unfilled-position"]);
});

test("an edge into one list item does not excuse the others", () => {
  const f = flow({ template: "g h", subs: [{ name: "g" }, { name: "h" }] });
  assert.deepEqual(codes(f), ["bad-literal"]);
  assert.deepEqual(codes(flow({ template: "g h", subs: [{ name: "g" }, { name: "h", value: "2" }] })), []);
});

test("nothing is connected into a value limited to fixed wholes", () => {
  const config = { ...obj({ kind: text, value: text }, ["kind", "value"]), enum: [{ kind: "safe", value: "x" }] };
  const m = { id: "org.example.fixed", version: "1.0.0", capabilities: [manifest.capabilities[0], { id: "set", target: "none", inputSchema: obj({ config }, ["config"]) }], v2: { outputs: { split: manifest.v2.outputs.split } } };
  const f = { schema: FLOW_SCHEMA, edges: [{ from: { node: "a", port: "parts.0" }, to: { node: "b", port: "config.value" } }],
    nodes: [{ id: "a", module: m.id, capability: "split", params: { text: "x y" } }, { id: "b", module: m.id, capability: "set", params: { config: { kind: "other" } } }] };
  assert.deepEqual(validateFlow(f, { get: () => ({ manifest: m }) }).errors.map((e) => e.code), ["bad-literal"]);
});
