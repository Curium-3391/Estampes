# Host probe for the sandboxed-web renderer (U0.5)

A small stand-alone MCP server and widget that report, per chat host, whether the `sandboxed-web` renderer is possible (nested sandboxed frames, host CSP, bulk transfer timing). It has no access to Estampes data, is not part of the Estampes server, and ships nothing to users. Results are recorded in [RECORD-SHEET.md](RECORD-SHEET.md); the Traditional Chinese run guide is [README.zh-TW.md](README.zh-TW.md).

```
ESTAMPES_REPO=<checkout with npm ci> node scripts/host-probe/probe-server.mjs   # 127.0.0.1:8799, /mcp
```

Expose it over https (for example `cloudflared tunnel --url http://127.0.0.1:8799`), add `<https-url>/mcp` as a separate custom connector, ask the assistant to call `probe_open`, press **Run all**, then **Copy results**. Anything you could not run is "not verified".

Behaviour that matters when running it:

- The widget sends `ui/initialize` on load and reports its height with `ui/notifications/size-changed`, because some hosts keep the frame hidden until it initializes.
- The widget URI contains a hash of the HTML. claude.ai caches widget HTML by URI, so a changed file needs a new URI; this is automatic.
- A partial report is sent before the bulk transfer, so results survive a host that breaks mid-transfer.

Results from the first run (eight hosts, 2026-11-28) are in issue #220. They support: `srcdoc` frames only, one bulk transfer instead of many calls, `sandbox="allow-scripts"` always, and a CSP inside the frame.
