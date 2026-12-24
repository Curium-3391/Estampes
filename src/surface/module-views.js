// #85 V2-2: module-owned views as surface panels.
//
// A view declared in a module/2 manifest (`views[]`) is offered as a panel of kind `module-view`; opening it is an ordinary surface action (it
// never enables the module or grants anything). The surface keeps only which view a panel shows and, optionally, which stored instance of each
// model it is bound to; what the view reads and does comes from the manifest and the instances, so nothing here is a second copy of it.
import { localized } from "../modules/manifest.js";
import { uiChunkBytes, uiFileInfo } from "../modules/model-capabilities.js";
import { readName, sharedSource } from "../modules/shared-models.js";

export const MODULE_VIEW_KIND = "module-view";
const panelIdOf = (viewId) => "view-" + viewId;

// Panel descriptors for every view of every module (module/2 manifests only; others have no `views`).
export function viewPanels(registry) {
  const out = [];
  for (const m of registry.list()) {
    for (const v of m.manifest.views ?? []) {
      out.push({ module: m.manifest.id, moduleName: localized(m.manifest, "name"), moduleState: m.record.state,
        panel: { id: panelIdOf(v.id), kind: MODULE_VIEW_KIND, view: v.id, title: localized(v, "title"), maxInstances: 4, capabilityBindings: v.actions ?? [], defaultBinding: "none" } });
    }
  }
  return out;
}

// What the widget needs to draw the open module-view panels: the view's contract and renderer, and which instance each model is bound to.
// A model with no explicit binding uses the module's most recently changed instance of that type, if there is one. A view's own write-backs do
// not count as a change here (#402: `changedAt`, src/models/store.js).
const changed = (r) => String(r.changedAt ?? r.updatedAt);
export async function moduleViewsOf({ view, registry, models }) {
  const out = {};
  for (const p of view.panels) {
    if (p.kind !== MODULE_VIEW_KIND || !p.open) continue;
    const mod = registry.get(p.module);
    const def = mod?.manifest.views?.find((v) => v.id === p.view);
    if (!def) { out[p.panelId] = { module: p.module, view: p.view, unavailable: mod ? "no-view" : "no-module" }; continue; }
    // `reads` in the widget's copy are names; `sources` says which of them are another module's (#389), `blocked` why one cannot be read now.
    const instances = {}, bound = {}, sources = {}, blocked = {}, reads = def.reads.map(readName);
    for (const read of def.reads) {
      const name = readName(read);
      let owner = p.module, model = name;
      if (typeof read !== "string") {
        sources[name] = { module: read.module, model: read.model };
        const { reason } = sharedSource(registry, p.module, read);
        if (reason) { blocked[name] = reason; instances[name] = []; bound[name] = null; continue; }
        owner = read.module; model = read.model;
      }
      const rows = models ? (await models.list({ module: owner, model, raw: true })).sort((a, b) => changed(b).localeCompare(changed(a))) : [];
      instances[name] = rows.slice(0, 20).map((r) => ({ id: r.id, revision: r.revision, dataVersion: r.type.dataVersion }));
      bound[name] = p.models?.[name] && rows.some((r) => r.id === p.models[name]) ? p.models[name] : rows[0]?.id ?? null;
    }
    // A sandboxed-web view: which files the widget must fetch (through the module's host capability ui.get) and the digest each must have.
    let frame;
    if (def.renderer?.type === "sandboxed-web") {
      const ui = mod.runtime?.ui ?? {}, pl = def.renderer.payload;
      frame = { capability: "ui.get", entry: pl.entry, chunk: uiChunkBytes(), files: [pl.entry, ...(pl.assets ?? [])].filter((f) => ui[f]).map((f) => uiFileInfo(f, ui[f])) };
    }
    out[p.panelId] = { module: p.module, view: def.id, title: localized(def, "title"), reads, ...(Object.keys(sources).length ? { sources } : {}), ...(Object.keys(blocked).length ? { blocked } : {}), actions: def.actions, renderer: def.renderer, ...(frame ? { frame } : {}), bound, instances,
      models: Object.fromEntries((mod.manifest.models ?? []).filter((t) => def.reads.includes(t.id)).map((t) => [t.id, { dataVersion: t.dataVersion }])) };
  }
  return out;
}
