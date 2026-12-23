// The static online demo (demo/, scripts/build-demo.mjs): it builds, and the
// real widget on it takes a drag, a new mark and a send with no server.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { noBrowser } from "./helpers/widget-host.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };

test("the online demo builds and answers what the visitor does", { skip: noBrowser, timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "estampes-demo-"));
  execFileSync(process.execPath, ["scripts/build-demo.mjs", dir], { stdio: "pipe" });
  // Served under a sub-path, as GitHub Pages serves a project site.
  const server = createServer(async (req, res) => {
    const path = normalize(new URL(req.url, "http://x").pathname).replace(/^\/demo\//, "") || "index.html";
    try {
      const body = await readFile(join(dir, path));
      res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const require = createRequire(import.meta.url);
  let chromium;
  try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require("playwright-core")); }
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN, args: ["--no-sandbox"] } : { args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto("http://127.0.0.1:" + server.address().port + "/demo/?lang=en");
    const frame = page.frameLocator("#widget");
    await frame.locator("#wb-area rect").first().waitFor({ state: "attached" });
    const point = async (x, y) => {
      const at = await frame.locator("#surface").evaluate((svg, [x, y]) => {
        svg.scrollIntoView({ block: "nearest" });
        const p = svg.createSVGPoint(), box = svg.getAttribute("viewBox").split(" ").map(Number);
        p.x = x / 1200 * box[2]; p.y = y / 800 * box[3];
        const q = p.matrixTransform(svg.getScreenCTM());
        return { x: q.x, y: q.y };
      }, [x, y]);
      const outer = await page.locator("#widget").boundingBox();
      return { x: at.x + outer.x, y: at.y + outer.y };
    };
    const chat = page.locator("#log .ai");

    // Drag the wrong box (on the crystal) by its edge onto the regulator.
    await frame.locator('[data-mode="select"]').click();
    let at = await point(830, 252);
    await page.mouse.click(at.x, at.y);
    await frame.locator("#selection-outline [data-handle]").first().waitFor();
    await page.waitForTimeout(300);
    at = await point(830, 252);
    const to = await point(885, 512);
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.waitForTimeout(150);
    await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
    await frame.locator("#status").filter({ hasText: "moved" }).waitFor();
    await page.locator("#look").click();
    await chat.filter({ hasText: "onto U2" }).waitFor();

    // A point of the visitor's own, sent to the scripted assistant.
    await frame.locator('[data-mode="point"]').click();
    at = await point(1015, 160);
    await page.mouse.click(at.x, at.y);
    await frame.locator("#send").click();
    await chat.filter({ hasText: "the LED D1" }).waitFor();
    // Its answer lands on the open canvas.
    await frame.getByText("? D1").waitFor({ state: "attached" });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});
