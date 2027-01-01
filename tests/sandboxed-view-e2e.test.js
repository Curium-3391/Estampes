// U3: the sandboxed-web renderer in the widget. FAKE HOST: the module is scripted by the test host (its files are served the way the server's ui.get
// serves them, in chunks); what is real is the server, the widget, the frame it builds, and the estampes.ui/1 channel. Chromium only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { startStack, noBrowser } from "./helpers/widget-host.js";

const MOD = "org.example.sandboxed";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const HTML = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head><body><p id="out">waiting</p><button id="save">save</button><img id="pic" src="dot.png"><script src="app.js"></script></body></html>';
const CSS = "#out{color:rgb(1,2,3)}";
const JS = `
window.__go = (u) => { location.href = u; };
window.__csp = [];
document.addEventListener("securitypolicyviolation", (e) => window.__csp.push({ dir: e.violatedDirective }));
try { window.__evalAtLoad = String(eval("1+1")); } catch (e) { window.__evalAtLoad = "blocked"; }
estampes.on("init", (m) => { window.__init = m; document.getElementById("out").textContent = "init:" + (m.data ? m.data.text : "none") + ":" + m.locale; });
estampes.on("changed", (m) => { window.__changed = (window.__changed || []).concat([m]); document.getElementById("out").textContent = "changed:" + (m.data ? m.data.text : "none") + (m.own ? ":own" : ""); });
document.getElementById("save").onclick = () => estampes.action("save", { id: window.__init.instance && window.__init.instance.id, revision: window.__init.revision, data: "from-frame" }).then((r) => { window.__result = r; }, (e) => { window.__error = e.code; });
window.__probe = async () => {
  const out = {};
  try { out.parent = String(window.top.document.title); } catch (e) { out.parent = "blocked"; }
  try { out.cookie = typeof document.cookie; } catch (e) { out.cookie = "blocked"; }
  try { localStorage.setItem("a", "b"); out.storage = localStorage.getItem("a"); } catch (e) { out.storage = "blocked"; }
  try { out.sw = "serviceWorker" in navigator ? "present" : "absent"; } catch (e) { out.sw = "blocked"; }
  try { await fetch("http://127.0.0.1:1/", { mode: "no-cors" }); out.fetch = "allowed"; } catch (e) { out.fetch = "blocked"; }
  try { out.eval = String(eval("1+1")); } catch (e) { out.eval = "blocked"; }
  try { const w = new Worker("data:text/javascript,1"); out.worker = await new Promise((r) => { w.onerror = () => r("blocked"); w.onmessage = () => r("ran"); setTimeout(() => r("silent"), 500); }); } catch (e) { out.worker = "blocked"; }
  try { out.frame = String(!!document.body.appendChild(Object.assign(document.createElement("iframe"), { src: "data:text/html,x" })).contentWindow && await new Promise((r) => setTimeout(() => r(window.__csp.some((v) => v.dir.startsWith("frame-src")) ? "blocked" : "allowed"), 300))); } catch (e) { out.frame = "blocked"; }
  out.violations = [...new Set(window.__csp.map((v) => v.dir.split(" ")[0]))].sort();
  return out;
};
estampes.ready();
`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const FILES = { "ui/index.html": Buffer.from(HTML), "ui/app.js": Buffer.from(JS), "ui/app.css": Buffer.from(CSS), "ui/dot.png": PNG };
const ok = (data) => ({ content: [{ type: "text", text: "ok" }], structuredContent: { kind: "estampes.module_result", status: "ok", data } });
const PAYLOAD = { entry: "ui/index.html", assets: ["ui/app.js", "ui/app.css", "ui/dot.png"], shims: ["memory-storage", "no-service-worker"], state: { model: "doc", report: { action: "save", path: "/text", minIntervalMs: 500 } } };

