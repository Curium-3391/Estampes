// #389: one module reading another module's model instances, read-only.
//
// Both sides say so in their manifests: the provider marks a model type `exports: ["read"]`, the reader names it in `views[].reads` or
// `capabilities[].reads` as { module, model, dataVersions, as? }. The person approves the list when the reader is enabled, installed or
// updated (the grant records it as `grantedReads`), and every read checks both modules again, so disabling, removing or re-permissioning
// either one ends it at once. Nothing here writes: writes stay with the owner module.
export const READ_PERMISSION = "module.models.read";

const isShared = (r) => !!r && typeof r === "object";
export const readName = (r) => (isShared(r) ? r.as ?? r.model : r);
export const readKey = (r) => r.module + "/" + r.model;

// Every cross-module read a manifest declares (runtime or original form), views and capabilities.
export const sharedReadsOf = (manifest) => [
  ...(manifest.views ?? []).flatMap((v) => (v.reads ?? []).filter(isShared)),
  ...(manifest.capabilities ?? []).flatMap((c) => c.reads ?? []),
];
export const sharedKeysOf = (manifest) => [...new Set(sharedReadsOf(manifest).map(readKey))].sort();

// The data versions the reader says it understands, over every declaration of that source.
export const acceptedVersions = (manifest, source) => new Set(sharedReadsOf(manifest).filter((r) => readKey(r) === readKey(source)).flatMap((r) => r.dataVersions));

// The list a person is asked to approve.
export const describeReads = (manifest, registry) => sharedKeysOf(manifest).map((key) => {
  const [module, model] = key.split("/");
  return { module, model, ...(registry?.get(module) ? { moduleName: registry.get(module).manifest.name } : {}) };
});

// May `consumer` read `source` right now? { type, provider } or { reason }.
export function sharedSource(registry, consumerId, source) {
  const consumer = registry.get(consumerId);
  if (!consumer || consumer.record.state !== "enabled" || !(consumer.record.granted ?? []).includes(READ_PERMISSION) || !(consumer.record.grantedReads ?? []).includes(readKey(source))) return { reason: "not-approved" };
  const provider = registry.get(source.module);
  if (!provider) return { reason: "not-installed" };
  if (provider.record.state !== "enabled" || !(provider.record.granted ?? []).includes("module.storage.write")) return { reason: "disabled" };
  const type = provider.manifest.v2?.models?.[source.model];
  if (!type?.exports?.includes("read")) return { reason: "not-shared" };
  return { type, provider };
}

const WHY = {
  "not-approved": "this module was not approved to read it; the user disables and enables the module in the Store to approve",
  "not-installed": "that module is not installed",
  disabled: "that module is not enabled; only the user can enable it, in the Store",
  "not-shared": "that module does not share this model",
};

// The read-only store operations over one declared source, checked on every call. `fail(message, code)` makes the caller's error.
export function sharedReader({ registry, store, manifest, fail }) {
  const open = (source) => {
    const found = sharedSource(registry, manifest.id, source);
    if (found.reason) throw fail("cannot read " + readKey(source) + ": " + WHY[found.reason], found.reason === "not-approved" ? "permission" : "unavailable");
    return found;
  };
  return {
    open,
    async list(source) { open(source); return store.list({ module: source.module, model: source.model }); },
    async read(source, id) {
      const { type } = open(source);
      const one = await store.read({ module: source.module, type, id });
      // Still allowed after the await: a module disabled meanwhile hands out nothing.
      open(source);
      const accepted = acceptedVersions(manifest, source);
      if (!accepted.has(one.dataVersion)) throw fail("the instance is data version " + one.dataVersion + "; " + manifest.id + " reads " + [...accepted].sort().join(", "), "incompatible");
      return one;
    },
  };
}
