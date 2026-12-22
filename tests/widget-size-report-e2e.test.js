// The widgets without their own reporting must still tell the host their height
// (ui/notifications/size-changed): Claude otherwise keeps a 150px frame.
import test from "node:test";
import assert from "node:assert/strict";
import { startStack, noBrowser } from "./helpers/widget-host.js";

test("store, evidence viewer and number line report their height after the handshake", { skip: noBrowser, timeout: 60000 }, async () => {
  const stack = await startStack({ cas: false });
  try {
    const { page } = await stack.open({ result: () => stack.call("present_visual", {}) });
    const { resources } = await stack.client.listResources();
    for (const name of [/module-store-v\d+-[0-9a-f]{12}\.html$/, /visual-evidence-v\d+-[0-9a-f]{12}\.html$/, /number-line-v032\.html$/]) {
      const uri = resources.find((r) => name.test(r.uri))?.uri;
      assert.ok(uri, "resource " + name);
      const html = (await stack.client.readResource({ uri })).contents[0].text;
      // A frame at the host's default height, as in the bug.
      await page.evaluate((html) => {
        window.sizes = []; window.hostLog = [];
        if (!window.listening) { window.listening = true; addEventListener("message", (e) => { if (e.data?.method === "ui/notifications/size-changed") window.sizes.push(e.data.params); }); }
        const f = document.getElementById("w"); f.style.height = "150px"; window.load(html, { content: [] });
      }, html);
      await page.waitForFunction(() => window.sizes.length > 0, null, { timeout: 10000 });
      await page.waitForTimeout(500);
      const { height, log } = await page.evaluate(() => ({ height: window.sizes.at(-1).height, log: window.hostLog }));
      const full = await page.frameLocator("#w").locator("body").evaluate((b) => b.scrollHeight);
      assert.ok(height > 150 && height >= full, `${uri}: reported ${height}, content ${full}`);
      assert.ok(log.indexOf("ui/notifications/initialized") < log.indexOf("ui/notifications/size-changed"), log.join());
    }
  } finally { await stack.close(); }
});
