// Capability search (issue #244, L0): a bounded, deterministic keyword search
// over the installed modules' capabilities, so a model can find what it needs
// without reading the whole catalog. It reads manifests only; it never runs
// anything and never changes what execute_module allows.
//
// Module-authored text (names, titles, descriptions) is untrusted data: it is
// stripped of control characters, cut to a fixed length and returned only in
// data fields.
import { allCapabilities } from "./model-capabilities.js";
import { createHash } from "node:crypto";
import { localized } from "./manifest.js";
import { capabilityPermissions, pendingApproval, riskOf } from "./permissions.js";
import { foldHan } from "./search-fold.js";

export const SEARCH_DEFAULTS = { limit: 10, maxLimit: 25, maxBytes: 16 * 1024, summaryChars: 120, titleChars: 60 };

const clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
const cut = (s, n) => { const c = [...clean(s)]; return c.length > n ? { text: c.slice(0, n - 1).join("") + "…", truncated: true } : { text: c.join(""), truncated: false }; };

// Ranking is lexical and offline. A query and a manifest are reduced to the
// same words: NFKC, lower case, traditional and simplified Han folded together,
// text split where the script changes, and CJK runs (which have no spaces) cut
// into single characters and adjacent pairs. None of the lists below names a
// module or capability.
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
const SCRIPT_RUNS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const fold = (text) => foldHan(String(text ?? "").normalize("NFKC").toLowerCase());
const words = (list) => list.split(" ").map(fold);
// Function words. They are dropped: sharing one says nothing about the task.
const STOP_LATIN = new Set("a an the of to in on at by for with and or is are be it this that my me i you we do does how what can please some from as".split(" "));
const STOP_CJK = words("幫我 請 這個 這 那個 那 的 了 把 給 我 你 想 要 嗎 呢 吧 和 與 或 在 是 有 看看 然後"); // stop words, not user-visible text. i18n-ignore
// Measure words are removed without splitting, so that the words around them stay adjacent.
const JOIN_CJK = words("一個 一條 一下"); // measure words, not user-visible text. i18n-ignore
// Words for the thing every request on a visual canvas is about. They may raise a
// score, but do not make a match on their own unless the query has nothing else.
const GENERIC = new Set(words("image images photo photos picture pictures 照片 圖片")); // generic words, not user-visible text. i18n-ignore
// A number with an electrical unit also says which quantity is meant.
const UNITS = [
  [/\d\s*(?:[kmu]?v(?![a-z])|伏)/i, "voltage 電壓"], // i18n-ignore
  [/\d\s*(?:[kmg]?(?:Ω|ω|ohms?)|[kmg]?歐)/i, "resistance resistor 電阻"], // i18n-ignore
  [/\d\s*[kmg]?hz(?![a-z])/i, "frequency 頻率"], // i18n-ignore
  [/\d\s*db(?![a-z])/i, "gain 增益"], // i18n-ignore
  [/\d\s*[pnuµμm]f(?![a-z])/i, "capacitance capacitor 電容"], // i18n-ignore
  [/\d\s*[munµμ]?a(?![a-z])/i, "current 電流"], // i18n-ignore
];

export function tokens(text) {
  const out = [];
  for (const run of fold(clean(text)).split(/[^\p{L}\p{N}]+/u).flatMap((r) => r.match(SCRIPT_RUNS) ?? [])) {
    if (CJK.test(run)) {
      let parts = [JOIN_CJK.reduce((t, w) => t.split(w).join(""), run)];
      for (const stop of STOP_CJK) parts = parts.flatMap((p) => p.split(stop));
      for (const part of parts) {
        const chars = [...part];
        out.push(...chars);
        for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
      }
    } else if (!STOP_LATIN.has(run) && !/^\p{N}+$/u.test(run)) {
      out.push(run.length > 3 && run.endsWith("s") && !run.endsWith("ss") ? run.slice(0, -1) : run);
    }
  }
  return out;
}

const queryWords = (query) => {
  const units = UNITS.filter(([re]) => re.test(clean(query).normalize("NFKC"))).map(([, add]) => add);
  return [...new Set(tokens([query, ...units].join(" ")))];
};
const isWeak = (w) => GENERIC.has(w) || ([...w].length === 1 && CJK.test(w));

const stable = (v) => Array.isArray(v) ? "[" + v.map(stable).join(",") + "]"
  : v && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}" : JSON.stringify(v ?? null);
const sha = (s) => createHash("sha256").update(s).digest("hex");

// The hash of what a caller must send and may get: it changes whenever the
// input schema, target or permissions of the capability change.
export function schemaHash(manifest, cap) {
  return sha(stable({ input: cap.inputSchema, target: manifest.v2?.targets[cap.id] ?? cap.target, permissions: capabilityPermissions(manifest, cap), ...(manifest.v2?.derives?.[cap.id] ? { derives: manifest.v2.derives[cap.id] } : {}), ...(manifest.v2?.outputs?.[cap.id] ? { output: manifest.v2.outputs[cap.id] } : {}) })).slice(0, 16);
}