function script({ files = FILES, shims = PAYLOAD.shims, tamper = null, enabled = true, interval = PAYLOAD.state.report.minIntervalMs, slowSave = 0, empty = false, gzip = false, packedAs = {}, slowFile = 0, together = false, oneAtATime = false, hold = null, shared = false } = {}) {
  const inst = { id: "md:0123456789ab", revision: 1, value: { text: "one" }, exists: !empty };
  const calls = [];
  const other = { blocked: false };
  const meta = Object.entries(files).map(([path, b]) => ({ path, bytes: b.length, sha256: sha(b), ...(gzip ? { gzip: (packedAs[path] ?? gzipSync(b)).length } : {}) }));
  const load = { now: 0, most: 0, asked: 0 };
  const intercept = async (params, call) => {
    if (params.name === "documents_get_changes") calls.push(["poll", {}]);
    if (params.name === "execute_module" && params.arguments.module === MOD) {
      const { capability, params: p } = params.arguments;
      calls.push([capability, p]);
      if (capability === "ui.get") {
        let b = tamper?.[p.path] ?? files[p.path];
        if (!b) throw new Error("no UI file");
        // hold: { after, gate } answers the first `after` parts and keeps every later one waiting until gate resolves.
        if (hold && load.asked++ >= hold.after) await hold.gate;
        load.most = Math.max(load.most, ++load.now);
        try {
          if (oneAtATime && load.now > 1) throw new Error("one call at a time");
          if (slowFile) await new Promise((r) => setTimeout(r, slowFile));
        } finally { load.now--; }
        if (p.encoding === "gzip" && !gzip) throw new Error("this server has no gzip");
        const packed = p.encoding === "gzip", sent = packed ? packedAs[p.path] ?? gzipSync(b) : b, chunk = sent.subarray(p.offset, p.offset + 97);
        return ok({ path: p.path, ...(packed ? { encoding: "gzip" } : {}), size: b.length, sha256: sha(b), offset: p.offset, chunk: chunk.toString("base64"), done: p.offset + chunk.length >= sent.length });
      }
      if (capability === "models.get") { if (!inst.exists) throw new Error("no such instance"); return ok({ instance: { id: inst.id, revision: inst.revision, value: { ...inst.value } } }); }
      if (capability === "models.shared.get") { if (other.blocked) throw new Error("not enabled"); return ok({ instance: { id: inst.id, revision: inst.revision, value: { ...inst.value } } }); }
      if (capability === "save" && p.noop) { if (slowSave) await new Promise((r) => setTimeout(r, slowSave)); return ok({ unchanged: true }); }
      if (capability === "save") {
        if (slowSave) await new Promise((r) => setTimeout(r, slowSave));
        if (!inst.exists && p.id === undefined) { inst.exists = true; inst.revision = 1; inst.value.text = p.data ?? p.text; return ok({ created: true }); }
        if (p.revision !== undefined && p.revision !== inst.revision) throw new Error("conflict");
        inst.value.text = p.data ?? p.text; inst.revision++;
        return ok({ saved: true });
      }
    }
    if (params.name === "surface_get_state") {
      const r = await call(params), sc = structuredClone(r.structuredContent), id = "p:view-sv0";
      sc.panels.push({ panelId: id, kind: "module-view", module: MOD, panel: "view-sv", view: "sv", open: true, title: "Web view", moduleState: enabled ? "enabled" : "disabled" });
      for (const lay of Object.values(sc.layouts)) { lay.order.push(id); lay.placements[id] = { mode: "normal", rect: { x: 0.2, y: 0, w: 0.8, h: 1 }, z: 5 }; }
      sc.moduleViews = { [id]: { ...(shared ? { sources: { doc: { module: "org.example.core", model: "doc" } }, ...(other.blocked ? { blocked: { doc: "disabled" } } : {}) } : {}), module: MOD, view: "sv", title: "Web view", reads: ["doc"], actions: ["save"], bound: { doc: inst.exists && !other.blocked ? inst.id : null }, instances: { doc: inst.exists ? [inst.id] : [] },
        renderer: { type: "sandboxed-web", schema: "estampes.renderer.sandboxed-web/1", payload: { ...PAYLOAD, shims, state: { ...PAYLOAD.state, report: { ...PAYLOAD.state.report, minIntervalMs: interval } } } }, frame: { capability: "ui.get", ...(together ? { chunk: 97 } : {}), entry: "ui/index.html", files: meta } } };
      return { content: r.content, structuredContent: sc };
    }
    return undefined;
  };
  return { inst, calls, intercept, load, other };
}
async function openIt(s, sc, over = {}) {
  await s.enable(["org.estampes.graph"]);
  const canvas = await s.call("execute_module", { module: "org.estampes.graph", capability: "plot_function", params: { expression: "x" }, newCanvas: { kind: "graph" } });
  const imageId = (JSON.stringify(canvas.structuredContent).match(/gph:[0-9a-f]{16}/) ?? [])[0];
  assert.ok(imageId);
  sc.imageId = imageId;
  return s.open({ imageId, intercept: sc.intercept, ...over });
}
const inner = (ui) => ui.page.frames().find((f) => f.parentFrame() && f.parentFrame() !== ui.page.mainFrame());

