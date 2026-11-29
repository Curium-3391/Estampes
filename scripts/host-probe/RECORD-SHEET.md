# U0.5 host probe: how to run and where to record

Goal: for each host, learn whether the sandboxed-web renderer is possible and how fast a UI bundle can reach the widget. **Nothing here is a result yet.** Fill a row only with what the probe printed on that host, with the date; leave "not verified" for anything not run.

## Run it (about 10 minutes per host)

1. On a computer with an Estampes checkout and `npm ci` done: `node scripts/host-probe/probe-server.mjs` from the checkout folder (or `ESTAMPES_REPO=<checkout> node <path>/probe-server.mjs`). It listens on `127.0.0.1:8799`, writes `probe-results.jsonl` in the folder you ran it from, and has no access to Estampes data.
2. Make it reachable over https the way you already do for Estampes, for example `cloudflared tunnel --url http://127.0.0.1:8799`.
3. In the host, add `<https-url>/mcp` as a custom connector (separate from your Estampes connector; remove it afterwards).
4. Start a new conversation and ask: "call probe_open". Press **Run all** in the widget, then **Copy results** and paste the text into the host's row below (or send it to Claude). The same JSON is appended to `probe-results.jsonl`.
5. Repeat on each host and device. The host's name, version and browser come from the output (`hostInit`, `widget.userAgent`); add the device and OS by hand.

## What each field means

| Output | Question it answers |
| --- | --- |
| `widget.origin`, `localStorage` | Does the widget frame have its own origin and storage (claude.ai web: yes, it has `allow-same-origin`)? |
| `hostCsp` | The host's CSP, read from a violation report: `frame-src`, `script-src`, `connect-src`. |
| `nested:srcdoc+sandbox`, `blob+sandbox`, `data+sandbox` | Can a nested sandboxed frame run script and talk over a MessageChannel? Child origin must be `null`; storage, parent document and cookies must be blocked. |
| `nested:srcdoc-no-sandbox (security point)` | A frame **without** `sandbox`: if `parentDocument` is readable, such a frame has the widget's power. This is why Estampes will always set `sandbox`. |
| `fetchNoCors` (inside the child) | Whether the nested frame can send a network request at all (`SENT` means the host does not block it; the frame's own CSP will still be required). |
| `bulkTransfer` | Milliseconds for 14 sequential app-only calls of about 93 KB each (the #220 measurement: 14.7 s on claude.ai web), against one call of 256 KB and one of 1300 KB. A very large single call may be refused by a host: record that error. |

## Record

| Host | Version / browser | Device, OS | Date | Nested sandbox frame runs? | Child origin null? | Unsandboxed frame reads parent? | Host CSP frame-src | 14 calls (ms) | One 1300 KB call (ms or error) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude.ai web | Edge 157 (Chromium), from #220 experiment 0b | not recorded | 2026-11-19 | yes | yes | yes (same origin as widget) | `blob: data:` | 14700 (14 calls, 1.29 MB) | not measured | Reporter's measurement, not ours. |
| ChatGPT web | | | | not verified | not verified | not verified | not verified | not verified | not verified | |
| Claude desktop | | | | not verified | not verified | not verified | not verified | not verified | not verified | |
| Claude mobile | | | | not verified | not verified | not verified | not verified | not verified | not verified | |
| ChatGPT mobile | | | | not verified | not verified | not verified | not verified | not verified | not verified | |
| Safari (via claude.ai or ChatGPT web) | | | | not verified | not verified | not verified | not verified | not verified | not verified | non-Chromium |
| Firefox (via claude.ai or ChatGPT web) | | | | not verified | not verified | not verified | not verified | not verified | not verified | non-Chromium |

## Decisions these results feed

- If a host does not run nested sandboxed frames, `sandboxed-web` is unavailable there: the view must show the inert placeholder, and the design must say so per host.
- The fastest transfer that works on every host that matters decides D5 (bundle delivery).
- Whether `frame-src` blocks `blob:`/`data:` decides if the frame is created from `srcdoc` or a blob.
- U3 adds a `frame-src about:` policy to the widget itself so a sandboxed frame cannot navigate away carrying data (verified in local Chromium only). Per host, once U3 is built: does a frame that sets `location.href` to an outside address send a request? Does the widget still load its own `srcdoc` frame with that policy added?

## Tested so far (by Claude, no real host)

The widget logic ran in a local Chromium behind a scripted fake host (nested frames, MessageChannel, report format), and the server answers `initialize` and lists its four tools. That says the probe works; it says nothing about ChatGPT or Claude.
