// Scene operations (estampes.scene-ops/1): the only way a module, the
// user's canvas or any other source changes the objects on a canvas.
// A batch is validated as a whole and applied all or nothing; the Core
// assigns object ids, checks who may touch what, bumps the canvas's scene
// revision (optimistic concurrency) and re-renders through the trusted
// renderer in objects.js. Modules never write canvas state themselves.
import { z } from "zod";
import { OBJECT_TYPES, OBJECT_TYPE_NAMES, LookSchema, GroupSchema, validateProps, renderObject, PLOT_TYPES } from "./objects.js";
import { placeCurveLabels } from "./curve-labels.js";
import { drawingLayer, moduleLayer } from "../canvas-state.js";
import { defaultName } from "../i18n/names.js";

export const SCENE_OPS_PROTOCOL = "estampes.scene-ops/1";
export const OP_KINDS = ["object.create", "object.update", "object.delete", "object.publish", "object.restore", "object.order"];
export const VISIBILITY = ["public", "scratch"];
export const MAX_OPS = 64, MAX_OBJECTS = 200, MAX_POINTS_PER_CANVAS = 60000;

const Ref = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
const IdOrRef = z.string().regex(/^(o\d{1,6}|\$[A-Za-z][A-Za-z0-9_-]{0,31})$/, "an object id like o3, or $ref of an object created earlier in this batch");
const EvidenceItem = z.object({
  says: z.string().min(1).max(160),
  region: z.array(z.number().min(0).max(1)).length(4).optional(),
}).strict();
const OpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("object.create"), ref: Ref.optional(), type: z.enum(OBJECT_TYPE_NAMES),
    props: z.record(z.string(), z.unknown()), label: z.string().max(64).optional(),
    visibility: z.enum(VISIBILITY).optional(), evidence: z.array(EvidenceItem).max(6).optional(),
    look: LookSchema.optional(), group: GroupSchema.optional(),
  }).strict(),
  z.object({
    op: z.literal("object.update"), id: IdOrRef, props: z.record(z.string(), z.unknown()).optional(),
    label: z.string().max(64).optional(), look: LookSchema.optional(), group: GroupSchema.optional(),
  }).strict(),
  z.object({ op: z.literal("object.delete"), id: IdOrRef, cascade: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("object.publish"), id: IdOrRef }).strict(),
  z.object({ op: z.literal("object.restore") }).strict(),
  // Draw order within a layer: over (front) or under (back) everything else.
  z.object({ op: z.literal("object.order"), id: IdOrRef, to: z.enum(["front", "back"]) }).strict(),
]);
export const OperationsSchema = z.array(OpSchema).max(MAX_OPS);

// Fields of props that name another object; "$ref" there means an object
// created earlier in the same batch.
const REF_FIELDS = ["frame"];

const objectsOf = (entry) => (entry.objects ??= new Map());
export const canvasObjects = (entry) => [...objectsOf(entry).values()];
export const sceneRevision = (entry) => entry.sceneRevision ?? 0;

function nextId(entry) {
  const n = Math.max(entry.objectSeq ?? 0, ...[...objectsOf(entry).keys()].map((id) => +id.slice(1) || 0)) + 1;
  entry.objectSeq = n;
  return "o" + n;
}
const layerById = (entry, id) => (entry.layers ?? []).find((l) => l.id === id);

// The canvas's objects as they are rendered right now (cached per scene
// revision). Unknown or broken objects render nothing and carry a note.
export function renderedObjects(entry) {
  const rev = sceneRevision(entry);
  if (entry.objectRender?.rev === rev && entry.objectRender.count === objectsOf(entry).size) return entry.objectRender.list;
  const map = objectsOf(entry), aspect = entry.height / entry.width;
  const list = [...map.values()].map((o) => ({ object: o, ...renderObject(o, { lookup: (id) => map.get(id), aspect }) }));
  entry.objectRender = { rev, count: map.size, list };
  return list;
}

// The objects a picture includes, with curve labels placed against what is actually drawn: an object that `include` drops, or that
// `shown` says is invisible, takes no room.
export function placedObjects(entry, include, shown = () => true) {
  const list = renderedObjects(entry).filter(include);
  const placed = new Map(placeCurveLabels(list.filter(shown), entry.height / entry.width).map((r) => [r.object.id, r]));
  return list.map((r) => placed.get(r.object.id) ?? r);
}

