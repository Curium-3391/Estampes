// The page around the widget: plays the host (the part ChatGPT or Claude
// plays) and shows the conversation with the scripted assistant.
import { createBackend } from "./backend.js";
import { boardSvg, WIDTH, HEIGHT } from "./scene.js";
import { words } from "./script.js";

const locale = globalThis.DEMO_LOCALE;
const frame = document.getElementById("widget");
const log = document.getElementById("log");

async function boardImage() {
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(boardSvg());
  await img.decode();
  const c = document.createElement("canvas");
  c.width = WIDTH; c.height = HEIGHT;
  c.getContext("2d").drawImage(img, 0, 0);
  return { mimeType: "image/png", data: c.toDataURL("image/png").split(",")[1], width: WIDTH, height: HEIGHT };
}

function say(who, text) {
  const p = document.createElement("p");
  p.className = who;
  p.textContent = text;
  log.append(p);
  log.scrollTop = log.scrollHeight;
}

const backend = createBackend({ locale, image: await boardImage() });
const respond = () => setTimeout(() => say("ai", backend.reply()), 600);

addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow) return;
  const m = event.data;
  if (m?.jsonrpc !== "2.0") return;
  const post = (body) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...body }, location.origin);
  if (m.method === "ui/notifications/initialized") { post({ method: "ui/notifications/tool-result", params: backend.opening() }); return; }
  if (m.method === "ui/notifications/size-changed") { if (m.params?.height > 0) frame.style.height = Math.ceil(m.params.height) + "px"; return; }
  if (m.id == null) return;
  if (m.method === "ui/initialize") post({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "estampes-demo", version: "0" }, hostCapabilities: {}, hostContext: { locale } } });
  else if (m.method === "tools/call") post({ id: m.id, result: backend.call(m.params) });
  else {
    post({ id: m.id, result: {} });
    if (m.method === "ui/message") {
      // Only the person's own words are shown; the block after the blank line is for the model.
      say("me", String(m.params?.content?.[0]?.text ?? "").split("\n\n")[0]);
      respond();
    }
  }
});

document.getElementById("look").addEventListener("click", respond);
document.getElementById("reset").addEventListener("click", () => location.reload());
say("ai", words(locale).hello);
frame.src = "widget.html";
