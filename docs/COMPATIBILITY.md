# Compatibility

What has been tried where. This page records evidence, not hopes: a row says **Tested** only when the check was actually run, and says what kind of check it was. "Automated" means our own test suite, which uses a fake host for the widget (`tests/helpers/widget-host.js`) and the MCP SDK client for the protocol; an automated pass is **not** a test in a real ChatGPT conversation.

Labels: **Implemented** (in the code and covered by tests), **Optional** (needs extra setup), **Not tested** (no check run), **Unsupported** (known not to work), **Planned**.

## Clients

"Live" below means a person used the real client. The maintainer's runs are recorded in the changelog; the other runs were done and reported on GitHub by team members, and each covers only what it names, on the Estampes version it names.

| Client | Tools over `/mcp` | Widgets | What was run live |
| --- | --- | --- | --- |
| ChatGPT web | Tested | Canvas and module view tested | Maintainer: the early canvas (0.4.x–0.6.x: images, marks, undo, zoom, layers, paired view), Graph anchors (2026-11-20, [details](#maintainer-sessions-in-chatgpt-web)), the interface languages (2026-11-20, [I18N](I18N.md#verification-status)). Team: a `sandboxed-web` module view, its load time and several bugs ([team reports](#team-reports)) |
| ChatGPT iOS | Tested | Canvas and module view tested | Maintainer: upload, canvas, marks, layers, zoom and paired view on mobile (platform and date not recorded). Team: the circuit module view loads, saves a person's edit and reloads the assistant's (2026-12-03/04), and its voltages were checked (2026-12-12) |
| Claude web | Tested | Canvas, graphs, calculator, Store and module view tested | **Partly tried** in live chats, December 2026: canvas upload, marks, reading the person's edits, graphs, calculator, a Flow run across modules (not the Flow view). Sign-in flow and each newer widget were not checked one by one; attachments are not passed to tools. Team: install, enable and run a signed module in a live chat (2026-11-18); the circuit module view (2026-12-03 to 12-12); view load times on Windows and macOS (2026-12-19) |
| Claude desktop (Windows) | Tested | Module view tested | Team: the circuit module view (2026-12-03 to 12-12). The widget did not appear until the app was fully restarted |
| Claude iOS | Tested | Module view tested | Team: the circuit module view (2026-12-03 to 12-12) |
| RiskChat (desktop MCP host, Windows) | Tested | Not recorded | Team: tool calls with image and Graph canvases (0.20.1). It passed text and image results to the model but not `structuredContent` ([#300](https://github.com/Curium-3391/Estampes/issues/300)), and could not hand over a chat-attached PDF ([#309](https://github.com/Curium-3391/Estampes/issues/309)) |
| LibreChat v0.8.9-rc1 | Tested | Canvas and public image URL tested. Local canvas upload unavailable | See [below](#librechat-v089-rc1) |
| Open WebUI | Streamable HTTP tools reported working | Not tested | See [below](#open-webui) |
| ChatGPT Android and desktop apps, Claude Android, other MCP hosts (IDEs, custom clients) | Plain MCP over Streamable HTTP; automated protocol tests use the MCP SDK client | **Not tested** | A host without MCP Apps support still gets every tool and its text and image results, but no canvas to draw on; the app-only tools are hidden from the model by design. Claude Android was run with the [host probe](#host-probe-for-sandboxed-views) only, not with Estampes |

**Not recorded on any client**, unless a row above says otherwise: workspaces, `.estampes` bundles, the calculator workbench layout, editing the AI's marks, quadrilaterals and text, live updates of an open canvas, the eraser, drawing figures and canvas downloads, region sets, data frames, the Flow view (a Flow itself was run in Claude through the tools), restart persistence in a live chat.

### Team reports

| Date | Who reported | What was run | Result | Source |
| --- | --- | --- | --- | --- |
| 2026-11-18 | @Raymond017055 | Claude (live chat, OAuth sign-in), Estampes `c482353`: a declarative module written from the public guides, installed from the Store, enabled and run on an uploaded photo | Passed after two bugs, since fixed ([#194](https://github.com/Curium-3391/Estampes/issues/194), [#195](https://github.com/Curium-3391/Estampes/issues/195)) | [#199](https://github.com/Curium-3391/Estampes/issues/199) |
| 2026-12-03/04 | @Raymond017055 | Claude web, Claude desktop (Windows), Claude iOS, ChatGPT web, ChatGPT iOS, Estampes `dbadce1`: a `sandboxed-web` view (circuit simulator) | Loads and simulates; a person's edit is stored; the assistant's change reloads the open view. An overwrite race was found and fixed. Eight ways for the frame to navigate away sent no request | [#220](https://github.com/Curium-3391/Estampes/issues/220) |
| 2026-12-12 | @Raymond017055 | The same five clients, Estampes `d23a798`, module 0.1.5 | Simulated voltages within 0.0001 V of the formula | [#220](https://github.com/Curium-3391/Estampes/issues/220) |
| 2026-12-19 | @Raymond017055 (run by a teammate) | ChatGPT web and Claude web, Windows (Chrome) and macOS (Safari): loading a sandboxed view | Mean first open 1.8–2.7 s with the faster loading, 15.8–27.1 s before it | [#325](https://github.com/Curium-3391/Estampes/issues/325) |

The module is kept outside this repository; these runs test Estampes's module install, storage and view channel, not the other canvas features.

### Host probe for sandboxed views

On 2026-11-28 @Raymond017055 ran a small probe (not Estampes itself; `scripts/host-probe/`) on claude.ai web (Edge), Claude desktop (Windows), Claude iOS, Claude Android, Safari and Firefox via claude.ai, ChatGPT web and ChatGPT iOS. Only a `srcdoc` frame with `sandbox="allow-scripts"` ran on all eight, one large call was about ten times faster than fourteen small ones, and ChatGPT iOS set no CSP of its own. Estampes's `sandboxed-web` renderer follows those findings. Full table: [#220](https://github.com/Curium-3391/Estampes/issues/220).

### Maintainer sessions in ChatGPT web

For Graph anchors (2026-11-20, real instance, tools only): passed for creating page, axes and curve anchors, a human drag read back through `get_visual_state`, axes and formula changes, outside and invalid with recovery, stale confirmations, and the CAS → Graph → anchor → claim refresh chain. Not tried there: deleting plots or axes, how the widget and `render_canvas` show outside, invalid and stale marks, re-pin, detach, undo and read-only Graphs.

The connector must be reachable from wherever the client runs. For ChatGPT this means public HTTPS reachable by OpenAI's servers. For self-hosted LibreChat the MCP connection can stay on a private Docker network. See [Deployment](DEPLOYMENT.md).

### LibreChat v0.8.9-rc1

Issue #148 (since deleted from GitHub) recorded a live Windows Docker Desktop test with Estampes 0.20.0 (`c68cb8b`) and LibreChat commit `9363db5`. The reporter saw the tool count go from 38 to 59 with Apps enabled and confirmed the canvas rendered and `present_visual(imageUrl: …)` worked for a public image. Canvas file selection failed before the server received an upload call. Chat attachments were available to the model in that setup, but did not reach the MCP tools. The error handling and LibreChat detection described here were tested with a fake host. The revised widget has **not been tested live** in LibreChat.

[In this release](https://github.com/LibreChat-AI/LibreChat/blob/v0.8.9-rc1/docs/mcp-apps.md), `mcpAppSandbox.maxActionPreviewChars` defaults to 16,384 and can be set up to 131,072 UTF-16 code units. The Host checks the whole serialized tool argument object, which includes the base64 slice and its metadata, before showing an approval. An Estampes slice of 240,000 characters exceeds even the highest setting. Even at the maximum, an image with 3 million base64 characters takes at least 23 calls and 23 approvals. At the default it takes at least 184. Lowering the slice size does not remove the approval requirement. [The bridge](https://github.com/LibreChat-AI/LibreChat/blob/v0.8.9-rc1/client/src/hooks/MCP/useAppBridge.ts) returns the same empty error for an oversized request and a declined approval.

Estampes now detects LibreChat from the MCP Apps handshake and shows an explanation where it would offer local upload. It sends no image data via the upload tool in this host. Use `present_visual(imageId: …)` for an image already in the same Estampes instance, or `imageUrl` for material that is already public. Keep sensitive images private. Issue #149 (since deleted) proposed a separate authenticated upload page with explicit file submission, CSRF protection and storage access controls.

### Open WebUI

[Open WebUI's 0.13.0 changelog](https://github.com/open-webui/open-webui/blob/v0.13.0/CHANGELOG.md) announces MCP Apps in a sandboxed iframe. Its [MCP documentation](https://docs.openwebui.com/features/extensibility/mcp/#mcp-apps) describes a 5 MB HTML resource limit, confirmation for each tool call from the app, and text-only app messages. The Open WebUI check in that report verified Streamable HTTP tools and reported no canvas. The Estampes canvas and image upload on 0.13.0 and later are **Not tested**.

## Server platforms

| Platform | Status |
| --- | --- |
| Docker/compose on amd64 and arm64 | Implemented. `docker.yml` runs full validation and a Compose smoke test before publishing an Edge image from `main` and a release image from a version tag ([Releasing](RELEASE.md)). Not run on every pull request. |
| Node 22 directly (`npm start`) | Implemented; unit and integration tests run in CI. |
| Heroku, Render | Documented ([Deployment](DEPLOYMENT.md)); Render is used by the maintainer as test hosting. No automated check. |
| Windows or macOS without Docker | **Not tested** |

## Optional features

| Feature | Needs | Status without it |
| --- | --- | --- |
| PDF pages | `pdfjs-dist` and `@napi-rs/canvas` (Docker build arg `ESTAMPES_WITH_PDF=1`) | The PDF tool reports it is unavailable; nothing else changes. Its tests skip on a machine without the packages. |
| Scientific calculator | The `cas` container (SymPy) | Only calculations fail; `/healthz` reports it while the module is enabled. |
| Plate solving | Storage, an Astrometry.net key, administrator approval, internet access from the server | Job fails with the reason. |
| OCR analysis engine | `npm i tesseract.js` (Docker build arg `ESTAMPES_WITH_OCR=1`); language data download on first use | Engine listed as unavailable. |
| Module Store installs | Administrator key on the server | Installs cannot be approved. |

## What counts as tested in this repository

| Check | Where | Real ChatGPT? |
| --- | --- | --- |
| `npm test` (units, MCP over HTTP, widget contract; PDF tests run because CI installs the optional PDF packages) | CI `node-tests` | No |
| Calculator Python tests | CI `cas-tests` | No |
| Browser tests: workbench, layers, surface (real server, real SymPy, real widget in Chrome, fake host) | CI `cas-tests` | No |
| Compose smoke test, secure defaults, CAS container checks | CI on `v*` tags | No |
| Maintainer sessions in ChatGPT web | Not automated; recorded in the changelog | Yes, only where a changelog entry or feature page says so |
| Team members' live runs | Not automated; GitHub issues and pull requests, listed under [Team reports](#team-reports) | Yes, ChatGPT and Claude |

If you run a live check on a client, version or feature listed above as **Not tested** or not recorded, an issue with the Estampes version, client, what you did and what you saw is the most useful contribution.