export class SceneOpsError extends Error {
  constructor(message, { code = "invalid", index } = {}) {
    super((index === undefined ? "" : "operations[" + index + "]: ") + message);
    this.code = code;
  }
}

// source: { author: "module"|"user"|"assistant", module?, moduleVersion?, capability?, method? }
// options: { expectedRevision, visibility (default for creates), layer (layer name), now, maxOps (the core's own, for a batch it added to) }
export function applySceneOps(entry, operations, source, { expectedRevision, visibility = "public", layer: layerName, into = null, now = new Date().toISOString(), maxOps = MAX_OPS } = {}) {
  const parsed = (maxOps === MAX_OPS ? OperationsSchema : z.array(OpSchema).max(maxOps)).safeParse(operations);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new SceneOpsError((issue.path.length ? "operations." + issue.path.join(".") + ": " : "") + issue.message +
      (issue.path.length === 2 && issue.path[1] === "op" ? " (known operations: " + OP_KINDS.join(", ") + ")" : ""));
  }
  const ops = parsed.data;
  if (expectedRevision !== undefined && expectedRevision !== sceneRevision(entry)) {
    throw new SceneOpsError("the canvas changed since revision " + expectedRevision + " (now " + sceneRevision(entry) +
      "); read it again and retry", { code: "conflict" });
  }
  const map = objectsOf(entry);
  const saved = { objects: new Map(map), layers: (entry.layers ?? []).map((l) => ({ ...l })), seq: entry.objectSeq, rev: entry.sceneRevision, deleted: entry.deletedObjectBatches };
  const restore = () => { entry.objects = saved.objects; entry.layers = saved.layers; entry.objectSeq = saved.seq; entry.sceneRevision = saved.rev; entry.deletedObjectBatches = saved.deleted; };
  const refs = new Map(), result = { created: [], updated: [], deleted: [], published: [], refs: {} };
  let intoLayer = into;
  const movedTo = new Map(); // scratch layer id -> the public layer its published objects go to
  const resolveId = (id, i) => {
    if (id.startsWith("$")) {
      const real = refs.get(id.slice(1));
      if (!real) throw new SceneOpsError("unknown reference " + id + " (create it earlier in this batch with ref)", { index: i });
      return real;
    }
    return id;
  };
  const withRefs = (props, i) => {
    const out = { ...props };
    for (const f of REF_FIELDS) if (typeof out[f] === "string" && out[f].startsWith("$")) out[f] = resolveId(out[f], i);
    return out;
  };
  // Who may change an existing object: the user anything (it is their
  // canvas), a module only what it made itself; nobody touches a locked layer.
  const mayTouch = (obj, i, verb) => {
    if (!obj) throw new SceneOpsError("no such object", { index: i, code: "not-found" });
    if (obj.layer && layerById(entry, obj.layer)?.locked) throw new SceneOpsError("object " + obj.id + " is in a layer the user locked; cannot " + verb + " it", { index: i, code: "locked" });
    if (source.author === "user") return;
    if (source.author === "module" && obj.provenance?.module === source.module) return;
    // Shapes the assistant drew itself (present_visual `shapes`) stay its to redraw or remove, until the user edits one.
    if (source.author === "assistant" && obj.type === "shape" && obj.provenance?.author === "assistant" && !obj.provenance.module && (verb === "update" || verb === "delete")) {
      if (verb === "update" && obj.provenance.editedByUser) throw new SceneOpsError("the user edited " + obj.id + "; leave it, or draw a new shape", { index: i, code: "user-edited" });
      return;
    }
    // The assistant's own working notes: it may publish or discard a scratch object whoever drew it, never change or remove a public one.
    if (source.author === "assistant" && obj.visibility === "scratch" && (verb === "publish" || verb === "delete")) return;
    throw new SceneOpsError("object " + obj.id + " was made by " + (obj.provenance?.module ?? obj.provenance?.author ?? "someone else") +
      "; " + (source.module ?? source.author) + " may only " + verb + " its own objects", { index: i, code: "forbidden" });
  };
  const checkRefs = (type, props, i) => {
    const deps = OBJECT_TYPES[type].dependsOn?.(props) ?? [];
    for (const id of deps) {
      const target = map.get(id);
      if (!target) throw new SceneOpsError("props.frame " + JSON.stringify(id) + " is not an object on this canvas", { index: i });
      if (target.type !== "axes-2d") throw new SceneOpsError("props.frame must be an axes-2d object, " + id + " is " + target.type, { index: i });
    }
  };
  try {
    ops.forEach((op, i) => {
      if (op.op === "object.create") {
        if (map.size >= MAX_OBJECTS) throw new SceneOpsError("a canvas holds at most " + MAX_OBJECTS + " objects", { index: i, code: "limit" });
        if (op.ref && refs.has(op.ref)) throw new SceneOpsError("ref " + op.ref + " is used twice", { index: i });
        let props;
        try { props = validateProps(op.type, withRefs({ ...OBJECT_TYPES[op.type].defaults, ...op.props }, i)); }
        catch (error) { throw error instanceof SceneOpsError ? error : new SceneOpsError(error.message, { index: i }); }
        checkRefs(op.type, props, i);
        const id = nextId(entry);
        intoLayer ??= moduleLayer(entry, layerName || source.layerName || defaultName("name.layer.module"), source.module);
        map.set(id, {
          id, type: op.type, props, layer: intoLayer.id, visibility: op.visibility ?? visibility,
          ...(op.label ? { label: op.label } : {}), ...(op.look ? { look: op.look } : {}), ...(op.group ? { group: op.group } : {}),
          provenance: {
            author: source.author, ...(source.module ? { module: source.module, moduleVersion: source.moduleVersion } : {}),
            ...(source.capability ? { capability: source.capability } : {}), ...(source.method ? { method: source.method } : {}),
            createdAt: now, updatedAt: now,
          },
          ...(op.evidence?.length ? { evidence: op.evidence.map((e) => ({ ...e, observer: source.author === "module" ? "tool" : source.author, source: source.module })) } : {}),
          revision: 1,
        });
        if (op.ref) { refs.set(op.ref, id); result.refs[op.ref] = id; }
        result.created.push(id);
      } else if (op.op === "object.update") {
        const id = resolveId(op.id, i), old = map.get(id);
        mayTouch(old, i, "update");
        let props = old.props;
        if (op.props) {
          const merged = { ...old.props, ...op.props };
          // Setting a label selects custom unless the caller explicitly requests auto.
          // This policy belongs to Core: widget edits run without module code.
          if (PLOT_TYPES.includes(old.type) && op.props.label !== undefined && op.props.labelMode === undefined) merged.labelMode = "custom";
          try { props = validateProps(old.type, withRefs(merged, i)); }
          catch (error) { throw error instanceof SceneOpsError ? error : new SceneOpsError(error.message, { index: i }); }
          checkRefs(old.type, props, i);
        }
        const next = { ...old, props, revision: old.revision + 1, provenance: { ...old.provenance, updatedAt: now,
          ...(source.author === "user" ? { editedByUser: true } : {}) } };
        if (op.label !== undefined) { if (op.label) next.label = op.label; else delete next.label; }
        if (op.look) next.look = { ...old.look, ...op.look };
        if (op.group !== undefined) { if (op.group) next.group = op.group; else delete next.group; }
        map.set(id, next);
        result.updated.push(id);
      } else if (op.op === "object.delete") {
        const id = resolveId(op.id, i), old = map.get(id);
        mayTouch(old, i, "delete");
        const dependents = [...map.values()].filter((o) => (OBJECT_TYPES[o.type].dependsOn?.(o.props) ?? []).includes(id));
        if (dependents.length && !op.cascade) {
          throw new SceneOpsError(id + " is the frame of " + dependents.map((o) => o.id).join(", ") + "; delete those first or pass cascade:true", { index: i, code: "in-use" });
        }
        for (const d of dependents) { mayTouch(d, i, "delete"); map.delete(d.id); result.deleted.push(d.id); }
        map.delete(id);
        result.deleted.push(id);
      } else if (op.op === "object.restore") {
        if (source.author !== "user") throw new SceneOpsError("only the user can restore deleted objects", { code: "forbidden" });
        const batch = entry.deletedObjectBatches?.at(-1);
        if (!batch?.length) throw new SceneOpsError("no deleted objects to restore");
        if (map.size + batch.length > MAX_OBJECTS) throw new SceneOpsError("too many objects to restore", { code: "limit" });
        const ordered = [...map];
        // Each goes back to the place it was drawn at (a batch from an older build has none: by id).
        for (const { zAt, ...obj } of [...batch].sort((a, b) => (a.zAt ?? 0) - (b.zAt ?? 0))) {
          if (map.has(obj.id)) throw new SceneOpsError("object id already exists: " + obj.id);
          mayTouch(obj, i, "restore");
          const next = { ...obj, props: validateProps(obj.type, obj.props), revision: obj.revision + 1 };
          const later = ordered.findIndex(([id]) => +id.slice(1) > +obj.id.slice(1));
          ordered.splice(zAt ?? (later < 0 ? ordered.length : later), 0, [obj.id, next]);
          map.set(obj.id, next);
          result.created.push(obj.id);
        }
        for (const obj of batch) checkRefs(obj.type, obj.props, i);
        map.clear(); for (const [id, obj] of ordered) map.set(id, obj);
        entry.deletedObjectBatches = entry.deletedObjectBatches.slice(0, -1);
      } else if (op.op === "object.order") {
        const id = resolveId(op.id, i), old = map.get(id);
        mayTouch(old, i, "update");
        const rest = [...map].filter(([key]) => key !== id);
        const moved = [id, { ...old, revision: old.revision + 1, provenance: { ...old.provenance, updatedAt: now, ...(source.author === "user" ? { editedByUser: true } : {}) } }];
        if (op.to === "front") rest.push(moved); else rest.unshift(moved);
        map.clear(); for (const [key, obj] of rest) map.set(key, obj);
        if (!result.updated.includes(id)) result.updated.push(id);
      } else if (op.op === "object.publish") {
        const id = resolveId(op.id, i), old = map.get(id);
        mayTouch(old, i, "publish");
        if (old.visibility !== "public") {
          // A scratch layer is never shown, so what is published leaves it.
          let layer = old.layer;
          const from = layerById(entry, layer);
          if (from?.scratch) {
            if (!movedTo.has(layer)) movedTo.set(layer, drawingLayer(entry, from.name, false).id);
            layer = movedTo.get(layer);
          }
          map.set(id, { ...old, layer, visibility: "public", revision: old.revision + 1, provenance: { ...old.provenance, updatedAt: now } });
          result.published.push(id);
        }
      }
    });
    // A published object must not lean on something the user cannot see (a plot whose axes are still scratch).
    for (const id of result.published) {
      const obj = map.get(id);
      const hidden = obj ? (OBJECT_TYPES[obj.type].dependsOn?.(obj.props) ?? []).filter((d) => map.get(d)?.visibility !== "public") : [];
      if (hidden.length) throw new SceneOpsError(id + " depends on " + hidden.join(", ") + ", which is still scratch; publish it in the same call", { code: "in-use" });
    }
    if (result.deleted.length) {
      const batch = [...saved.objects.values()].map((obj, zAt) => ({ ...obj, zAt })).filter(obj => result.deleted.includes(obj.id));
      if (batch.length) entry.deletedObjectBatches = [...(entry.deletedObjectBatches ?? []), batch].slice(-10);
    }
    entry.sceneRevision = sceneRevision(entry) + 1;
    const rendered = renderedObjects(entry);
    const points = rendered.reduce((n, r) => n + r.primitives.reduce((m, p) => m + (p.pts?.length ?? 1), 0), 0);
    if (points > MAX_POINTS_PER_CANVAS) throw new SceneOpsError("the canvas would hold more than " + MAX_POINTS_PER_CANVAS + " drawn points", { code: "limit" });
    result.revision = entry.sceneRevision;
    result.notes = rendered.filter((r) => [...result.created, ...result.updated].includes(r.object.id) && r.info.note)
      .map((r) => ({ id: r.object.id, note: r.info.note }));
    return result;
  } catch (error) {
    restore();
    entry.objectRender = null;
    throw error;
  }
}

