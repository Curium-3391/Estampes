// Appended to widgets that have no size reporting of their own. MCP Apps hosts
// (Claude) size the frame from ui/notifications/size-changed; without it the
// frame keeps the default 150px and the rest of the widget is cut off.
(() => {
  if (typeof ResizeObserver !== "function") return;
  let watching = false, queued = false, last = "";
  const send = () => {
    queued = false;
    // Measure the content, not the frame: html would otherwise fill the viewport.
    const root = document.documentElement, prev = root.style.height;
    root.style.height = "max-content";
    const height = Math.ceil(root.getBoundingClientRect().height), width = Math.ceil(root.scrollWidth);
    root.style.height = prev;
    const key = width + "x" + height;
    if (!height || key === last) return;
    last = key;
    window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width, height } }, "*");
    try { window.openai?.notifyIntrinsicHeight?.(height); } catch {}
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(send); } };
  window.addEventListener("message", (event) => {
    if (watching || event.source !== window.parent || !event.data?.result?.protocolVersion) return;
    watching = true; // the answer to ui/initialize
    // Next task: the widget has sent ui/notifications/initialized by then.
    setTimeout(() => { new ResizeObserver(schedule).observe(document.body); schedule(); }, 0);
  });
})();
