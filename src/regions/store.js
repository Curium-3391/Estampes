// #116 A2a: editable region sets kept as UVA records (kind `regionset`, id `rs:<16 hex>`; docs/rfc/region-set.md). A set is a document of its own,
// not marks on a canvas: nothing in a canvas, workspace or bundle refers to it, so builds that do not know the kind leave it untouched.
// A2a creates and reads; edit operations and undo are A2b. Writes go one record at a time (never in a multi-record intent with another kind):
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
function ring(points, what, count) {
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
  count.points += out.length;
  return out;
}

function checkRegions(regions) {
  if (!Array.isArray(regions) || !regions.length) throw new RegionError("a region set needs at least one region", "input");
  if (regions.length > REGION_LIMITS.regions) throw new RegionError(regions.length + " regions; a set holds at most " + REGION_LIMITS.regions, "limit");
  const count = { points: 0 };
  const out = regions.map((r, i) => {
    const name = "region " + (i + 1);
    const holes = r?.holes ?? [];
    if (!Array.isArray(holes) || holes.length > REGION_LIMITS.holes) throw new RegionError(name + " has too many holes (at most " + REGION_LIMITS.holes + ")", "limit");
    const item = { id: "r" + (i + 1), outline: ring(r?.outline, name, count) };
    if (holes.length) { item.holes = holes.map((h) => ring(h, name + " hole", count)); checkHoles(item.outline, item.holes, name); }
    if (r.class !== undefined) {
      if (typeof r.class !== "string" || !r.class.trim() || r.class.length > REGION_LIMITS.classChars) throw new RegionError(name + ": class is 1 to " + REGION_LIMITS.classChars + " characters", "input");
      item.class = r.class.trim();
    }
    if (r.confidence !== undefined) {
      if (!(typeof r.confidence === "number" && r.confidence >= 0 && r.confidence <= 1)) throw new RegionError(name + ": confidence is 0..1", "input");
      item.confidence = r.confidence;
    }
    return item;
  });
  if (count.points > REGION_LIMITS.setPoints) throw new RegionError(count.points + " points in all; a set holds at most " + REGION_LIMITS.setPoints, "limit");
  return out;
}

const area = (points) => Math.abs(points.reduce((s, a, i) => { const b = points[(i + 1) % points.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

export function summarize(record) {
  // Maps, not plain objects: a class may be named "constructor" or "__proto__".
  const classes = new Map(), verification = new Map(), count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let covered = 0;
  for (const r of record.regions) {
    if (r.class) count(classes, r.class);
    count(verification, r.verification);
    covered += area(r.outline) - (r.holes ?? []).reduce((s, h) => s + area(h), 0);
  }
  return {
    id: record.id, revision: record.revision, imageId: record.source.imageId, regions: record.regions.length, classes: Object.fromEntries(classes), verification: Object.fromEntries(verification),
    // A sum over regions: where regions overlap, the shared part counts once per region.
    summedAreaFraction: round(covered), createdAt: record.createdAt, updatedAt: record.updatedAt,
  };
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
          provenance: clone(provenance), regions: items, rejected: [], history: [{ revision: 1, commandId: commandId ?? null, by, at, kind: "create", sig }] };
        if (bytes(record) > REGION_LIMITS.recordBytes) throw new RegionError("the set is larger than " + REGION_LIMITS.recordBytes + " bytes; simplify the outlines or split it", "limit");
        await records.write("regionset", id, record, { line: { kind: "create", commandId: commandId ?? null } });
        return clone(record);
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
