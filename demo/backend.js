// The demo's server, in the page: the tools the canvas widget calls, over the
// same canvas-state code the real server uses. Nothing leaves the browser and
// nothing is stored; a reload starts again.
import * as canvas from "./src/canvas-state.js";
import { gestureGroups } from "./src/gesture-groups.js";
import { buildAnnotationEvent, formatAnnotationChatMessage } from "./src/interaction-protocol.js";
import { matchLocale } from "./src/i18n/index.js";
import { WIDTH, HEIGHT } from "./scene.js";
import { openingMarks, words, answer } from "./script.js";

const IMAGE_ID = "img:00000000de300000";

export function createBackend({ locale, image }) {
  const entry = { imageId: IMAGE_ID, width: WIDTH, height: HEIGHT, marks: new Map(), layers: [] };
  const w = words(locale);
  const epoch = "demo" + Math.random().toString(36).slice(2, 10);
  const commands = new Set();
  let counter = 0, hash = "";
  let pending = { reviews: [], fresh: [] };

  const addAssistant = (marks, name) => {
    if (!marks.length) return;
    const layer = canvas.drawingLayer(entry, name);
    for (const mark of marks) entry.marks.set(mark.id, { ...mark, layer: layer.id });
  };
  addAssistant(openingMarks(locale), w.layer);

  const marks = () => canvas.publicMarks(entry);
  const revision = () => {
    const next = JSON.stringify([marks(), canvas.publicLayers(entry), entry.gestureDecisions ?? null]);
    if (next !== hash) { hash = next; counter++; }
    return { epoch, counter, hash: String(counter) };
  };
  const groups = () => gestureGroups(marks(), entry, entry.gestureDecisions);
  const state = () => ({ width: WIDTH, height: HEIGHT, annotations: marks(), layers: canvas.publicLayers(entry), gestureGroups: groups(), objects: [], baseAsObject: false });
  const ok = (structuredContent, extra = {}) => ({ content: [{ type: "text", text: "ok" }], structuredContent, ...extra });

  const tools = {
    load_visual_canvas: ({ part = "canvas" }) => {
      const base = { kind: "estampes.visual_canvas", imageId: IMAGE_ID, part };
      if (part === "marks") return ok({ ...base, annotations: marks(), revision: String(counter) });
      if (part === "check") return ok({ ...base, check: null });
      if (part === "image") return ok({ ...base, width: WIDTH, height: HEIGHT, objects: [], baseAsObject: false, image });
      return ok({ ...base, ...state(), image, views: [] });
    },
    load_visual_region: () => { throw new Error("demo: no detail tiles"); },
    documents_get_changes: ({ documents }) => {
      const now = revision();
      return ok({ kind: "estampes.documents_changes", epoch, documents: documents.map(({ documentId, sinceRevision }) => {
        if (documentId !== IMAGE_ID) return { documentId, status: "missing" };
        const same = sinceRevision?.epoch === epoch && sinceRevision.counter === now.counter;
        return { documentId, status: same ? "unchanged" : "snapshot", revision: now, ...(same ? {} : { snapshot: state() }) };
      }) });
    },
    edit_visual_canvas: ({ layers = [], order, marks: changed = [], remove = [], history, commandId }) => {
      const replayed = !!commandId && commands.has(commandId);
      let edits = [];
      if (!replayed && history) edits = [(history.action === "undo" ? canvas.undoCanvasEdit : canvas.redoCanvasEdit)(entry)];
      else if (!replayed) edits = canvas.editCanvas(entry, { layers, order: order?.left, marks: changed.map(({ side: _s, ...m }) => m), remove: remove.map((r) => r.id), resolveUser: ({ side: _s, ...m }) => m });
      if (commandId) commands.add(commandId);
      return ok({ kind: "estampes.canvas_edit", imageId: IMAGE_ID, ...(replayed ? { replayed } : {}), edits: edits.map((e) => ({ ...e, side: "left" })),
        annotations: marks(), layers: canvas.publicLayers(entry), history: { left: canvas.canvasHistory(entry) } });
    },
    commands_get_status: ({ documentId, commandIds }) => ok({ kind: "estampes.commands_status", documentId,
      commands: commandIds.map((commandId) => ({ commandId, status: commands.has(commandId) ? "applied" : "unknown" })) }),
    review_visual_finding: ({ markId, review, reason }) => {
      const mark = canvas.reviewFinding(entry, markId, review, reason);
      pending.reviews = [...pending.reviews.filter((r) => r.id !== markId), { id: markId, review }];
      return ok({ kind: "estampes.finding_review", imageId: IMAGE_ID, mark });
    },
    review_gesture_group: ({ memberIds, verdict }) => ok({ kind: "estampes.gesture_review", imageId: IMAGE_ID, memberIds, verdict, gestureGroups: groups() }),
    validate_visual_annotations: ({ annotations, intent = "free-annotate", note = "", replyQuote = "", gestureDecisions = [] }, meta) => {
      const checked = annotations.map((a) => ({ ...a, author: "user", grounding: "user-pointer" }));
      const event = buildAnnotationEvent({ image: { imageId: IMAGE_ID, width: WIDTH, height: HEIGHT }, annotations: checked, intent, note, replyQuote, gestureDecisions });
      event.image.sourceKind = "image";
      pending.fresh.push(...checked.filter((a) => !entry.marks.has(a.id)));
      const layer = canvas.storeUserMarks(entry, checked);
      return ok({ kind: "estampes.validated_annotations", imageId: IMAGE_ID, count: checked.length, annotations: checked, event,
        chatMessage: formatAnnotationChatMessage(event, { locale: matchLocale(meta?.["estampes/locale"]) ?? locale }),
        ...(layer ? { layer: { id: layer.id, name: layer.name } } : {}) });
    },
  };

  return {
    // What present_visual would hand the widget when the card opens.
    opening: () => ({
      content: [{ type: "text", text: "demo canvas" }],
      structuredContent: { kind: "estampes.visual_surface", protocol: "estampes.visual/2", imageId: IMAGE_ID, width: WIDTH, height: HEIGHT,
        views: [], marks: marks(), layers: canvas.publicLayers(entry), coordinateSystem: "normalized-top-left" },
      _meta: { "estampes/image": image, "estampes/views": [], "estampes/annotations": marks(), "estampes/baseAsObject": false, "estampes/objects": [] },
    }),
    call({ name, arguments: args = {}, _meta }) {
      try {
        if (!Object.hasOwn(tools, name)) throw new Error(locale === "zh-TW" ? "線上示範沒有這個功能，請自行架設 Estampes 使用。" : "Not part of this online demo. Run Estampes yourself to use it.");
        return tools[name](args, _meta);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: String(error?.message || error) }] };
      }
    },
    // The scripted assistant's turn.
    reply() {
      const edits = canvas.takeUserEdits(entry);
      const out = answer({ locale, edits, ...pending, marks: marks() });
      pending = { reviews: [], fresh: [] };
      addAssistant(out.add, w.reply);
      return out.text;
    },
    marks,
  };
}
