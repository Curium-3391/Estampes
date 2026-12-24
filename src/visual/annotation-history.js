// Inverse history for edits to marks (UVA Phase 2, PR-2B). Each entry keeps
// the exact mark before and after, so undo and redo restore exact state, and
// refuse (instead of overwriting) when the mark is not as the entry expects:
// someone, the assistant included, changed it since.
//
// Kinds: move, resize, restyle, relabel, note, relayer, anchor, delete, create. One edit
// can be several kinds (e.g. move + restyle); `kinds` is for reporting.
import { markPoints } from "./coordinates.js";
import { ANNOTATION_FIELDS } from "./annotation-contract.js";

export const HISTORY_KEEP = 50;
const deepEqual = (a, b) => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
};

const span = (m) => {
  const pts = markPoints(m), xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
};

// What kind of change turns `before` into `after` (both stored marks).
export function classifyChange(before, after) {
  if (!before && after) return ["create"];
  if (before && !after) return ["delete"];
  const kinds = [];
  const geometry = ANNOTATION_FIELDS.geometry;
  if (geometry.some((k) => !deepEqual(before[k], after[k]))) {
    const [bw, bh] = span(before), [aw, ah] = span(after), eps = 1e-9;
    const resized = before.type !== after.type || Math.abs(bw - aw) > eps || Math.abs(bh - ah) > eps ||
      markPoints(before).length !== markPoints(after).length;
    kinds.push(resized ? "resize" : "move");
  }
  if (ANNOTATION_FIELDS.style.some((k) => before[k] !== after[k])) kinds.push("restyle");
  if (before.label !== after.label) kinds.push("relabel");
  if (before.note !== after.note) kinds.push("note");
  if (before.layer !== after.layer) kinds.push("relayer");
  // Fixed to the axes, to a curve (UVA Phase 4B-3, 4B-4) or to the page.
  // A curve anchor pinned again to the same plot can change its x and status alone.
  const anchorOf = (m) => !m.anchor ? "document" : m.anchor.space + ":" + m.anchor.frame +
    (m.anchor.space === "function-x" ? ":" + m.anchor.x + ":" + (m.anchorStatus ?? "ok") : "");
  if (anchorOf(before) !== anchorOf(after)) kinds.push("anchor");
  return kinds;
}

export class HistoryConflict extends Error {
  constructor(message, id) { super(message); this.name = "HistoryConflict"; this.id = id; }
}

export const historyOf = (entry) => (entry.markHistory ??= { past: [], future: [] });

// Record one successful change. A new change ends any redo chain.
export function recordChange(entry, { before, after }) {
  const id = (after ?? before).id, kinds = classifyChange(before, after);
  if (!kinds.length) return null;
  const h = historyOf(entry), item = { id, kinds, before: before ?? null, after: after ?? null };
  h.past.push(item);
  if (h.past.length > HISTORY_KEEP) h.past.splice(0, h.past.length - HISTORY_KEEP);
  h.future = [];
  return item;
}

// Put `to` in place of `from` for item.id, or throw HistoryConflict.
// `marks` is the canvas Map; `locked(mark)` says whether a mark's layer is locked.
function swap(marks, item, from, to, locked, verb) {
  const current = marks.get(item.id) ?? null;
  if (!deepEqual(current, from)) {
    throw new HistoryConflict("Cannot " + verb + " " + item.kinds.join("+") + " of mark " + JSON.stringify(item.id) + ": it has changed since (" +
      (current ? "it is not as that step left it" : "it no longer exists") + ")", item.id);
  }
  if (current && locked(current)) throw new HistoryConflict("Cannot " + verb + ": mark " + JSON.stringify(item.id) + " is in a layer the user locked", item.id);
  if (to && locked(to)) throw new HistoryConflict("Cannot " + verb + ": mark " + JSON.stringify(item.id) + " would return to a layer the user locked", item.id);
  if (to) marks.set(item.id, to); else marks.delete(item.id);
}

