// #116 A2a: editable region sets kept as UVA records (kind `regionset`, id `rs:<16 hex>`; docs/rfc/region-set.md). A set is a document of its own,
// not marks on a canvas: nothing in a canvas, workspace or bundle refers to it, so builds that do not know the kind leave it untouched.
// A2b edits (add, update, merge, split, delete) under an expected revision, with stepwise undo. Confirming and rejecting (`review`) are a
// person's acts, reached only from the widget. Writes go one record at a time (never in a multi-record intent with another kind):
// an older build could not apply such an intent at all.
import { randomBytes } from "node:crypto";
import { bytes, clone, sigOf, claimStore, createLocks } from "../records/revisioned.js";

export const REGIONSET_SCHEMA = "estampes.regionset/1";
export const REGION_FRAME = "source-normalized";
// recordBytes leaves room under the store's 1 MiB per document for the change log and the wrapper.
export const REGION_LIMITS = Object.freeze({ total: 128, regions: 1000, outlinePoints: 128, holes: 8, setPoints: 20000, classChars: 64, recordBytes: 768 * 1024 });

export class RegionError extends Error {
  constructor(message, code) { super(message); this.name = "RegionError"; this.code = code; }
}

const HISTORY_EDITS = 20;
const IMPORTS_KEPT = 20;
const REJECTED_KEPT = 500; // outlines a person rejected that are no longer regions of the set
const SAME_SHAPE = 0.8; // overlap (IoU) at which a new detection is the rejected one again
// The same content gives the same text whatever order its keys are in.
const canonical = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
const VERDICTS = ["confirmed", "rejected", "unverified"];
const round = (v) => Math.round(v * 1e6) / 1e6;
const idOk = (id) => typeof id === "string" && /^rs:[0-9a-f]{16}$/.test(id);