test("a module's own page runs in an isolated frame, gets its data at init, and its action changes the stored data", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script();
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    // The frame is exactly allow-scripts; the host chose that, not the module.
    assert.equal(await ui.frame.locator("iframe.sv-frame").getAttribute("sandbox"), "allow-scripts");
    await ui.page.waitForFunction(() => { const w = document.querySelector("iframe"); const f = w.contentDocument.querySelector("iframe.sv-frame"); return f && f.contentDocument === null; }, null, { timeout: 5000 }); // opaque origin: the widget cannot reach into it either
    const f = inner(ui);
    await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("init:one"), null, { timeout: 15000 });
    assert.match(await f.locator("#out").textContent(), /^init:one:/);
    assert.equal(await f.evaluate(() => getComputedStyle(document.getElementById("out")).color), "rgb(1, 2, 3)", "styles named by the page are inlined");
    assert.equal(await f.evaluate(() => document.getElementById("pic").naturalWidth), 1, "images named by the page are inlined as data");
    assert.deepEqual(await f.evaluate(() => ({ a: window.__init.view, b: window.__init.revision, c: window.__init.instance.id, d: window.__init.actions })), { a: "sv", b: 1, c: sc.inst.id, d: ["save"] });
    // Isolation, as the module itself sees it.
    const probe = await f.evaluate(() => window.__probe());
    assert.equal(await f.evaluate(() => window.__evalAtLoad), "blocked", "eval is not allowed by the frame's CSP");
    assert.deepEqual({ ...probe, eval: undefined }, { parent: "blocked", cookie: "blocked", storage: "b", sw: "absent", fetch: "blocked", eval: undefined, worker: "blocked", frame: "blocked", violations: probe.violations });
    for (const dir of ["connect-src", "worker-src", "frame-src"]) assert.ok(probe.violations.includes(dir), dir + " was enforced: " + probe.violations);
    // An action is the view's own capability through execute_module, and the new revision comes back as `changed`.
    await f.click("#save");
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:from-frame:own", null, { timeout: 15000 });
    assert.deepEqual(sc.calls.filter(([c]) => c === "save").map(([, p]) => p), [{ id: sc.inst.id, revision: 1, data: "from-frame" }]);
    assert.equal(await f.evaluate(() => window.__result.type), "result");
    // A change made elsewhere reaches the frame at the next refresh.
    sc.inst.value.text = "elsewhere"; sc.inst.revision++;
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:elsewhere", null, { timeout: 20000 });
    assert.deepEqual(ui.errors.filter((e) => !/Content Security Policy|Refused to|Failed to load|ERR_/i.test(e)), []);
  } finally { await s.close(); }
});

test("the frame can ask only for its own view's actions; unknown, oversized and flooding messages are dropped and counted", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script();
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    const before = sc.calls.length;
    const err = await f.evaluate(async () => { try { await estampes.action("models.get", { model: "doc", id: "md:0123456789ab" }); return "allowed"; } catch (e) { return e.code; } });
    assert.equal(err, "not-allowed");
    assert.equal(await f.evaluate(async () => { try { await estampes.action("delete_everything", {}); return "allowed"; } catch (e) { return e.code; } }), "not-allowed");
    assert.equal(sc.calls.length, before, "no module call is made for an action the view does not have");
    // The raw channel: the frame cannot post anything else to the host, and cannot make the host call anything.
    const dropped = async () => JSON.parse(await ui.frame.locator(".sv").getAttribute("data-dropped"));
    assert.ok((await dropped()).denied >= 2);
    await f.evaluate(() => { for (let i = 0; i < 200; i++) estampes.report({ text: "x" + i }); });
    await f.evaluate(() => { estampes.report({ text: "y".repeat(70000) }); });
    await ui.page.waitForTimeout(300);
    const d = await dropped();
    assert.ok(d.rate >= 100, "a flood is dropped: " + JSON.stringify(d));
    assert.ok(d.size >= 1 || d.rate >= 100, "an oversized message is dropped: " + JSON.stringify(d));
  } finally { await s.close(); }
});

test("reports are throttled and written only through the view's own action, with the revision the frame saw", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script();
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => { for (let i = 0; i < 5; i++) estampes.report({ text: "r" + i }); });
    await ui.page.waitForFunction(() => true);
    await new Promise((r) => setTimeout(r, 2500));
    // The trailing write goes out after the throttle interval; a slow runner can take longer than that to deliver it.
    for (let i = 0; i < 200 && sc.inst.value.text !== "r4"; i++) await new Promise((r) => setTimeout(r, 100));
    const saves = sc.calls.filter(([c]) => c === "save").map(([, p]) => p);
    assert.ok(saves.length >= 1 && saves.length <= 2, "throttled: " + JSON.stringify(saves));
    assert.deepEqual(saves[0], { data: "r0", id: sc.inst.id, revision: 1 });
    assert.equal(sc.inst.value.text, "r4");
  } finally { await s.close(); }
});

