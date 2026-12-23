// Pure validation support. No stores, clocks, filesystem or runtime grants.
import { createHash } from "node:crypto";
import { types } from "node:util";
import { z } from "zod";

export const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
export const RevisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const ContentHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const TimestampSchema = z.iso.datetime({ offset: false });
export const FiniteSchema = z.number().finite();

export class DocumentValidationError extends Error {
  constructor(code, message, path = []) {
    super(message);
    this.name = "DocumentValidationError";
    this.code = code;
    this.path = [...path];
  }
}

// Characters whose JSON encoding can differ from their UTF-8 bytes: quote,
// backslash, control characters and surrogates.
const NEEDS_ESCAPE_CHECK = /["\\\u0000-\u001f\ud800-\udfff]/;

// Inspect descriptors before values: accessors, cycles and exotic prototypes
// must not execute user code or overflow a recursive Zod parser.
export function assertJson(value, { maxBytes = MAX_DOCUMENT_BYTES, maxDepth = 32, maxNodes = 4_000_000 } = {}) {
  const active = new WeakSet();
  let bytes = 0, nodes = 0;
  const add = (n, path) => {
    bytes += n;
    if (bytes > maxBytes) throw new DocumentValidationError("LIMIT", "JSON byte limit exceeded", path);
  };
  // Encoded length of a string, computed by native code. A per-character loop
  // here was most of the cold-open time of a large Document: every validation
  // and hash walks each string again.
  const addString = (value, path) => {
    // Every code unit encodes to at least one byte, so an over-long string is
    // rejected before any escaped copy of it is made.
    if (value.length + 2 > maxBytes - bytes) add(value.length + 2, path);
    if (!NEEDS_ESCAPE_CHECK.test(value)) add(Buffer.byteLength(value) + 2, path);
    else add(Buffer.byteLength(JSON.stringify(value)), path);
  };
  // One shared path stack: errors copy it, so it need not be rebuilt per value.
  const path = [];
  const visit = (v, depth) => {
    if (++nodes > maxNodes || depth > maxDepth) throw new DocumentValidationError("LIMIT", "JSON structure limit exceeded", path);
    if (v === null || typeof v === "boolean" || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) {
      // null, booleans and finite numbers are ASCII, spelled as String() does.
      if (typeof v === "string") addString(v, path); else add(String(v).length, path);
      return;
    }
    if (typeof v !== "object") throw new DocumentValidationError("INVALID_INPUT", "Expected finite JSON data", path);
    if (types.isProxy(v)) throw new DocumentValidationError("INVALID_INPUT", "Proxy input is not JSON", path);
    const array = Array.isArray(v), proto = Object.getPrototypeOf(v);
    if ((!array && proto !== Object.prototype && proto !== null) || (array && proto !== Array.prototype)) {
      throw new DocumentValidationError("INVALID_INPUT", "Expected a plain JSON object or array", path);
    }
    if (active.has(v)) throw new DocumentValidationError("INVALID_INPUT", "Cyclic JSON input", path);
    active.add(v);
    const own = Reflect.ownKeys(v), keys = array ? own.filter(k => k !== "length") : own;
    if (array && keys.length !== v.length) throw new DocumentValidationError("INVALID_INPUT", "Sparse or decorated array", path);
    add(2 + Math.max(0, keys.length - 1), path);
    for (const key of keys) {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (typeof key !== "string" || !d.enumerable || !Object.hasOwn(d, "value") || (array && !/^(0|[1-9][0-9]*)$/.test(key))) {
        throw new DocumentValidationError("INVALID_INPUT", "Non-JSON property or accessor", path);
      }
      if (!array) { addString(key, path); add(1, path); }
      path.push(array ? Number(key) : key);
      visit(d.value, depth + 1);
      path.pop();
    }
    active.delete(v);
  };
  visit(value, 0);
  return value;
}

function jsonGuardSchema(limits) {
  return z.unknown().superRefine((v, ctx) => {
    try { assertJson(v, limits); }
    catch (e) { if (!(e instanceof DocumentValidationError)) throw e; issue(ctx, e.code, e.message, e.path); }
  });
}
export const jsonSchema = limits => jsonGuardSchema(limits).transform(value => JSON.parse(canonicalJson(value, limits)));
export const bounded = (schema, limits) => jsonGuardSchema(limits).pipe(schema);
export function issue(ctx, code, message, path = []) {
  ctx.addIssue({ code: "custom", message, path, params: { documentCode: code } });
}
export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const first = result.error.issues[0];
  throw new DocumentValidationError(first.params?.documentCode ?? (first.path.at(-1) === "schema" && first.code === "invalid_value" ? "UNSUPPORTED_SCHEMA" : first.code === "too_big" ? "LIMIT" : "INVALID_INPUT"), first.message, first.path);
}

export function canonicalJson(value, limits) {
  assertJson(value, limits);
  const encode = v => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(encode).join(",") + "]";
    return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + encode(v[k])).join(",") + "}";
  };
  return encode(value);
}
export const hashJson = value => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const cloneJson = value => JSON.parse(canonicalJson(value));
