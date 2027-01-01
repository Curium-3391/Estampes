// A module run or job check must not open the Visual Surface on its sample picture, and checking a job opens no card at all.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

test("checking a job has no UI; job results and refused calls never show the sample picture", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const tools = (await s.client.listTools()).tools;
    assert.equal(tools.find((t) => t.name === "get_module_job")._meta?.ui, undefined);
    assert.ok(tools.find((t) => t.name === "execute_module")._meta.ui.resourceUri);
    const job = { id: "job_0123456789ab", status: "running" };
    const results = [
      { content: [{ type: "text", text: "running" }], structuredContent: { kind: "estampes.module_job", job } },
      { content: [{ type: "text", text: "refused" }], isError: true },
    ];
    const empty = async () => {
      const ui = await s.open({ result: async () => ({ content: [] }) });
      await ui.page.waitForFunction(() => window.hostLog.includes("ui/notifications/initialized"));
      return ui;
    };
    const post = (ui, method, params) => ui.page.evaluate((m) => document.getElementById("w").contentWindow.postMessage(m, "*"), { jsonrpc: "2.0", method: "ui/notifications/" + method, params });
    for (const result of results) {
      const ui = await empty();
      await post(ui, "tool-result", result);
      await ui.frame.locator("#data-only").waitFor({ state: "visible", timeout: 15000 });
      assert.equal(await ui.frame.locator("#surface").isVisible(), false, "no sample picture");
      assert.deepEqual(ui.errors, []);
    }
    // Before any result arrives, the call's input alone must not bring up the sample picture.
    const waiting = await empty();
    await post(waiting, "tool-input", { arguments: { module: "org.estampes.cas", capability: "calculate", params: {} } });
    await waiting.frame.locator("#data-only").waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await waiting.frame.locator("#surface").isVisible(), false);
    // A job on a canvas shows that canvas, not the sample picture: its size tells them apart.
    const made = await s.quietPresent({ blank: { width: 1200, height: 900 } });
    await post(waiting, "tool-result", { ...made, structuredContent: { ...made.structuredContent, kind: "estampes.module_job", job } });
    await waiting.frame.locator("#surface").waitFor({ state: "visible", timeout: 15000 });
    await waiting.page.waitForTimeout(500);
    const box = (await waiting.frame.locator("#surface").getAttribute("viewBox")).split(" ").map(Number);
    assert.equal(box[2] / box[3], 1200 / 900, "the job's canvas, not the 640x360 sample");
    assert.deepEqual(waiting.errors, []);
  } finally { await s.close(); }
});