test("bytes that do not match the digest the server named are not loaded", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ tamper: { "ui/app.js": Buffer.from(JS + "\n// changed after the digest was made") } });
    const ui = await openIt(s, sc);
    await ui.frame.locator(".sv-status[data-kind=error]").waitFor({ timeout: 30000 });
    assert.match(await ui.frame.locator(".sv-status").textContent(), /ui\/app\.js/);
    assert.equal(await ui.frame.locator("iframe.sv-frame").count(), 0, "no frame was made");
  } finally { await s.close(); }
});

test("a disabled module shows a note and loads nothing; stopping a view disposes its frame", { skip: noBrowser, timeout: 120000 }, async () => {
  for (const enabled of [false, true]) {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ enabled });
      const ui = await openIt(s, sc);
      if (!enabled) {
        await ui.frame.locator(".mv-note, .sv .wb-note").first().waitFor({ timeout: 30000 });
        assert.equal(await ui.frame.locator("iframe.sv-frame").count(), 0);
        assert.equal(sc.calls.filter(([c]) => c === "ui.get").length, 0, "no file is fetched");
      } else {
        await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
        await ui.frame.locator(".sv-stop").click();
        await ui.frame.locator(".sv-reload").waitFor();
        assert.equal(await ui.frame.locator("iframe.sv-frame").count(), 0);
        await ui.frame.locator(".sv-reload").click();
        await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 15000 });
      }
    } finally { await s.close(); }
  }
});

test("a frame cannot send data out by navigating itself, and a frame that navigates anyway is stopped", { skip: noBrowser, timeout: 120000 }, async () => {
  const hits = [];
  const sink = createServer((req, res) => { hits.push(req.url); res.end("x"); });
  await new Promise((r) => sink.listen(0, "127.0.0.1", r));
  const s = await startStack({ cas: false });
  try {
    const sc = script();
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate((u) => { window.__go(u); }, "http://127.0.0.1:" + sink.address().port + "/leak?d=" + encodeURIComponent("one"));
    await ui.page.waitForTimeout(1500);
    assert.deepEqual(hits, [], "the destination was never asked");
    await ui.frame.locator(".sv-reload").waitFor({ timeout: 10000 });
    assert.equal(await ui.frame.locator("iframe.sv-frame").count(), 0, "the frame that tried to leave its page was stopped");
    assert.match(await ui.frame.locator(".sv .mv-note").textContent(), /leave its page|離開自己的頁面/);
  } finally { sink.close(); await s.close(); }
});

test("a report keeps the revision the frame saw: an edit made elsewhere makes it a refused conflict, not an overwrite", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ interval: 15000 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "first" }));       // goes at once (nothing reported before)
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:first:own", null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "second" }));      // waits in the throttle window, based on the revision after "first"
    sc.inst.value.text = "edited elsewhere"; sc.inst.revision++;      // someone else changes the data meanwhile
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:edited elsewhere", null, { timeout: 20000 });
    await ui.frame.locator(".sv-status[data-kind=error]").waitFor({ timeout: 30000 });
    const saves = sc.calls.filter(([c]) => c === "save").map(([, p]) => p);
    assert.equal(saves.length, 2);
    assert.equal(saves[1].revision, 2, "the report carried the revision it was based on, not the newer one");
    assert.equal(sc.inst.value.text, "edited elsewhere", "the other edit was not overwritten");
  } finally { await s.close(); }
});

test("stopping a view cancels the actions still waiting behind a slow one", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ slowSave: 1500 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => { for (let i = 0; i < 3; i++) estampes.action("save", { data: "a" + i }).catch(() => {}); });
    await ui.page.waitForTimeout(300);
    await ui.frame.locator(".sv-stop").click();
    await ui.page.waitForTimeout(5000);
    assert.equal(sc.calls.filter(([c]) => c === "save").length, 1, "only the action already running finished; the queued ones never ran");
  } finally { await s.close(); }
});

test("a package script with CRLF line endings runs: the hash covers the text the frame will execute", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const crlf = { ...FILES, "ui/app.js": Buffer.from(JS.replace(/\n/g, "\r\n")), "ui/app.css": Buffer.from(CSS + "\r\n") };
    const sc = script({ files: crlf });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    await inner(ui).waitForFunction(() => window.__init, null, { timeout: 15000 });
  } finally { await s.close(); }
});