// ---- Views of the objects ---------------------------------------------------
// The props worth telling the model, without long point lists.
function compactProps(o) {
  const { points, png, ...rest } = o.props;
  return points ? { ...rest, points: points.length + " points" } : rest;
}
export function compactObject(r) {
  const o = r.object;
  return {
    id: o.id, type: o.type, layer: o.layer, ...(o.visibility !== "public" ? { visibility: o.visibility } : {}),
    ...(o.label ? { label: o.label } : {}), props: compactProps(o), ...(o.look ? { look: o.look } : {}), ...(o.group ? { group: o.group } : {}),
    source: o.provenance?.module ?? o.provenance?.author, ...(o.provenance?.editedByUser ? { editedByUser: true } : {}),
    ...(r.info.segments !== undefined ? { segments: r.info.segments } : {}), ...(r.info.note ? { note: r.info.note } : {}),
  };
}

// What the canvas widget draws: public objects only. Scratch objects are
// the model's working notes; they are not shown or exported until published.
const EDITABLE = {
  image: p => ({ region: p.region }),
  shape: p => p.kind === "text" && (p.space ?? "canvas") === "canvas" ? { ...p } : null,
  "function-plot": (p) => ({ expression: p.expression, domain: p.domain ?? null, labelMode: p.labelMode ?? (p.label === undefined ? "auto" : "custom"), label: p.label ?? "" }),
  "parametric-plot": (p) => ({ x: p.x, y: p.y, tRange: p.tRange, labelMode: p.labelMode ?? "auto", label: p.label ?? "" }),
  "implicit-plot": (p) => ({ equation: p.equation, labelMode: p.labelMode ?? "auto", label: p.label ?? "" }),
  "plot-3d": (p) => ({ ...Object.fromEntries(["z", "x", "y", "xRange", "yRange", "uRange", "vRange", "tRange"].filter((k) => p[k] !== undefined).map((k) => [k, p[k]])),
    azimuth: p.azimuth ?? -60, elevation: p.elevation ?? 30, label: p.label ?? "" }),
  "axes-2d": (p) => ({ xRange: p.xRange, yRange: p.yRange, title: p.title ?? "" }),
};
// What the widget needs to give a figure the handles a mark of that shape has:
// its kind and, when there are few enough to drag one by one, its points.
const MAX_HANDLE_POINTS = 32;
function handleShape(p) {
  const points = p.kind === "arrow" ? [[p.x, p.y], [p.x2, p.y2]] : p.points?.length <= MAX_HANDLE_POINTS && p.kind !== "dots" ? p.points : null;
  return { kind: p.kind, ...(points && (p.space ?? "canvas") === "canvas" ? { points } : {}) };
}
export function widgetObjects(entry) {
  const hidden = new Set((entry.layers ?? []).filter((l) => l.visible === false || l.scratch).map((l) => l.id));
  return placedObjects(entry, (r) => r.object.visibility === "public", (r) => !hidden.has(r.object.layer)).map((r) => ({
    id: r.object.id, type: r.object.type, layer: r.object.layer, ...(r.object.label ? { label: r.object.label } : {}),
    module: r.object.provenance?.module ?? null, primitives: r.primitives,
    ...(r.object.type === "shape" && r.object.provenance?.author === "user" ? { mine: true } : {}),
    ...(r.object.type === "shape" ? { shape: handleShape(r.object.props) } : {}),
    ...(r.object.group ? { group: r.object.group } : {}),
    ...(r.object.type === "info-card" ? { card: r.object.props } : {}),
    ...(EDITABLE[r.object.type] ? { editable: EDITABLE[r.object.type](r.object.props) } : {}),
    locked: !!(r.object.layer && layerById(entry, r.object.layer)?.locked),
  }));
}

// Stored form (canvas.json): no rendered primitives, they are re-computed.
// The stored form. A tilted axes' `quad` is kept beside `props`, not in them:
// a build that does not know it then keeps the object (drawn upright) and
// writes the field back, where an unknown prop would make it drop the object.
// See docs/rfc/axes-placement.md.
export const serializeObjects = (entry) => canvasObjects(entry).map((o) => {
  if (o.type !== "axes-2d" || !o.props.quad) return o;
  const { quad, ...props } = o.props;
  return { ...o, props, placement: { quad } };
});
export function restoreObjects(entry, list) {
  entry.objects = new Map();
  for (const o of Array.isArray(list) ? list : []) {
    if (!o || !/^o\d{1,6}$/.test(o.id) || !OBJECT_TYPES[o.type]) continue;
    const { placement, ...rest } = o;
    if (o.type === "axes-2d" && placement?.quad) {
      try { entry.objects.set(o.id, { ...rest, props: validateProps(o.type, { ...o.props, quad: placement.quad }) }); continue; } catch { /* keep the axes, upright */ }
    }
    try { entry.objects.set(o.id, { ...o, props: validateProps(o.type, o.props) }); } catch { /* drop what no longer validates */ }
  }
  entry.objectRender = null;
  return entry;
}
