# Estampes

**A visual workbench you share with your AI, inside the chat.**

Put a photo on the canvas and point at it together. Draw, plot and measure on the same surface. Estampes is an open-source, self-hosted MCP server with MCP Apps widgets for Claude and ChatGPT.

[![M8ven Score](https://m8ven.ai/badge/mcp/curium-3391-estampes-gzwn2t?v=555a26cb79941f5f59b88979b3085efa)](https://m8ven.ai/mcp/curium-3391-estampes-gzwn2t?s=readme)

**[Try it in your browser](https://curium-3391.github.io/Estampes/)** (a scripted demo, nothing to install)

[繁體中文說明](docs/zh-TW/README.md) · [Quick start](docs/QUICKSTART.md) · [Deployment](docs/DEPLOYMENT.md) · [Changelog](CHANGELOG.md)

![The AI boxes the wrong chip, the user drags the box to the right one, and the AI reads the correction.](docs/images/demo.gif)

<sub>Real Estampes canvas in a simulated chat host; the chat lines are scripted. Photo: <a href="https://zenodo.org/records/3886553">PCB DSLR Dataset</a>, CC BY 4.0, cropped.</sub>

## Why

Words are a poor way to say "that one, next to the connector". So people screenshot, circle things in another editor, upload again and still get asked "which one?". With Estampes you and the AI look at one canvas: it marks the spot, you drag the mark where it belongs, and it sees exactly what you changed.

## What you can do with it

**Read a circuit board together.** Take a photo. The AI boxes the chips and notes the markings it can read; you correct a box or reject a claim, on the picture itself.

**Turn a formula into a live chart.** "Differentiate this and plot both." The calculator does the math, a Flow hands the result to the graph, and changing the first step and running again redraws everything.

**Read a waveform off an oscilloscope photo** *(experimental)*. Straighten the screen, calibrate the grid and trace the curve into data, with no instrument interface. Accuracy is still being improved.

## Features

### Look and point

- Boxes, arrows, lines, freehand and labels, from both sides, in layers you can hide, lock and reorder. The original image is never modified.
- Zoom at native resolution; the AI can enhance, threshold, find edges or lay a grid over a region before reading it.
- Every note the AI adds is a claim with its confidence and evidence. Only you or a tool can mark it verified, and rejected claims are remembered.
- Compare two pictures side by side, or keep up to 24 in one workspace.

### Draw and plot

- Start from a blank canvas or draw over a photo: lines, curves, shapes, fills, text, groups and snapping.
- Plot functions, parametric and implicit curves, 3D surfaces and data as editable objects. Marks can stay on the page, follow the axes or ride a curve.
- Download what you see as PNG or SVG.

### Measure and extract

- Calibrate a scale and measure distance, area or angle, with uncertainty.
- Calibrate chart or screen axes and trace a curve into numbers.
- Register and difference two photos; segment regions and review them one by one.
- Render PDF pages; detect candidate lines, circles, blobs and, optionally, text.

### Compute and connect

- **Calculator:** exact math with SymPy, in a separate sandboxed container.
- **Flow:** wire typed results from one module into another. Only what changed is recomputed.
- **Store:** modules ask for explicit permissions and you approve every change. A third-party module can keep its own data and show its own panel in a sandboxed frame. The plate-solving module uploads your photo to nova.astrometry.net.

The AI does the recognising. Estampes handles pixels, coordinates and state, and shows uncertainty as uncertainty.

## Quick start

Docker on amd64 or arm64 (Raspberry Pi, NAS, mini PC):

```sh
git clone https://github.com/Curium-3391/Estampes.git
cd Estampes
cp .env.example .env
docker compose --profile tunnel up -d
docker compose logs estampes | grep tunnel
```

The last command prints the connector URL, `https://….trycloudflare.com/mcp?key=…`. The URL contains your key, so keep it to yourself.

- **Claude:** **Customize → Connectors → Add custom connector**, paste the URL without `?key=…`, press Connect and type the key on your server's sign-in page. See [Connecting Claude](docs/DEPLOYMENT.md#connecting-claude).
- **ChatGPT web:** **Plugins → Add custom MCP server**, paste the full URL and choose **No authentication**.

In Claude, attachments are not passed to tools: ask for the upload canvas and use **Choose image / take photo**.

The temporary tunnel gets a new address on every restart. For lasting use, see [Deployment](docs/DEPLOYMENT.md) (reverse proxy, named tunnel, Heroku, Render, every setting).

Local development (Node 22):

```sh
npm ci
npm test
npm start          # http://localhost:8787/mcp
```

## Where it stands

| Area | Tried in a live chat |
| --- | --- |
| Upload, canvas, marks, layers, zoom, paired view | ChatGPT (web and mobile) |
| Canvas upload, marks, reading your edits, graphs, calculator and Flow across modules | Claude (December 2026) |
| Installing a signed module, and a module's own sandboxed panel | ChatGPT (web, iOS) and Claude (web, Windows desktop, iOS), by team members; the install run was on Claude |
| Much of the rest, including newer drawing tools | Automated and scripted-host tests only |

Details are in [Compatibility](docs/COMPATIBILITY.md).

Before you rely on it:

- **One owner per server.** The access key is a shared secret, not a user account. There is no hosted service.
- **Back up your data.** The default store survives a killed process but is not qualified against power loss. Back up both the storage folder and the `uva-beta` volume ([Backup and restore](docs/BACKUP-RESTORE.md)).
- **Recognition is not guaranteed.** Estampes does not decide what something is.
- **Languages:** English and Traditional Chinese. Set `ESTAMPES_DEFAULT_LOCALE` if the chat app does not report one.
- ChatGPT plugins cannot draw over images ChatGPT itself shows, so pictures open in the Estampes canvas.

## Documentation

Start with [Quick start](docs/QUICKSTART.md), [Tutorials](docs/tutorials/README.md) or [Usage](docs/USAGE.md).

<details>
<summary>All documents</summary>

| Document | Contents |
| --- | --- |
| [Quick start](docs/QUICKSTART.md) | First deployment to first mark, with what to expect at each step and what to do when it fails |
| [Tutorials](docs/tutorials/README.md) | Annotate a photo, analyse a PDF page, plate-solve a sky photo; sample material you can generate |
| [Compatibility](docs/COMPATIBILITY.md) | Which clients, platforms and optional features have been tested, and how |
| [Deployment](docs/DEPLOYMENT.md) | Docker, tunnel, Heroku, Render, connecting ChatGPT and Claude, environment variables, what is stored |
| [Backup and restore](docs/BACKUP-RESTORE.md) | What is stored, back up, restore, upgrade and roll back, rotate keys after a leak (round trip verified by a script) |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Server unreachable, image will not load, broken widget, calculator down, module permission errors |
| [Security policy](SECURITY.md) | Single-owner security model and how to report a vulnerability privately |
| [Development guide](docs/DEVELOPMENT.md) | Set up, run every kind of test, code tour, public interfaces versus internals, first tasks |
| [Module quick start](docs/modules/QUICKSTART.md) · [Testing modules](docs/modules/TESTING.md) | Build, test, sign and install a module; declarative, WebAssembly and http paths |
| [Module distribution](docs/modules/DISTRIBUTION.md) · [Module acceptance](docs/modules/ACCEPTANCE.md) | Publish a signed package index, add it as a source on a server; the external-developer acceptance run |
| [Releasing](docs/RELEASE.md) | For maintainers: version order, Docker image tags, pre-release check, rollback |
| [Documentation maintenance](docs/DOCUMENTATION-MAINTENANCE.md) | For contributors: `npm run docs:check`, what it checks, which document to update with which change |
| [Usage](docs/USAGE.md) | Using the canvas in ChatGPT or Claude: drawing and editing marks, layers, zoom, paired view, export |
| [Tools](docs/TOOLS.md) | The MCP tools and HTTP endpoints |
| [Image pipeline](docs/IMAGE-PIPELINE.md) | Source files, derived views, exact coordinate transforms, PDF pages, analysis engines |
| [Image capabilities](docs/IMAGE-CAPABILITIES.md) | What the image tools do and do not cover, and what needs a plugin or an external service |
| [Canvas reads](docs/CANVAS-READS.md) | `render_canvas`: reading the saved canvas as pixels |
| [UVA store](docs/UVA-BETA.md) | The default storage engine: setup, limits, export and rollback to legacy files |
| [UVA power-loss simulation](docs/UVA-POWERLOSS.md) | How the store is tested against power cuts, and what is still unqualified |
| [Workspaces](docs/WORKSPACES.md) | Several images in one place; merge, split, copy, link; `.estampes` bundles |
| [Modules](docs/MODULES.md) | The module system, the Store, packages, WebAssembly and http modules, background jobs, plate solving |
| [Flow](docs/FLOW.md) | Connecting module results: the graph format, running, storage and the Flow view |
| [Module data and views](docs/modules/MODELS-AND-VIEWS.md) | Author's guide: stored models, declarative and sandboxed views |
| [Derived bindings](docs/DERIVED-BINDINGS.md) | Objects that follow a source that can change |
| [Interface languages](docs/I18N.md) | How the language is chosen, what is translated, how to add a language |
| [Scientific calculator](docs/CAS.md) | The SymPy calculator module and its isolated container |
| [Surfaces](docs/SURFACES.md) | Panels and per-device layouts (`estampes.surface/1`) |
| [Workbench](docs/WORKBENCH.md) | The canvas and the calculator as windows inside one widget |
| [Visual protocol 2](docs/PROTOCOL-V2.md) | `estampes.visual/2`, the host-neutral JSON document for a whole canvas, with evidence and verification for every claim |
| [Visual protocol 1](docs/PROTOCOL-V1.md) | The earlier version, still read |
| [Vision](docs/VISION.md) | The problem, user journeys and non-goals |
| [Architecture](docs/ARCHITECTURE.md) | How the server, canvas widget and AI fit together |
| [Changelog](CHANGELOG.md) | Changes per version |
| [History](docs/history/README.md) | Early milestone notes and old protocol drafts |
| [繁體中文說明](docs/zh-TW/README.md) | Overview and quick start in Traditional Chinese |
| [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Support](SUPPORT.md) | Contributions that help most, how we behave, where to ask |
| [Agent instructions](AGENTS.md) | Rules for AI coding assistants working in this repository |
| [Pre-public checklist](docs/PRE-PUBLIC-CHECKLIST.md) | For maintainers: what to check before the repository goes public |

</details>

## License

[Mozilla Public License 2.0](LICENSE). You may use, modify and redistribute Estampes, including inside closed-source or commercial products; changes to Estampes's own files must be released under MPL 2.0 when you distribute them.

Third-party components keep their own licenses. The Docker image includes Node.js dependencies from `package-lock.json` (MIT, Apache-2.0, ISC, 0BSD) and the prebuilt libvips binaries that `sharp` loads dynamically (libvips and several bundled libraries are LGPL-3.0-or-later, others BSD/MIT-style; the per-library list is in `node_modules/@img/sharp-libvips-*/README.md` inside the image, and sources are at [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips)). The calculator image includes SymPy and mpmath (BSD-3-Clause).

Named after Claude Debussy's *Estampes* (1903).