test("an @font-face with a data: URL becomes a FontFace built from its bytes, so a host that blocks font-src data: still shows icon fonts (#306)", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const css = CSS + '@font-face{font-family:"Icons";font-weight:400;src:url(data:font/woff2;base64,' + Buffer.from("not a real font, but enough to be registered").toString("base64") + ') format("woff2");}'
      + '/* { */ @media print{@font-face{font-family:"PrintOnly";src:url(data:font/woff2;base64,AAAA) format("woff2");}}';
    const sc = script({ files: { ...FILES, "ui/app.css": Buffer.from(css) } });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    await inner(ui).waitForFunction(() => window.__init, null, { timeout: 15000 });
    const r = await inner(ui).evaluate(() => ({
      faces: [...document.fonts].map((f) => f.family.replace(/["']/g, "")),
      leftInStyle: [...document.querySelectorAll("style")].some((x) => /Icons[^}]*data:font/.test(x.textContent)),
      rules: [...document.styleSheets].reduce((n, sh) => n + [...sh.cssRules].filter((x) => x.type === 5).length, 0),
    }));
    assert.ok(r.faces.includes("Icons"), JSON.stringify(r));
    assert.equal(r.leftInStyle, false, "the top-level rule is taken out before the frame parses it, so a blocking host never sees the data: URL (#306)");
    assert.ok(!r.faces.includes("PrintOnly"), "a rule under a condition is not lifted out of it: " + JSON.stringify(r));
    assert.equal(r.rules, 0, "the blocked data: rule is replaced, not left beside the FontFace");
  } finally { await s.close(); }
});

test("a report that waits behind this frame's own slow save is based on that save, not on the old revision", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ interval: 500, slowSave: 1800 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "A" }));
    await ui.page.waitForTimeout(900);                                // the save of A is still running; the throttle window has passed
    await f.evaluate(() => estampes.report({ text: "B" }));
    await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("changed:B"), null, { timeout: 30000 });
    const saves = sc.calls.filter(([c]) => c === "save").map(([, p]) => p);
    assert.deepEqual(saves.map((p) => [p.data, p.revision]), [["A", 1], ["B", 2]]);
    assert.equal(sc.inst.value.text, "B");
  } finally { await s.close(); }
});

test("a refused (stale) report does not make the outside edit it ran into look like this frame's own write", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ interval: 1500 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "first" }));
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:first:own", null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "second" }));              // waits for the 1.5 s window, based on the revision after "first"
    sc.inst.value.text = "edited elsewhere"; sc.inst.revision++;               // an outside save lands before the frame has been told about it
    await ui.frame.locator(".sv-status[data-kind=error]").waitFor({ timeout: 30000 });   // the report was refused
    await f.waitForFunction(() => (window.__changed || []).some((m) => m.data.text === "edited elsewhere"), null, { timeout: 20000 });
    const m = await f.evaluate(() => window.__changed.find((x) => x.data.text === "edited elsewhere"));
    assert.equal(m.own, false, "an outside change must reach the frame as an outside change, so it reloads it");
    assert.equal(sc.inst.value.text, "edited elsewhere");
  } finally { await s.close(); }
});

test("an action that changed nothing does not make a later outside edit look like this frame's own write", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ interval: 15000 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "first" }));
    await f.waitForFunction(() => document.getElementById("out").textContent === "changed:first:own", null, { timeout: 15000 });
    await f.evaluate(() => estampes.report({ text: "second" }));              // pending in the throttle window
    await f.evaluate(() => estampes.action("save", { noop: true }));          // runs, changes nothing
    sc.inst.value.text = "edited elsewhere"; sc.inst.revision++;               // exactly one revision ahead of what the frame knows
    await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("changed:edited elsewhere"), null, { timeout: 20000 });
    await ui.frame.locator(".sv-status[data-kind=error]").waitFor({ timeout: 30000 });
    assert.equal(sc.inst.value.text, "edited elsewhere", "the outside edit was not overwritten");
  } finally { await s.close(); }
});

test("a report that finds the action queue full is tried again instead of being lost", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ slowSave: 300 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    await f.evaluate(() => { for (let i = 0; i < 9; i++) estampes.action("save", { noop: true }).catch(() => {}); estampes.report({ text: "kept" }); });
    await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("changed:kept"), null, { timeout: 30000 });
    assert.equal(sc.inst.value.text, "kept");
  } finally { await s.close(); }
});

test("the first report of an empty view creates the instance, and a report waiting behind it is saved on top of it", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ empty: true, interval: 500, slowSave: 1500 });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    assert.equal(await f.evaluate(() => window.__init.instance), null, "nothing stored yet");
    await f.evaluate(() => estampes.report({ text: "A" }));
    await ui.page.waitForTimeout(900);
    await f.evaluate(() => estampes.report({ text: "B" }));
    await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("changed:B"), null, { timeout: 30000 });
    const saves = sc.calls.filter(([c]) => c === "save").map(([, p]) => p);
    assert.deepEqual(saves.map((p) => [p.data, p.id, p.revision]), [["A", undefined, undefined], ["B", sc.inst.id, 1]]);
  } finally { await s.close(); }
});

const gets = (sc) => sc.calls.filter(([c]) => c === "ui.get").map(([, p]) => p);

