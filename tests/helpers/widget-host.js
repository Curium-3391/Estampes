// Test helper: the real server (+ optional SymPy service) and a browser page
// with a fake host that relays the widget's tool calls to MCP, as ChatGPT does.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { access, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const require = createRequire(import.meta.url);
export const python = process.env.PYTHON || "python3";
export const noPython = spawnSync(python, ["-c", "import sympy"]).status === 0 ? false : "python3 with sympy is not installed";
let chromium = null;
for (const name of ["playwright", "playwright-core"]) { try { ({ chromium } = require(name)); break; } catch {} }
export const noBrowser = chromium ? false : "playwright is not installed";
export const shotsDir = process.env.ESTAMPES_E2E_SHOTS;

const HARNESS = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><iframe id="w" style="width:100vw;height:100vh;border:0"></iframe><script>
const f=document.getElementById("w");
window.hostLog=[];let initialized=false;
addEventListener("message",async e=>{
  if(e.source!==f.contentWindow)return;const m=e.data;if(m?.jsonrpc!=="2.0")return;
  window.hostLog.push(m.method??"response");
  if(m.method==="ui/notifications/initialized")initialized=true;
  if(m.id==null)return;
  const reply=(o)=>f.contentWindow.postMessage({jsonrpc:"2.0",id:m.id,...o},"*");
  try{
    if(m.method==="ui/initialize")reply({result:{protocolVersion:"2026-01-26",hostInfo:{name:window.hostName,version:"0"},hostCapabilities:{}}});
    // Strict hosts refuse anything before the handshake completes.
    else if(!initialized)reply({error:{message:"request before ui/notifications/initialized: "+m.method}});
    else if(m.method==="tools/call")reply({result:await window.hostCall(m.params)});
    else reply({result:{}});
  }catch(err){reply({error:{message:String(err.message||err)}});}
});
window.load=(html,result)=>{f.onload=()=>setTimeout(()=>f.contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:result},"*"),150);f.srcdoc=html;};
// ChatGPT-like delivery: the result is already on window.openai when the
// widget's own script starts, before any handshake.
window.loadGlobals=(html,result)=>{f.onload=null;const g="<script>window.openai="+JSON.stringify({toolOutput:result.structuredContent,toolResponseMetadata:result._meta??null}).replace(/</g,"\\\\u003c")+"<\\/script>";f.srcdoc=html.replace(/<head[^>]*>/i,m=>m+g);};
</script></body>`;

async function freePort() { const s = createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }

export async function startStack({ cas = true, env = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "estampes-e2e-"));
  const sock = join(dir, "cas.sock");
  const casProc = cas ? spawn(python, ["-m", "estampes_cas"], { cwd: "cas-service", env: { ...process.env, ESTAMPES_CAS_SOCKET: sock, PYTHONPATH: "cas-service" }, stdio: "ignore" }) : null;
  if (cas) for (let i = 0; i < 100; i++) { try { await access(sock); break; } catch { await sleep(100); } }
  const port = await freePort();
  const server = spawn(process.execPath, ["server.js"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), ESTAMPES_STORAGE_DIR: dir, ...(cas ? { ESTAMPES_CAS_SOCKET: sock } : {}), ESTAMPES_ALLOW_OPEN: "1", ESTAMPES_REQUIRE_KEY: "0", ...env }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) { try { if ((await fetch("http://127.0.0.1:" + port + "/")).ok) break; } catch {} await sleep(100); }
  const client = new Client({ name: "e2e", version: "0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:" + port + "/mcp")));
  let browser = null;
  const call = (name, args) => client.callTool({ name, arguments: args });
  // A present_visual from a test that only reads or changes what an open card shows.
  // Unmarked, it counts as a newer card and folds that one when the next poll lands.
  const quietPresent = (args) => client.callTool({ name: "present_visual", arguments: args, _meta: { "estampes/widget": true } });
  return {
    client, call, quietPresent, dir, port,
    async enable(ids) {
      for (const id of ids) {
        const prep = await call("prepare_module_change", { action: "enable", module: id });
        await call("store_commit_plan", { planId: prep.structuredContent.plan.planId, consent: prep._meta["estampes/consent"].consent });
      }
    },
    async widgetHtml() {
      const uri = (await client.listResources()).resources.find((r) => /visual-surface-/.test(r.uri)).uri;
      return (await client.readResource({ uri })).contents[0].text;
    },
    // Opens the widget on `imageId` the way present_visual would deliver it.
    // globals: deliver the result the way ChatGPT does (window.openai first).
    async open({ imageId, viewport = { width: 1280, height: 900 }, result = null, globals = false, touch = false, hostName = "fake-host", quietPoll = false, intercept = null, init = null }) {
      const widget = await this.widgetHtml();
      browser ??= await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN, args: ["--no-sandbox"] } : { args: ["--no-sandbox"] });
      const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
      if (init) await page.addInitScript(init); // runs first in every frame: a browser that lacks something
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      const net = { offline: false, polls: 0, bytes: 0, last: 0, sent: [], dropReplyOnce: null, hold: null,
        // Holds the next answer to `name`; returns {reached, release}.
        holdReply(name) { let reached, release; const h = { name, released: new Promise((r) => { release = r; }) };
          const got = new Promise((r) => { h.reached = r; }); net.hold = h; return { reached: got, release }; } };
      await page.exposeFunction("hostCall", async (params) => {
        if (params?.name === "documents_get_changes") { net.polls++; if (net.offline) throw new Error("offline (test)"); }
        // quietPoll: for a test whose result carries things the server does not have (it edits the
        // host result by hand), the widget's poll hears "no news" instead of the server's state.
        if (quietPoll && params?.name === "documents_get_changes") return { content: [], structuredContent: { kind: "estampes.documents_changes", documents: [] } };
        // intercept(params, call): a test that scripts what the host answers (a module the server does not run); undefined = the server answers.
        if (intercept) { const o = await intercept(params, (p) => client.callTool(p)); if (o !== undefined) return { content: o.content ?? [], structuredContent: o.structuredContent, _meta: o._meta, isError: o.isError }; }
        const r = await client.callTool(params);
        // hold: keep this tool's answer back until the test releases it (a slow reply).
        if (net.hold && params?.name === net.hold.name) { const h = net.hold; net.hold = null; h.reached(); await h.released; }
        if (params?.name === "edit_visual_canvas") net.sent.push(params.arguments?.commandId ?? null);
        // Lost ACK: the server applied the call, the host never delivers the answer.
        if (net.dropReplyOnce && params?.name === net.dropReplyOnce) { net.dropReplyOnce = null; throw new Error("reply lost (test)"); }
        if (params?.name === "documents_get_changes") { net.last = JSON.stringify(r.structuredContent ?? {}).length + JSON.stringify(r.content ?? []).length; net.bytes += net.last; }
        return { content: r.content, structuredContent: r.structuredContent, _meta: r._meta, isError: r.isError };
      });
      await page.setContent(HARNESS);
      await page.evaluate(name => { window.hostName = name; }, hostName);
      const reload = async () => {
        const r = result ? await result() : await call("present_visual", { imageId });
        await page.evaluate(([h, res, g]) => (g ? window.loadGlobals : window.load)(h, res), [widget, { structuredContent: r.structuredContent, _meta: r._meta, content: r.content }, globals]);
      };
      await reload();
      const shot = async (name) => { if (shotsDir) { await mkdir(shotsDir, { recursive: true }); await page.screenshot({ path: join(shotsDir, name + ".png") }); } };
      return { page, frame: page.frameLocator("#w"), errors, reload, shot, net };
    },
    async close() { await browser?.close(); await client.close().catch(() => {}); server.kill(); casProc?.kill(); },
  };
}
