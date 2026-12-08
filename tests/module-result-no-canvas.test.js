// #304: a module result with no canvas must not open the Visual Surface on its sample picture.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noPython, noBrowser } from "./helpers/widget-host.js";

test("browser: a module result with no canvas shows an empty state, not the sample landscape", { skip: noPython || noBrowser, timeout: 120000 }, async () => {
  const s = await startStack();
  try {
    await s.enable(["org.estampes.cas"]);
    const run = () => s.call("execute_module", { module: "org.estampes.cas", capability: "calculate", params: { operation: "differentiate", text: "sin(x^2)", variable: "x" } });
    const r = await run();
    assert.equal(r.structuredContent.kind, "estampes.module_result");
    const ui = await s.open({ result: run });
    const frame = ui.frame;
    await frame.locator("#data-only").waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await frame.locator("#surface").isVisible(), false, "no sample picture");
    assert.equal(await frame.locator("#upload-empty").isVisible(), false);
    assert.deepEqual(ui.errors, []);
  } finally { await s.close(); }
});