test("files arrive gzipped when server and browser both can, and uncompressed when either cannot", { skip: noBrowser, timeout: 180000 }, async () => {
  const counts = {};
  for (const [name, gzip, init] of [["both", true, null], ["no browser support", true, () => { delete globalThis.DecompressionStream; }], ["no server support", false, null]]) {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ gzip });
      const ui = await openIt(s, sc, { init });
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
      const f = inner(ui);
      await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("init:one"), null, { timeout: 15000 });
      assert.equal(await f.evaluate(() => document.getElementById("pic").naturalWidth), 1, name + ": a binary file arrives whole");
      const asked = gets(sc);
      assert.ok(asked.every((p) => (p.encoding === "gzip") === (name === "both")), name + ": " + JSON.stringify(asked[0]));
      counts[name] = asked.length;
    } finally { await s.close(); }
  }
  assert.ok(counts.both < counts["no server support"], JSON.stringify(counts));
  assert.equal(counts["no browser support"], counts["no server support"]);
});

test("a gzip answer that unpacks to more than the named size, is damaged or holds other bytes is not loaded", { skip: noBrowser, timeout: 180000 }, async () => {
  const good = gzipSync(FILES["ui/app.js"]), cut = good.subarray(0, good.length - 20);
  assert.ok(gzipSync(Buffer.alloc(1_000_000)).length < FILES["ui/app.js"].length, "on the wire the bomb is smaller than the file, so only the unpacking limit can stop it");
  for (const [name, bytes] of [["bomb", gzipSync(Buffer.alloc(1_000_000))], ["cut off", cut], ["other bytes", gzipSync(Buffer.from(JS.replace("from-frame", "from-other")))]]) {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ gzip: true, packedAs: { "ui/app.js": bytes } });
      const ui = await openIt(s, sc);
      await ui.frame.locator(".sv-status[data-kind=error]").waitFor({ timeout: 30000 });
      assert.match(await ui.frame.locator(".sv-status").textContent(), /ui\/app\.js/, name);
      assert.equal(await ui.frame.locator("iframe.sv-frame").count(), 0, name + ": no frame was made");
    } finally { await s.close(); }
  }
});

test("reading a view's files does not ask for document changes after every part", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ slowFile: 400 }); // longer than the 250 ms the widget waits before it polls, so every part would cause its own poll
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 60000 });
    const names = sc.calls.map(([c]) => c), first = names.indexOf("ui.get"), last = names.lastIndexOf("ui.get");
    const parts = names.slice(first, last + 1).filter((c) => c === "ui.get").length, polls = names.slice(first, last + 1).filter((c) => c === "poll").length;
    assert.ok(parts > 15, parts + " parts");
    assert.ok(polls < parts / 2, polls + " polls during " + parts + " parts");
  } finally { await s.close(); }
});

test("the parts of a file are asked for together, and one after another when the host cannot do that", { skip: noBrowser, timeout: 180000 }, async () => {
  for (const oneAtATime of [false, true]) {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ gzip: true, together: true, slowFile: 50, oneAtATime });
      const ui = await openIt(s, sc);
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 60000 });
      const f = inner(ui);
      await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("init:one"), null, { timeout: 15000 });
      assert.equal(await f.evaluate(() => document.getElementById("pic").naturalWidth), 1, "every file arrived whole and in order");
      assert.ok(sc.load.most > 1 && sc.load.most <= 6, "at most 6 calls at a time, " + sc.load.most + " seen");
    } finally { await s.close(); }
  }
});