const everyLanguage = (o, field) => [...new Set([o[field], ...Object.values(o[field + "I18n"] ?? {})])].filter(Boolean).join(" ");

export function buildIndex(mods, lang = "zh-TW") {
  const docs = [];
  for (const mod of mods) {
    const m = mod.manifest;
    allCapabilities(m).forEach((c, order) => {
      const title = localized(c, "title", lang) ?? c.id;
      // Only the last part of the id: the reverse-DNS prefix is not about the task.
      const fields = {
        id: tokens(m.id.split(".").at(-1) + " " + c.id), title: tokens(everyLanguage(c, "title") || c.id), module: tokens(everyLanguage(m, "name")),
        category: tokens(m.category ?? ""), keywords: tokens((c.keywords ?? []).join(" ")), description: tokens((c.description ?? "") + " " + everyLanguage(m, "description")),
      };
      docs.push({ mod, cap: c, order, title, fields });
    });
  }
  const df = new Map();
  for (const d of docs) for (const t of new Set(Object.values(d.fields).flat())) df.set(t, (df.get(t) ?? 0) + 1);
  const fingerprint = sha(mods.map((x) => [x.manifest.id, x.manifest.version, x.record.state, (x.record.granted ?? []).join(",")].join("|")).sort().join("\n") + "\n" + lang + "|rank2").slice(0, 12);
  return { docs, df, n: docs.length, fingerprint };
}

const WEIGHT = { id: 6, title: 5, keywords: 4, module: 3, category: 2, description: 1 };
// Fields that say what a capability is for; a word found only elsewhere is weaker evidence.
const NAMING = new Set(["id", "title", "keywords", "module"]);
const SINGLE_CHARACTER = 0.3;

// 0 means "not a match". Besides an id or title lookup, a match needs one query
// word in a naming field, or two query words anywhere (one, if the query only
// has one). A single shared character or a generic word is not enough.
function score(index, doc, query, { all, strong }) {
  const q = clean(query).toLowerCase();
  let s = 0, named = false, found = 0;
  const full = (doc.mod.manifest.id + "/" + doc.cap.id).toLowerCase();
  if (q && (q === doc.cap.id.toLowerCase() || q === full)) { s += 100; named = true; }
  else if (q && ((q.length >= 4 && full.includes(q)) || clean(doc.title).toLowerCase() === q)) { s += 40; named = true; }
  for (const w of all) {
    const idf = Math.log(1 + (index.n - (index.df.get(w) ?? 0) + 0.5) / ((index.df.get(w) ?? 0) + 0.5));
    const weight = [...w].length === 1 && CJK.test(w) ? SINGLE_CHARACTER : 1;
    let hit = false;
    for (const [field, list] of Object.entries(doc.fields)) {
      const tf = list.filter((t) => t === w).length;
      if (!tf) continue;
      s += WEIGHT[field] * weight * idf * (tf / (tf + 1.2));
      hit = true;
      if (NAMING.has(field) && strong.has(w)) named = true;
    }
    if (hit && strong.has(w)) found++;
  }
  return named || (found && found >= Math.min(2, strong.size)) ? s : 0;
}

function encodeCursor(offset, fp, key) { return Buffer.from(offset + "." + fp + "." + key).toString("base64url"); }
function decodeCursor(c) {
  try { const [o, fp, key] = Buffer.from(c, "base64url").toString("utf8").split("."); const offset = Number(o); if (Number.isInteger(offset) && offset >= 0 && fp && key) return { offset, fp, key }; } catch { /* below */ }
  return null;
}

export class SearchError extends Error {
  constructor(message, code = "invalid") { super(message); this.code = code; }
}

// One result row: a fixed, small shape.
function row(doc, score, lang) {
  const { mod, cap } = doc, m = mod.manifest;
  const summary = cut(cap.description || localized(m, "description", lang), SEARCH_DEFAULTS.summaryChars);
  const title = cut(doc.title, SEARCH_DEFAULTS.titleChars);
  return {
    module: m.id, capability: cap.id, title: title.text, summary: summary.text, ...(summary.truncated ? { summaryTruncated: true } : {}),
    category: m.category, state: mod.record.state, enabled: mod.record.state === "enabled",
    target: m.v2?.targets[cap.id] ?? cap.target, risk: riskOf(capabilityPermissions(m, cap)),
    leavesServer: !!cap.profile?.dataFlow?.leavesServer, ...(cap.async ? { async: true } : {}),
    schemaHash: schemaHash(m, cap), score: Math.round(score * 100) / 100,
  };
}