// Coordinates have six decimals, so in millionths these are exact integers and collinear points give exactly 0.
const micro = (v) => Math.round(v * 1e6);
const side = (a, b, c) => Math.sign((micro(b[0]) - micro(a[0])) * (micro(c[1]) - micro(a[1])) - (micro(b[1]) - micro(a[1])) * (micro(c[0]) - micro(a[0])));
const within = (a, b, p) => p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
// Segments ab and cd: "cross" when they pass through each other, "touch" when they only meet or run along each other, else null.
function meet(a, b, c, d) {
  const s = side(a, b, c), t = side(a, b, d), u = side(c, d, a), v = side(c, d, b);
  if (s * t < 0 && u * v < 0) return "cross";
  return (!s && within(a, b, c)) || (!t && within(a, b, d)) || (!u && within(c, d, a)) || (!v && within(c, d, b)) ? "touch" : null;
}
const edges = (ringPoints) => ringPoints.map((p, i) => [p, ringPoints[(i + 1) % ringPoints.length]]);
const ringsMeet = (a, b) => edges(a).some(([p, q]) => edges(b).some(([r, t]) => meet(p, q, r, t)));
function inside(point, ringPoints) {
  let odd = false;
  for (const [a, b] of edges(ringPoints)) if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < a[0] + ((point[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) odd = !odd;
  return odd;
}
// A ring is simple: edges that are not neighbours never meet, and neighbours share only their common point (no doubling back).
function selfMeets(ringPoints) {
  const sides = edges(ringPoints), n = sides.length;
  return sides.some(([a, b], i) => sides.some(([c, d], j) => {
    if (j <= i) return false;
    if (j === i + 1) return !side(a, b, d) && (within(a, b, d) || within(c, d, a));
    if (i === 0 && j === n - 1) return !side(a, b, c) && (within(a, b, c) || within(c, d, b));
    return meet(a, b, c, d) !== null;
  }));
}
const shoelace = (points) => Math.abs(points.reduce((sum, a, i) => { const b = points[(i + 1) % points.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

// A traced pixel outline can pinch or run back along itself (a one-pixel neck or spur). Cuts it at every such place into simple loops and
// keeps the largest, so what is stored obeys the same rule as any other outline. null when nothing simple is left, or when edges cross
// outright anywhere (which loop is the region is then not known).
export function largestSimpleLoop(points) {
  const same = (a, b) => micro(a[0]) === micro(b[0]) && micro(a[1]) === micro(b[1]);
  const todo = [points.map(([x, y]) => [round(x), round(y)])];
  let best = null;
  // Each cut or added point makes progress; the bound only guards against an outline that would not settle.
  for (let pass = 0; todo.length; pass++) {
    if (pass > points.length * 6) return null;
    let ringPoints = todo.pop();
    ringPoints = ringPoints.filter((p, i) => !same(p, ringPoints[(i + 1) % ringPoints.length]));
    const n = ringPoints.length;
    if (n < 3) continue;
    // A repeated point splits the ring into two loops; both are looked at.
    let cut = null;
    for (let i = 0; i < n && !cut; i++) for (let j = i + 1; j < n; j++) if (same(ringPoints[i], ringPoints[j])) { cut = [i, j]; break; }
    if (cut) {
      const [i, j] = cut;
      todo.push(ringPoints.slice(i, j), [...ringPoints.slice(j), ...ringPoints.slice(0, i)]);
      continue;
    }
    // A point lying on another edge: put it into that edge, so a later pass splits there.
    let added = false;
    for (let k = 0; k < n && !added; k++) for (let e = 0; e < n; e++) {
      const a = ringPoints[e], b = ringPoints[(e + 1) % n], p = ringPoints[k];
      if (k !== e && k !== (e + 1) % n && !side(a, b, p) && within(a, b, p)) { ringPoints.splice(e + 1, 0, [...p]); added = true; break; }
    }
    if (added) { todo.push(ringPoints); continue; }
    if (!shoelace(ringPoints)) continue;
    if (selfMeets(ringPoints)) return null;
    if (!best || shoelace(ringPoints) > shoelace(best)) best = ringPoints;
  }
  return best;
}

// The regions engine's detections as regions to store, with what could not be kept counted, not dropped silently.
export function regionsFromDetections(detections) {
  const out = [];
  let skipped = 0, trimmed = 0, lost = 0, total = 0;
  for (const d of detections) {
    const traced = d.mark?.type === "polyline" ? d.mark.points.map((p) => [p.x, p.y]) : null;
    const kept = traced && largestSimpleLoop(traced);
    if (!kept || kept.length > REGION_LIMITS.outlinePoints) { skipped++; continue; }
    const before = shoelace(traced), after = shoelace(kept);
    total += before;
    if (kept.length !== traced.length || Math.abs(before - after) > 1e-9) { trimmed++; lost += Math.max(0, before - after); }
    out.push({ outline: kept });
  }
  return { regions: out, skipped, trimmed, trimmedAreaShare: total ? round(lost / total) : 0 };
}
// Holes lie strictly inside the outline and apart from each other, so a region's area is its outline less its holes.
function checkHoles(outline, holes, name) {
  holes.forEach((hole, i) => {
    if (ringsMeet(hole, outline) || !inside(hole[0], outline)) throw new RegionError(name + ": hole " + (i + 1) + " is not inside the outline", "input");
    for (const other of holes.slice(0, i)) {
      if (ringsMeet(hole, other) || inside(hole[0], other) || inside(other[0], hole)) throw new RegionError(name + ": its holes overlap", "input");
    }
  });
}

// A closed outline: at least 3 points of 0..1 (the space marks use) enclosing some area. Points outside the image are refused, never clamped.
function ring(points, what) {
  if (!Array.isArray(points) || points.length < 3) throw new RegionError(what + " needs at least 3 points", "input");
  if (points.length > REGION_LIMITS.outlinePoints) throw new RegionError(what + " has " + points.length + " points (at most " + REGION_LIMITS.outlinePoints + "; simplify it)", "limit");
  const out = points.map((p) => {
    const x = round(Number(p?.x ?? p?.[0])), y = round(Number(p?.y ?? p?.[1]));
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new RegionError(what + " has a point outside the image (0..1)", "input");
    return [x, y];
  });
  let area = 0;
  for (let i = 0; i < out.length; i++) { const a = out[i], b = out[(i + 1) % out.length]; area += a[0] * b[1] - b[0] * a[1]; }
  if (Math.abs(area) < 1e-9) throw new RegionError(what + " encloses no area", "input");
  if (selfMeets(out)) throw new RegionError(what + " crosses or touches itself (do not repeat a point, the first included)", "input");
  return out;
}

function checkClass(value, name) {
  if (typeof value !== "string" || !value.trim() || value.length > REGION_LIMITS.classChars) throw new RegionError(name + ": class is 1 to " + REGION_LIMITS.classChars + " characters", "input");
  return value.trim();
}
function checkShapeOf(outline, holes, name) {
  if (!Array.isArray(holes) || holes.length > REGION_LIMITS.holes) throw new RegionError(name + " has too many holes (at most " + REGION_LIMITS.holes + ")", "limit");
  const out = { outline: ring(outline, name) };
  if (holes.length) { out.holes = holes.map((h) => ring(h, name + " hole")); checkHoles(out.outline, out.holes, name); }
  return out;
}
function checkRegion(r, name) {
  const item = checkShapeOf(r?.outline, r?.holes ?? [], name);
  if (r.class !== undefined && r.class !== null) item.class = checkClass(r.class, name);
  if (r.confidence !== undefined) {
    if (!(typeof r.confidence === "number" && r.confidence >= 0 && r.confidence <= 1)) throw new RegionError(name + ": confidence is 0..1", "input");
    item.confidence = r.confidence;
  }
  return item;
}
const pointCount = (regions) => regions.reduce((n, r) => n + r.outline.length + (r.holes ?? []).reduce((m, h) => m + h.length, 0), 0);
function checkSetSize(regions) {
  if (regions.length > REGION_LIMITS.regions) throw new RegionError(regions.length + " regions; a set holds at most " + REGION_LIMITS.regions, "limit");
  const points = pointCount(regions);
  if (points > REGION_LIMITS.setPoints) throw new RegionError(points + " points in all; a set holds at most " + REGION_LIMITS.setPoints, "limit");
}
function checkRegions(regions) {
  if (!Array.isArray(regions) || !regions.length) throw new RegionError("a region set needs at least one region", "input");
  if (regions.length > REGION_LIMITS.regions) throw new RegionError(regions.length + " regions; a set holds at most " + REGION_LIMITS.regions, "limit");
  const out = regions.map((r, i) => ({ id: "r" + (i + 1), ...checkRegion(r, "region " + (i + 1)) }));
  checkSetSize(out);
  return out;
}

// Applies the operations in order to a copy of the regions. New ids continue from `next`, so an id is never used twice.
function applyOperations(regions, next, operations, by = "assistant") {
  const items = new Map(regions.map((r) => [r.id, r]));
  const touched = new Set();
  const take = (id) => {
    const r = items.get(id);
    if (!r) throw new RegionError("no region " + id + " in this set", "not-found");
    return r;
  };
  const remove = (id) => { take(id); items.delete(id); touched.add(id); };
  const add = (region, parents) => {
    const id = "r" + next++;
    items.set(id, { id, ...checkRegion(region, id), verification: "unverified", origin: "assistant", ...(parents ? { parents } : {}) });
    touched.add(id);
  };
  for (const op of operations) {
    if (op.op === "add") add(op.region);
    else if (op.op === "delete") for (const id of new Set(op.ids)) remove(id);
    else if (op.op === "merge") {
      const ids = [...new Set(op.ids)];
      if (ids.length < 2) throw new RegionError("a merge needs two or more different regions", "input");
      const classes = new Set(ids.map((id) => take(id).class));
      ids.forEach(remove);
      // The merged outline is given by the caller; a class all parts share is kept.
      add({ ...op.region, class: op.region?.class ?? (classes.size === 1 ? [...classes][0] : undefined) }, ids);
    } else if (op.op === "split") {
      if (!Array.isArray(op.regions) || op.regions.length < 2) throw new RegionError("a split needs two or more parts", "input");
      const parent = take(op.id);
      remove(op.id);
      for (const part of op.regions) add({ ...part, class: part?.class ?? parent.class }, [op.id]);
    } else if (op.op === "update") {
      const old = take(op.id), item = { ...old };
      if (op.outline === undefined && op.holes === undefined && op.class === undefined) throw new RegionError("update of " + op.id + " changes nothing", "input");
      if (op.outline !== undefined || op.holes !== undefined) {
        const shape = checkShapeOf(op.outline ?? old.outline, op.holes ?? old.holes ?? [], op.id);
        delete item.holes;
        Object.assign(item, shape);
        delete item.confidence; // it was about the old outline
      }
      if (op.class === null) delete item.class;
      else if (op.class !== undefined) item.class = checkClass(op.class, op.id);
      // Whatever a person confirmed, this is no longer it.
      item.verification = "unverified";
      item.editedBy = by;
      items.set(op.id, item);
      touched.add(op.id);
    } else throw new RegionError("unknown operation " + op.op, "input");
  }
  const after = [...items.values()];
  checkSetSize(after);
  // What undo needs: the regions as they were (with their places), and the ids that did not exist before.
  const before = regions.flatMap((r, i) => (touched.has(r.id) ? [{ at: i, region: r }] : []));
  const had = new Set(regions.map((r) => r.id));
  return { regions: after, next, before, added: after.filter((r) => !had.has(r.id)).map((r) => r.id) };
}

function revert(regions, { before, added }) {
  const gone = new Set([...added, ...before.map((b) => b.region.id)]);
  const out = regions.filter((r) => !gone.has(r.id));
  for (const { at, region } of before) out.splice(at, 0, region);
  return out;
}

// The history fits beside the regions: oldest changes are forgotten first, the creation (which answers a repeated create) is kept, and
// the newest change must fit, so that a change that was made can always be undone.
function fitHistory(record) {
  const [created, ...rest] = record.history;
  let kept = rest.slice(-HISTORY_EDITS);
  const size = () => bytes({ ...record, history: [created, ...kept] });
  while (kept.length > 1 && size() > REGION_LIMITS.recordBytes) kept = kept.slice(1);
  // The oldest memory of a rejection goes before a change is refused.
  while (record.rejected?.length && size() > REGION_LIMITS.recordBytes) record.rejected = record.rejected.slice(Math.ceil(record.rejected.length / 10));
  if (size() > REGION_LIMITS.recordBytes) throw new RegionError("the set with this change is larger than " + REGION_LIMITS.recordBytes + " bytes; change fewer or simpler regions at once", "limit");
  record.history = [created, ...kept];
}

export function summarize(record) {
  // Maps, not plain objects: a class may be named "constructor" or "__proto__".
  const classes = new Map(), verification = new Map(), count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let covered = 0;
  for (const r of record.regions) {
    if (r.class) count(classes, r.class);
    count(verification, r.verification);
    covered += shoelace(r.outline) - (r.holes ?? []).reduce((s, h) => s + shoelace(h), 0);
  }
  return {
    id: record.id, revision: record.revision, imageId: record.source.imageId, regions: record.regions.length, classes: Object.fromEntries(classes), verification: Object.fromEntries(verification),
    // A sum over regions: where regions overlap, the shared part counts once per region.
    summedAreaFraction: round(covered), createdAt: record.createdAt, updatedAt: record.updatedAt,
  };
}

const bbox = (ringPoints) => ringPoints.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [1, 1, 0, 0]);
const boxOverlap = (a, b) => {
  const shared = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return shared / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - shared || 1);
};
// Intersection over union of two outlines, sampled on a grid over both.
function outlineOverlap(a, b, A = bbox(a), B = bbox(b)) {
  const x0 = Math.min(A[0], B[0]), y0 = Math.min(A[1], B[1]), w = Math.max(A[2], B[2]) - x0, h = Math.max(A[3], B[3]) - y0, steps = 48;
  let both = 0, either = 0;
  for (let i = 0; i < steps; i++) for (let j = 0; j < steps; j++) {
    const p = [x0 + ((i + 0.5) / steps) * w, y0 + ((j + 0.5) / steps) * h], inA = inside(p, a), inB = inside(p, b);
    if (inA && inB) both++;
    if (inA || inB) either++;
  }
  return either ? both / either : 0;
}
// A rejected region that a change (or its undo) removes or reshapes is still remembered as rejected.
function keepTurnedDown(record, next) {
  const after = new Map(next.regions.map((r) => [r.id, r]));
  const gone = record.regions.filter((r) => r.verification === "rejected" && after.get(r.id)?.verification !== "rejected").map((r) => r.outline);
  if (gone.length) next.rejected = [...(record.rejected ?? []), ...gone].slice(-REJECTED_KEPT);
}

// Which of these regions are outlines a person has already rejected.
export function withoutRejected(items, rejected) {
  const boxed = rejected.map((outline) => [outline, bbox(outline)]);
  const kept = items.filter(({ outline }) => {
    const box = bbox(outline);
    return !boxed.some(([other, otherBox]) => boxOverlap(box, otherBox) >= 0.5 && outlineOverlap(outline, other, box, otherBox) >= SAME_SHAPE);
  });
  return { kept, dropped: items.length - kept.length };
}

// records: the record store. now: a clock for display times only.
export function createRegionStore({ records, total = REGION_LIMITS.total, now = () => new Date().toISOString() }) {
  if (!records) throw new Error("a region store needs the record store");
  const refused = claimStore(records, "regionset");
  if (refused) throw new RegionError(refused, "single-writer");
  const withLocks = createLocks();

  const fresh = async () => {
    for (let i = 0; i < 20; i++) {
      const id = "rs:" + randomBytes(8).toString("hex");
      if (!(await records.read("regionset", id))) return id;
    }
    throw new RegionError("could not allocate a region set id", "internal");
  };
  const all = async () => (await Promise.all((await records.list("regionset")).map((id) => records.read("regionset", id)))).filter(Boolean);

  return {
    // source: { imageId, sourceAssetSha256, derivedViewId? }; regions already in source-normalized coordinates.
    async create({ source, regions, provenance, origin = "assistant", commandId, by = "assistant" }) {
      const items = checkRegions(regions).map((r) => ({ ...r, verification: "unverified", origin }));
      const sig = sigOf({ source, regions: items });
      return withLocks(["create"], async () => {
        const have = await all();
        // The same command id again: the set it made, not another one.
        const again = commandId ? have.find((r) => r.history[0]?.commandId === commandId) : null;
        if (again) {
          if (again.history[0].sig !== sig) throw new RegionError("the command id " + commandId + " was used for a different change", "duplicate-command");
          return clone(again);
        }
        if (have.length >= total) throw new RegionError("the store holds the most region sets it allows (" + total + ")", "limit");
        const id = await fresh(), at = now();
        const record = { schema: REGIONSET_SCHEMA, id, revision: 1, createdAt: at, updatedAt: at, source: clone(source), frame: REGION_FRAME,
          provenance: clone(provenance), regions: items, nextRegion: items.length + 1, rejected: [], history: [{ revision: 1, commandId: commandId ?? null, by, at, kind: "create", sig }] };
        if (bytes(record) > REGION_LIMITS.recordBytes) throw new RegionError("the set is larger than " + REGION_LIMITS.recordBytes + " bytes; simplify the outlines or split it", "limit");
        await records.write("regionset", id, record, { line: { kind: "create", commandId: commandId ?? null } });
        return clone(record);
      });
    },

    // One change of one set: every operation or none. `commandId` makes a retry safe; `expectedRevision` refuses a change made against
    // a set that has moved on.
    async edit({ id, expectedRevision, commandId, operations, by = "assistant" }) {
      if (!commandId) throw new RegionError("a change needs a command id", "input");
      if (!Array.isArray(operations) || !operations.length) throw new RegionError("nothing to change", "input");
      const sig = sigOf(operations);
      return withLocks([id], async () => {
        const record = await this.read(id);
        const applied = record.history.find((h) => h.commandId === commandId);
        if (applied) {
          if (applied.sig !== sig) throw new RegionError("the command id " + commandId + " was used for a different change", "duplicate-command");
          return { status: "already-applied", record, added: applied.added };
        }
        if (record.revision !== expectedRevision) throw new RegionError("the set is at revision " + record.revision + ", not " + expectedRevision + "; read it again and retry", "conflict");
        const done = applyOperations(record.regions, record.nextRegion ?? record.regions.length + 1, operations, by === "user" ? "user" : "assistant");
        const at = now(), revision = record.revision + 1;
        const next = { ...record, revision, updatedAt: at, nextRegion: done.next, regions: done.regions,
          history: [...record.history, { revision, commandId, by, at, kind: "edit", sig, before: done.before, added: done.added }] };
        keepTurnedDown(record, next);
        fitHistory(next);
        await records.write("regionset", id, next, { line: { kind: "edit", commandId, revision } });
        return { status: "applied", record: clone(next), added: done.added };
      });
    },

    // Takes back the latest edit that has not been taken back; repeating it steps further back. A new revision, not a rewind.
    async undo({ id, expectedRevision, commandId, by = "assistant" }) {
      if (!commandId) throw new RegionError("an undo needs a command id", "input");
      return withLocks([id], async () => {
        const record = await this.read(id);
        const applied = record.history.find((h) => h.commandId === commandId);
        if (applied) {
          if (applied.kind !== "undo") throw new RegionError("the command id " + commandId + " was used for a different change", "duplicate-command");
          return { status: "already-applied", record, undid: applied.of };
        }
        if (record.revision !== expectedRevision) throw new RegionError("the set is at revision " + record.revision + ", not " + expectedRevision + "; read it again and retry", "conflict");
        const undone = new Set(record.history.filter((h) => h.kind === "undo").map((h) => h.of));
        const target = record.history.findLast((h) => h.kind === "edit" && !undone.has(h.commandId));
        if (!target) throw new RegionError("there is no change left to undo in this set's history", "not-found");
        const at = now(), revision = record.revision + 1;
        const next = { ...record, revision, updatedAt: at, regions: revert(record.regions, target),
          history: [...record.history, { revision, commandId, by, at, kind: "undo", of: target.commandId }] };
        keepTurnedDown(record, next);
        fitHistory(next);
        await records.write("regionset", id, next, { line: { kind: "undo", commandId, of: target.commandId, revision } });
        return { status: "applied", record: clone(next), undid: target.commandId };
      });
    },

    // A person's verdicts. Kept apart from the edit history: a verdict is taken back by giving another one, and verdicts must not push
    // edits out of what can be undone.
    async review({ id, expectedRevision, commandId, verdicts }) {
      if (!commandId) throw new RegionError("a verdict needs a command id", "input");
      if (!Array.isArray(verdicts) || !verdicts.length) throw new RegionError("nothing to change", "input");
      const sig = sigOf(verdicts);
      return withLocks([id], async () => {
        const record = await this.read(id);
        const applied = (record.reviews ?? []).find((r) => r.commandId === commandId);
        if (applied) {
          if (applied.sig !== sig) throw new RegionError("the command id " + commandId + " was used for a different change", "duplicate-command");
          return { status: "already-applied", record };
        }
        if (record.revision !== expectedRevision) throw new RegionError("the set is at revision " + record.revision + ", not " + expectedRevision + "; read it again and retry", "conflict");
        const wanted = new Map(verdicts.map((v) => [v.id, v.verdict]));
        for (const [regionId, verdict] of wanted) {
          if (!record.regions.some((r) => r.id === regionId)) throw new RegionError("no region " + regionId + " in this set", "not-found");
          if (!VERDICTS.includes(verdict)) throw new RegionError("unknown verdict " + verdict, "input");
        }
        const at = now(), revision = record.revision + 1;
        const next = { ...record, revision, updatedAt: at, regions: record.regions.map((r) => (wanted.has(r.id) ? { ...r, verification: wanted.get(r.id) } : r)),
          reviews: [...(record.reviews ?? []), { revision, commandId, at, sig }].slice(-HISTORY_EDITS) };
        fitHistory(next);
        await records.write("regionset", id, next, { line: { kind: "review", commandId, revision } });
        return { status: "applied", record: clone(next) };
      });
    },

    // The set a create command made, if it did: a retry is answered with it before anything is detected again.
    async madeBy(commandId) {
      const found = (await all()).find((r) => r.history[0]?.commandId === commandId);
      return found ? clone(found) : null;
    },

    // Outlines a person rejected on this image, less any that now stand confirmed.
    async rejectedOutlines(imageId) {
      const sets = (await all()).filter((r) => r.source.imageId === imageId);
      const regions = sets.flatMap((r) => r.regions);
      const confirmed = regions.filter((r) => r.verification === "confirmed").map((r) => r.outline);
      const rejected = [...regions.filter((r) => r.verification === "rejected").map((r) => r.outline), ...sets.flatMap((r) => r.rejected ?? [])];
      return withoutRejected(rejected.map((outline) => ({ outline })), confirmed).kept.map((r) => r.outline);
    },

    // The sets of these images, for a bundle: what a set is, without its change history.
    async exportSets(imageIds) {
      const wanted = new Set(imageIds);
      return (await all()).filter((r) => wanted.has(r.source.imageId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((r) => ({ id: r.id, source: r.source, frame: r.frame, provenance: r.provenance, regions: r.regions, nextRegion: r.nextRegion, ...(r.rejected?.length ? { rejected: r.rejected } : {}) }));
    },

    // A set read from a bundle. It is data from a file: every region is checked again. Ids and verdicts are kept, as the marks' are;
    // a set already here that is the same in every
    // carried respect (ids, outlines, values, verdicts, next id, provenance) is not made twice. A set may be empty (all regions deleted).
    async restore({ source, regions, provenance, nextRegion, rejected = [], retry = false }) {
      if (!Array.isArray(rejected) || rejected.length > REJECTED_KEPT) throw new RegionError("bad list of rejected outlines", "input");
      const remembered = rejected.map((outline, i) => checkRegion({ outline }, "rejected " + (i + 1)).outline);
      if (!Array.isArray(regions)) throw new RegionError("a region set needs its regions", "input");
      if (regions.length > REGION_LIMITS.regions) throw new RegionError(regions.length + " regions; a set holds at most " + REGION_LIMITS.regions, "limit");
      const seen = new Set();
      let highest = 0;
      const items = regions.map((r) => {
        const id = String(r?.id);
        if (!/^r[1-9]\d{0,9}$/.test(id) || seen.has(id)) throw new RegionError("bad or repeated region id " + id.slice(0, 16), "input");
        seen.add(id);
        highest = Math.max(highest, Number(id.slice(1)));
        const parents = Array.isArray(r.parents) ? r.parents.filter((p) => /^r\d{1,10}$/.test(p)).slice(0, 100) : [];
        return { id, ...checkRegion(r, id), verification: VERDICTS.includes(r.verification) ? r.verification : "unverified",
          origin: ["engine", "user", "assistant"].includes(r.origin) ? r.origin : "assistant", ...(["assistant", "user"].includes(r.editedBy) ? { editedBy: r.editedBy } : {}), ...(parents.length ? { parents } : {}) };
      });
      checkSetSize(items);
      const next = Math.max(highest + 1, Number.isSafeInteger(nextRegion) ? nextRegion : 0);
      // `importedFrom` says where a copy came from, not what it is.
      const what = (list, after, from, src, turnedDown) => { const { importedFrom: _i, ...kept } = from ?? {}; return canonical({ rejected: turnedDown, regions: list, next: after, provenance: kept, source: [src.sourceAssetSha256 ?? null, src.derivedViewId ?? null, src.recipeHash ?? null] }); };
      return withLocks(["create"], async () => {
        const have = await all();
        // Which bundles this set has answered for, whether it made the set or was found equal to it.
        const from = provenance?.importedFrom, key = from ? from.bundleId + "/" + from.regionSetId : null;
        const answers = (r) => r.provenance?.importedFrom?.bundleId + "/" + r.provenance?.importedFrom?.regionSetId === key || (r.imports ?? []).includes(key);
        // On a retry, such a set counts however it has been edited since.
        const made = retry && key && have.find((r) => r.source.imageId === source.imageId && answers(r));
        const same = made || have.find((r) => r.source.imageId === source.imageId && what(r.regions, r.nextRegion ?? r.regions.length + 1, r.provenance, r.source, r.rejected ?? []) === what(items, next, provenance, source, remembered));
        if (same) {
          // Remembered beside the content: no new revision.
          if (!key || answers(same)) return { record: clone(same), existed: true };
          // Under the set's own lock and from a fresh read: an edit or a verdict may have landed since.
          return withLocks([same.id], async () => {
            const current = await this.read(same.id);
            current.imports = [...(current.imports ?? []), key].slice(-IMPORTS_KEPT);
            await records.write("regionset", current.id, current, { line: { kind: "import", commandId: null } });
            return { record: clone(current), existed: true };
          });
        }
        if (have.length >= total) throw new RegionError("the store holds the most region sets it allows (" + total + ")", "limit");
        const id = await fresh(), at = now();
        const record = { schema: REGIONSET_SCHEMA, id, revision: 1, createdAt: at, updatedAt: at, source: clone(source), frame: REGION_FRAME,
          provenance: clone(provenance), regions: items, nextRegion: next, rejected: remembered,
          history: [{ revision: 1, commandId: null, by: "import", at, kind: "create", sig: sigOf({ source, regions: items }) }] };
        if (bytes(record) > REGION_LIMITS.recordBytes) throw new RegionError("the set is larger than " + REGION_LIMITS.recordBytes + " bytes", "limit");
        await records.write("regionset", id, record, { line: { kind: "create", commandId: null } });
        return { record: clone(record), existed: false };
      });
    },

    async read(id) {
      const record = idOk(id) ? await records.read("regionset", id) : null;
      if (!record) throw new RegionError("no such region set", "not-found");
      return record;
    },

    async list({ imageId }) {
      return (await all()).filter((r) => r.source.imageId === imageId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(summarize);
    },
  };
}