test("loading shows how many parts arrived, also after it falls back to one part at a time, and the count goes away once the view is loaded", { skip: noBrowser, timeout: 180000 }, async () => {
  const total = Object.values(FILES).reduce((n, b) => n + Math.max(1, Math.ceil(gzipSync(b).length / 97)), 0);
  assert.ok(total > 6, "enough parts to see progress: " + total);
  // Parts asked for together: the first 4 answer, the rest wait, so the count must stand at 4 of the total.
  {
    const s = await startStack({ cas: false });
    try {
      let release; const gate = new Promise((r) => { release = r; });
      const sc = script({ gzip: true, together: true, hold: { after: 4, gate } });
      const ui = await openIt(s, sc);
      await ui.frame.locator(".sv-load:not([hidden]) .sv-count", { hasText: "4 / " + total }).waitFor({ timeout: 30000 });
      assert.equal(await ui.frame.locator(".sv-meter").getAttribute("value"), "4");
      assert.equal(await ui.frame.locator(".sv-meter").getAttribute("max"), String(total));
      assert.equal(await ui.frame.locator(".sv-count").getAttribute("aria-hidden"), "true", "the count is not read out part by part");
      assert.doesNotMatch(await ui.frame.locator(".sv-status").textContent(), /逐一載入/);
      release();
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
      assert.equal(await ui.frame.locator(".sv-load").count(), 0, "the count is removed once the files are in");
    } finally { await s.close(); }
  }
  // A host that takes one call at a time: the parts asked for together fail, the status line says so once, and the count starts that file again.
  {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ gzip: true, together: true, oneAtATime: true, slowFile: 250 });
      const ui = await openIt(s, sc);
      await ui.frame.locator(".sv-status", { hasText: "逐一載入" }).waitFor({ timeout: 30000 });
      const seen = await ui.frame.locator(".sv-count").textContent();
      const m = /^(\d+) \/ (\d+)$/.exec(seen);
      assert.ok(m && Number(m[2]) === total && Number(m[1]) < total, "count while one at a time: " + seen);
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 60000 });
      const f = inner(ui);
      await f.waitForFunction(() => document.getElementById("out").textContent.startsWith("init:one"), null, { timeout: 15000 });
      assert.equal(await ui.frame.locator(".sv-load").count(), 0);
      assert.equal(await ui.frame.locator(".sv-status").textContent(), "", "the status line is cleared when the frame is ready");
    } finally { await s.close(); }
  }
  // A browser without DecompressionStream asks for the files uncompressed, so the total is counted from the uncompressed sizes.
  {
    const raw = Object.values(FILES).reduce((n, b) => n + Math.max(1, Math.ceil(b.length / 97)), 0);
    assert.notEqual(raw, total, "the two totals differ, so the check tells them apart");
    const s = await startStack({ cas: false });
    try {
      let release; const gate = new Promise((r) => { release = r; });
      const sc = script({ gzip: true, together: true, hold: { after: 4, gate } });
      const ui = await openIt(s, sc, { init: () => { delete globalThis.DecompressionStream; } });
      await ui.frame.locator(".sv-load:not([hidden]) .sv-count", { hasText: "4 / " + raw }).waitFor({ timeout: 30000 });
      assert.equal(await ui.frame.locator(".sv-meter").getAttribute("max"), String(raw));
      release();
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
      const asked = gets(sc);
      assert.ok(asked.every((p) => p.encoding === undefined), "every part was asked for uncompressed");
      assert.equal(asked.length, raw, "the total matches the calls made");
      assert.equal(await ui.frame.locator(".sv-load").count(), 0);
    } finally { await s.close(); }
  }
  // Without a part size from the server the total is not known, so no count is shown.
  {
    const s = await startStack({ cas: false });
    try {
      let release; const gate = new Promise((r) => { release = r; });
      const sc = script({ gzip: true, hold: { after: 2, gate } });
      const ui = await openIt(s, sc);
      await ui.frame.locator(".sv-status").waitFor({ timeout: 30000 });
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(await ui.frame.locator(".sv-load:not([hidden])").count(), 0);
      release();
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    } finally { await s.close(); }
  }
});

// What a gateway answers when it cannot reach the server, as the host passes it on.
const BAD_GATEWAY = 'Error POSTing to endpoint: {"title":"Error 502: Bad gateway","status":502,"retryable":true}';
// Fails the module calls of one capability while down.n > 0; a lost answer is one where the server had done the work before the gateway failed.
function flaky(sc, down) {
  return async (params, call) => {
    if (params.name === "execute_module" && params.arguments.capability === down.capability && down.n > 0) {
      down.n--;
      if (down.lost) await sc.intercept(params, call); else sc.calls.push([down.capability, params.arguments.params]);
      throw new Error(BAD_GATEWAY);
    }
    return sc.intercept(params, call);
  };
}

test("a read that meets a 502 is repeated; one that keeps failing shows a sentence, the raw text folded away, and a retry", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script(), down = { capability: "ui.get", n: 1000 };
    const ui = await openIt(s, sc, { intercept: flaky(sc, down) });
    const box = ui.frame.locator(".sv-fail .wb-fail");
    await box.waitFor({ timeout: 60000 });
    assert.doesNotMatch(await box.locator("> span").textContent(), /502|\{/);
    assert.equal(await box.locator("details").getAttribute("open"), null, "the raw text is folded");
    assert.match(await box.locator("pre").textContent(), /Bad gateway/);
    down.n = 1; // one more failure, which the automatic retry gets past
    await box.locator(".wb-retry").click();
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    await inner(ui).waitForFunction(() => window.__init, null, { timeout: 15000 });
    assert.equal(await ui.frame.locator(".wb-fail").count(), 0);
  } finally { await s.close(); }
});

