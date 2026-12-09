// A host that cannot give render_pdf_page a URL sends the PDF through
// upload_visual_image and gets a documentSha256 back.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCanvasStoreServer } from "./helpers/canvas-store-server.js";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

test("upload_visual_image keeps a PDF and returns its documentSha256", { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "est-pdf-"));
  const s = await startCanvasStoreServer(join(dir, "s"), join(dir, "b"));
  try {
    const data = PDF.toString("base64");
    const half = Math.floor(data.length / 2);
    const first = await s.call("upload_visual_image", { total: data.length, offset: 0, data: data.slice(0, half), fileName: "a.pdf" });
    const done = await s.call("upload_visual_image", { uploadId: first.structuredContent.uploadId, total: data.length, offset: half, data: data.slice(half) });
    const sc = done.structuredContent;
    assert.equal(sc.kind, "estampes.document_uploaded");
    assert.equal(sc.documentSha256, createHash("sha256").update(PDF).digest("hex"));
    await access(join(dir, "s", "documents", sc.documentSha256));
    // render_pdf_page finds it by hash (it may then say PDF support is missing, but not "No stored PDF").
    const r = await s.raw("render_pdf_page", { documentSha256: sc.documentSha256, pageIndex: 0 });
    assert.ok(!/No stored PDF/.test(JSON.stringify(r.content)), JSON.stringify(r.content));
  } finally { await s.stop(); }
});