// search(index, { query, category, state, limit, cursor, maxBytes }) -> a page.
// total counts every match; returned is this page; complete says whether
// this page ends the list. A page that is cut by the byte budget says so.
export function searchCapabilities(index, { query = "", category, state = "enabled", limit = SEARCH_DEFAULTS.limit, cursor, maxBytes = SEARCH_DEFAULTS.maxBytes, lang = "zh-TW" } = {}) {
  const cap = Math.min(Math.max(1, Math.floor(limit) || SEARCH_DEFAULTS.limit), SEARCH_DEFAULTS.maxLimit);
  const key = sha(JSON.stringify([clean(query).toLowerCase(), category ?? "", state])).slice(0, 8);
  let offset = 0;
  if (cursor) {
    const c = decodeCursor(cursor);
    if (!c) throw new SearchError("this cursor is not valid; search again without one", "cursor");
    if (c.fp !== index.fingerprint) throw new SearchError("the module catalog changed since that page was made; search again from the start", "stale-cursor");
    if (c.key !== key) throw new SearchError("this cursor belongs to a different query, category or state; search again without it", "cursor");
    offset = c.offset;
  }
  const all = queryWords(query);
  const specific = all.filter((w) => !isWeak(w));
  const terms = { all, strong: new Set(specific.length ? specific : all) };
  const asked = clean(query) !== "";
  const matches = [];
  for (const doc of index.docs) {
    if (state === "enabled" && doc.mod.record.state !== "enabled") continue;
    if (category && doc.mod.manifest.category !== category) continue;
    if (!asked) { matches.push({ doc, s: 0 }); continue; }
    const s = score(index, doc, query, terms);
    if (s > 0) matches.push({ doc, s });
  }
  matches.sort((a, b) => b.s - a.s || a.doc.mod.manifest.id.localeCompare(b.doc.mod.manifest.id) || (asked ? a.doc.order - b.doc.order : a.doc.cap.id.localeCompare(b.doc.cap.id)));
  const total = matches.length;
  const rows = [];
  let bytes = 0, byBudget = false;
  for (const { doc, s } of matches.slice(offset, offset + cap)) {
    const r = row(doc, s, lang);
    const size = Buffer.byteLength(JSON.stringify(r));
    if (rows.length && bytes + size > maxBytes) { byBudget = true; break; }
    rows.push(r); bytes += size;
  }
  const next = offset + rows.length;
  const complete = next >= total;
  return {
    query: clean(query), state, ...(category ? { category } : {}), total, returned: rows.length, offset, complete,
    ...(complete ? {} : { nextCursor: encodeCursor(next, index.fingerprint, key) }),
    ...(byBudget ? { truncatedByBudget: true } : {}), results: rows,
    ...(total === 0 ? { hint: state === "enabled" ? "no enabled capability matched; try other words, or state \"any\" to include modules that are not enabled yet" : "no capability matched; try other words, or list_modules for a compact catalog" } : {}),
  };
}

// A compact module list (issue #244, L0 listing): one small row per module,
// bounded and paged the same way as search_capabilities. Ordered by id.
export function compactModules(mods, { state = "any", limit = SEARCH_DEFAULTS.limit, cursor, maxBytes = SEARCH_DEFAULTS.maxBytes, lang = "zh-TW" } = {}) {
  const cap = Math.min(Math.max(1, Math.floor(limit) || SEARCH_DEFAULTS.limit), SEARCH_DEFAULTS.maxLimit);
  const list = mods.filter((m) => state === "any" || m.record.state === "enabled").sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  const fingerprint = sha(mods.map((x) => [x.manifest.id, x.manifest.version, x.record.state, (x.record.granted ?? []).join(",")].join("|")).sort().join("\n") + "\n" + lang).slice(0, 12);
  const key = sha("list|" + state).slice(0, 8);
  let offset = 0;
  if (cursor) {
    const c = decodeCursor(cursor);
    if (!c) throw new SearchError("this cursor is not valid; list again without one", "cursor");
    if (c.fp !== fingerprint) throw new SearchError("the module catalog changed since that page was made; list again from the start", "stale-cursor");
    if (c.key !== key) throw new SearchError("this cursor belongs to a different state filter; list again without it", "cursor");
    offset = c.offset;
  }
  const rows = [];
  let bytes = 0, byBudget = false;
  for (const mod of list.slice(offset, offset + cap)) {
    const m = mod.manifest;
    const r = { id: m.id, name: cut(localized(m, "name", lang) ?? m.id, SEARCH_DEFAULTS.titleChars).text, version: m.version, state: mod.record.state, category: m.category,
      capabilities: m.capabilities.map((c) => c.id), ...(pendingApproval(m, mod.record) ? { needsApproval: pendingApproval(m, mod.record) } : {}) };
    const size = Buffer.byteLength(JSON.stringify(r));
    if (rows.length && bytes + size > maxBytes) { byBudget = true; break; }
    rows.push(r); bytes += size;
  }
  const next = offset + rows.length, complete = next >= list.length;
  return { state, total: list.length, returned: rows.length, offset, complete, ...(complete ? {} : { nextCursor: encodeCursor(next, fingerprint, key) }),
    ...(byBudget ? { truncatedByBudget: true } : {}), modules: rows };
}