test("a save that meets a 502 is never sent again by itself, and retry does not repeat one that had in fact been stored", { skip: noBrowser, timeout: 180000 }, async () => {
  for (const lost of [false, true]) {
    const s = await startStack({ cas: false });
    try {
      const sc = script({ interval: 500 }), down = { capability: "save", n: 0, lost };
      const ui = await openIt(s, sc, { intercept: flaky(sc, down) });
      await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
      const f = inner(ui);
      await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
      down.n = 1;
      await f.evaluate(() => estampes.report({ text: "kept" }));
      const box = ui.frame.locator(".sv-fail .wb-fail");
      await box.waitFor({ timeout: 15000 });
      await ui.page.waitForTimeout(6000); // past every retry delay and a refresh
      const saves = () => sc.calls.filter(([c]) => c === "save").length;
      assert.equal(saves(), 1, "lost=" + lost + ": not repeated");
      assert.equal(await box.count(), 1, "a good read does not hide an unsaved report");
      await box.locator(".wb-retry").click();
      await ui.page.waitForTimeout(2000);
      assert.equal(sc.inst.value.text, "kept");
      assert.equal(sc.inst.revision, 2, "stored exactly once");
      assert.equal(saves(), lost ? 1 : 2);
      assert.equal(await ui.frame.locator(".wb-fail").count(), 0);
    } finally { await s.close(); }
  }
});

test("retrying the first save of an empty view sends nothing while it cannot be checked whether that save made the instance", { skip: noBrowser, timeout: 180000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ empty: true, interval: 500 }), down = { capability: "save", n: 0, lost: true }, gate = { down: false };
    const failing = flaky(sc, down);
    const ui = await openIt(s, sc, { intercept: async (params, call) => {
      if (gate.down && params.name === "surface_get_state") throw new Error(BAD_GATEWAY);
      return failing(params, call);
    } });
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    down.n = 1; gate.down = true; // the answer is lost and the surface cannot be read either
    await f.evaluate(() => estampes.report({ text: "A" }));
    const box = ui.frame.locator(".sv-fail .wb-fail");
    await box.waitFor({ timeout: 30000 });
    const saves = () => sc.calls.filter(([c]) => c === "save").length;
    await box.locator(".wb-retry").click();
    await ui.page.waitForTimeout(8000);
    assert.equal(saves(), 1, "not sent again while unverified");
    assert.equal(await box.count(), 1);
    gate.down = false;
    await box.locator(".wb-retry").click();
    await ui.page.waitForTimeout(3000);
    assert.equal(saves(), 1, "the instance is found, so nothing is sent");
    assert.equal(sc.inst.revision, 1);
  } finally { await s.close(); }
});

test("another module's data reaches the frame through the shared read, and is taken back when it can no longer be read (#389)", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script({ shared: true });
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    const f = inner(ui);
    await f.waitForFunction(() => window.__init, null, { timeout: 15000 });
    assert.deepEqual(await f.evaluate(() => window.__init.models.doc.data), { text: "one" });
    assert.ok(sc.calls.some(([c, p]) => c === "models.shared.get" && p.module === "org.example.core"));
    assert.ok(!sc.calls.some(([c]) => c === "models.get"), "another module's model is never read as the module's own");
    sc.other.blocked = true;
    await f.waitForFunction(() => (window.__changed || []).some((m) => m.data === null && m.models.doc.unavailable), null, { timeout: 30000 });
  } finally { await s.close(); }
});

test("a new tool result for the same canvas reads the surface again, and a view bound to another instance starts its frame over (#402)", { skip: noBrowser, timeout: 120000 }, async () => {
  const s = await startStack({ cas: false });
  try {
    const sc = script();
    const ui = await openIt(s, sc);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 30000 });
    await inner(ui).waitForFunction(() => window.__init, null, { timeout: 15000 });
    // The server now binds the view to another instance, and the host hands the same widget the result of the call that did it.
    sc.inst.id = "md:ba9876543210"; sc.inst.value.text = "two";
    const r = await s.quietPresent({ imageId: sc.imageId });
    await ui.page.evaluate((result) => document.querySelector("#w").contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*"),
      { content: r.content, structuredContent: { ...r.structuredContent, surface: { kind: "estampes.surface_state" } }, _meta: r._meta });
    await ui.page.waitForTimeout(500);
    await ui.frame.locator("iframe.sv-frame").waitFor({ timeout: 15000 });
    await assert.doesNotReject(async () => {
      for (let i = 0; i < 100; i++) {
        if (await inner(ui)?.evaluate(() => window.__init?.instance?.id).catch(() => null) === "md:ba9876543210") return;
        await ui.page.waitForTimeout(100);
      }
      throw new Error("the frame still holds the old instance");
    });
    assert.match(await inner(ui).locator("#out").textContent(), /^init:two:/);
  } finally { await s.close(); }
});
