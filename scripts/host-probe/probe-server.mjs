// U0.5 host probe server. Run from a checkout of Estampes (it uses that checkout's node_modules):
//   node /path/to/probe-server.mjs            # listens on 127.0.0.1:8799
// Expose it over https the same way you expose Estampes (for example cloudflared tunnel --url http://127.0.0.1:8799),
// add <https-url>/mcp as a custom connector, then ask the assistant to call `probe_open`.
// Results are appended to ./probe-results.jsonl. It stores nothing else and has no access to Estampes data.
import { createServer } from "node:http";
import { readFileSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const repo = process.env.ESTAMPES_REPO || process.cwd();
const req = createRequire(join(repo, "package.json"));
const { McpServer, createMcpHandler } = await import(req.resolve("@modelcontextprotocol/server"));
const { toNodeHandler } = await import(req.resolve("@modelcontextprotocol/node"));
const { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } = await import(req.resolve("@modelcontextprotocol/ext-apps/server"));
const { z } = await import(req.resolve("zod"));
const html = readFileSync(join(here, "probe-widget.html"), "utf8");
// New URI whenever the HTML changes: claude.ai caches widget HTML by URI.
const WIDGET = "ui://estampes-u05-probe/probe-" + createHash("sha256").update(html).digest("hex").slice(0, 8) + ".html";
const appOnly = { ui: { visibility: ["app"] } };
const filler = (kb) => "x".repeat(Math.max(1, Math.min(2048, kb)) * 1024);
function makeServer() {
  const server = new McpServer({ name: "estampes-u05-probe", version: "1" }, { instructions: "Host probe for the Estampes UI extension plan. Call probe_open once and tell the person to press Run all." });
  registerAppResource(server, "U0.5 probe", WIDGET, { mimeType: RESOURCE_MIME_TYPE }, async () => ({ contents: [{ uri: WIDGET, mimeType: RESOURCE_MIME_TYPE, text: html }] }));
  registerAppTool(server, "probe_open", { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, title: "Open the host probe", description: "Show the host probe widget.", inputSchema: z.object({}),
    _meta: { ui: { resourceUri: WIDGET } } },
    async () => ({ content: [{ type: "text", text: "Probe widget shown. Press Run all in it, then Copy results." }], structuredContent: { kind: "estampes.u05_probe" } }));
  registerAppTool(server, "probe_chunk", { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, title: "Probe chunk", description: "App only.", inputSchema: z.object({ index: z.number().int().min(0).max(99), kb: z.number().int().min(1).max(512) }),
    _meta: appOnly },
    async ({ kb }) => ({ content: [{ type: "text", text: "chunk" }], structuredContent: { data: filler(kb) } }));
  registerAppTool(server, "probe_blob", { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, title: "Probe blob", description: "App only.", inputSchema: z.object({ kb: z.number().int().min(1).max(2048) }),
    _meta: appOnly },
    async ({ kb }) => ({ content: [{ type: "text", text: "blob" }], structuredContent: { data: filler(kb) } }));
  registerAppTool(server, "probe_report", { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, title: "Probe report", description: "App only.", inputSchema: z.object({ result: z.unknown() }),
    _meta: appOnly },
    async ({ result }) => { appendFileSync("probe-results.jsonl", JSON.stringify({ at: new Date().toISOString(), result }) + "\n"); return { content: [{ type: "text", text: "saved" }], structuredContent: { ok: true } }; });
  return server;
}
const handler = toNodeHandler(createMcpHandler(makeServer));
createServer((rq, rs) => { if (rq.url?.startsWith("/mcp")) return handler(rq, rs); rs.statusCode = 404; rs.end("not found"); })
  .listen(Number(process.env.PORT || 8799), "127.0.0.1", () => console.log("probe on http://127.0.0.1:" + (process.env.PORT || 8799) + "/mcp"));
