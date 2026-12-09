// #309: a host that cannot give render_pdf_page a URL hands the PDF to upload_visual_image, gets a documentSha256 back, and opens pages with it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { pdfAvailable } from "../src/image/pdf.js";

function samplePdf() {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>", null];
  const body = "0 0 1 rg 10 10 40 20 re f";
  objs[3] = `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  let out = "%PDF-1.4\n"; const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
async function freePort() {
  const s = createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port; await new Promise((r) => s.close(r)); return port;
}
async function withServer(env, fn) {
  const port = await freePort();
  const handle = spawn(process.execPath, ["server.js"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), ESTAMPES_ALLOW_OPEN: "1", ESTAMPES_REQUIRE_KEY: "0", ...env }, stdio: "ignore" });
  const base = "http://127.0.0.1:" + port;
  const client = new Client({ name: "upload-pdf", version: "0" }, { versionNegotiation: { mode: "auto" } });
  try {
    for (let i = 0; i < 80; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await sleep(100); }
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
    await fn(client);
  } finally { await client.close().catch(() => {}); handle.kill(); }
}

const available = (await pdfAvailable()).ok;

test("upload_visual_image stores a PDF and returns its documentSha256 for render_pdf_page", { skip: !available && "PDF support not installed", timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "estampes-pdf-"));
  await withServer({ ESTAMPES_STORAGE_DIR: dir }, async (client) => {
    const b64 = samplePdf().toString("base64");
    const up = await client.callTool({ name: "upload_visual_image", arguments: { total: b64.length, offset: 0, data: b64, fileName: "a.pdf" } });
    assert.ok(!up.isError, up.content?.[0]?.text);
    const sha = up.structuredContent.documentSha256;
    assert.match(sha, /^[0-9a-f]{64}$/);
    assert.equal(up.structuredContent.pageCount, 1);
    const page = await client.callTool({ name: "render_pdf_page", arguments: { documentSha256: sha, pageIndex: 0 } });
    assert.ok(!page.isError, page.content?.[0]?.text);
  });
});

test("without storage a PDF upload is refused with a reason, not read as a broken image", { timeout: 60000 }, async () => {
  await withServer({}, async (client) => {
    const b64 = samplePdf().toString("base64");
    const up = await client.callTool({ name: "upload_visual_image", arguments: { total: b64.length, offset: 0, data: b64 } });
    assert.equal(up.isError, true);
    assert.doesNotMatch(up.content[0].text, /not a supported image/);
  });
});