// The user's edits of canvas objects (the figures they draw, move and delete)
// share the stack with their mark edits, so undo takes back whichever came last.
// An item holds the whole record of each object it touched, before and after.
export function recordSceneChange(entry, before, kind) {
  const after = entry.objects ?? new Map();
  const ids = [...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== after.get(id));
  const moved = [...before.keys()].join() !== [...after.keys()].join();
  if (!ids.length && !moved) return null;
  const h = historyOf(entry), item = { id: ids[0], kinds: [kind], before: null, after: null, scene: {
    before: ids.map((id) => [id, before.get(id) ?? null]), after: ids.map((id) => [id, after.get(id) ?? null]),
    orderBefore: [...before.keys()], orderAfter: [...after.keys()],
  } };
  h.past.push(item);
  if (h.past.length > HISTORY_KEEP) h.past.splice(0, h.past.length - HISTORY_KEEP);
  h.future = [];
  return item;
}

function swapScene(entry, item, verb, objectLocked) {
  const undo = verb === "undo", { scene } = item;
  const from = new Map(undo ? scene.after : scene.before), to = undo ? scene.before : scene.after, order = undo ? scene.orderBefore : scene.orderAfter;
  const objects = entry.objects ??= new Map();
  for (const [id, record] of to) {
    const current = objects.get(id) ?? null;
    if (!deepEqual(current, from.get(id))) throw new HistoryConflict("Cannot " + verb + " " + item.kinds[0] + " of object " + id + ": it has changed since", id);
    if ((current && objectLocked(current)) || (record && objectLocked(record))) throw new HistoryConflict("Cannot " + verb + ": object " + id + " is in a layer the user locked", id);
  }
  const next = new Map(objects);
  for (const [id, record] of to) if (record) next.set(id, record); else next.delete(id);
  // Back to the order they were drawn in; anything added since stays on top.
  const at = (id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  entry.objects = new Map([...next].sort(([a], [b]) => at(a) - at(b)));
  // The "restore deleted" list follows: what is back is no longer deleted.
  const back = new Set(to.filter(([, record]) => record).map(([id]) => id));
  entry.deletedObjectBatches = (entry.deletedObjectBatches ?? []).map((batch) => batch.filter((o) => !back.has(o.id))).filter((batch) => batch.length);
  if (!undo && item.kinds[0] === "remove-object") {
    const gone = scene.before.filter(([id, record]) => record && objects.has(id)).map(([id, record]) => ({ ...record, zAt: scene.orderBefore.indexOf(id) }));
    if (gone.length) entry.deletedObjectBatches = [...entry.deletedObjectBatches, gone].slice(-10);
  }
  entry.sceneRevision = (entry.sceneRevision ?? 0) + 1;
  entry.objectRender = null;
}

export function undoChange(entry, marks, locked = () => false, objectLocked = () => false) {
  const h = historyOf(entry), item = h.past[h.past.length - 1];
  if (!item) throw new HistoryConflict("Nothing to undo");
  if (item.scene) swapScene(entry, item, "undo", objectLocked);
  else swap(marks, item, item.after, item.before, locked, "undo");
  h.past.pop(); h.future.push(item);
  return item;
}

export function redoChange(entry, marks, locked = () => false, objectLocked = () => false) {
  const h = historyOf(entry), item = h.future[h.future.length - 1];
  if (!item) throw new HistoryConflict("Nothing to redo");
  if (item.scene) swapScene(entry, item, "redo", objectLocked);
  else swap(marks, item, item.before, item.after, locked, "redo");
  h.future.pop(); h.past.push(item);
  return item;
}

export const historyState = (entry) => ({ canUndo: historyOf(entry).past.length > 0, canRedo: historyOf(entry).future.length > 0,
  undoNext: historyOf(entry).past.at(-1)?.kinds ?? null });
