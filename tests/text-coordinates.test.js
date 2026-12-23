import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import sharp from "sharp";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { imageIdOf } from "../src/image-store.js";

// Hosts that forward only text and image blocks must still get the numbers
// the model needs, so they have to be in the text content (#300).
test("overlay_grid and process_image put coordinate data in the text content, bounded", { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "estampes-textcoords-"));
  const bytes = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#ddd" } }).png().toBuffer();
  const imageId = imageIdOf(bytes);
  mkdirSync(join(dir, "images", imageId.slice(4)), { recursive: true });
  writeFileSync(join(dir, "images", imageId.slice(4), "source"), bytes);
  const s = createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port; await new Promise((r) => s.close(r));
  const handle = spawn(process.execPath, ["server.js"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), ESTAMPES_STORAGE_DIR: dir, ESTAMPES_ACCESS_KEY: "", ESTAMPES_ALLOW_OPEN: "1" }, stdio: "ignore" });
  const base = "http://127.0.0.1:" + port;
  const client = new Client({ name: "textcoords", version: "0" }, { versionNegotiation: { mode: "auto" } });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await sleep(100); }
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
    const grid = await client.callTool({ name: "overlay_grid", arguments: { imageId, rows: 12, cols: 12 } });
    const gtext = grid.content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    assert.match(gtext, /A1=0\.0417,0\.0417/);
    assert.match(gtext, /L12=0\.9583,0\.9583/);
    assert.match(gtext, /Cell centre formula/);
    assert.ok(gtext.length < 6000, "bounded: " + gtext.length);
    const view = await client.callTool({ name: "process_image", arguments: { imageId, region: { x: 0.5, y: 0, x2: 1, y2: 0.5 }, sampling: { mode: "native" }, output: { format: "png" } } });
    const vtext = view.content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const m = /3x3 [^:]*: (\[[^\]]*\])/.exec(vtext);
    assert.ok(m, vtext);
    assert.deepEqual(JSON.parse(m[1]), view.structuredContent.derivedView.coordinateMapping.derivedToNormalized);
  } finally { await client.close().catch(() => {}); handle.kill(); }
});
