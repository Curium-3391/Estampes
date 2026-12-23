// The demo's "assistant". There is no AI behind this page: these are fixed
// sentences, filled in from what the visitor actually did on the canvas.
import { assessmentInput } from "./src/assessment.js";
import { PARTS, WIDTH, HEIGHT } from "./scene.js";

const box = (id, part, shift = [0, 0]) => {
  const [x, y, x2, y2] = PARTS[part].rect;
  return { id, type: "rect", x: (x - 8 + shift[0]) / WIDTH, y: (y - 8 + shift[1]) / HEIGHT, x2: (x2 + 8 + shift[0]) / WIDTH, y2: (y2 + 8 + shift[1]) / HEIGHT };
};

const TEXT = {
  en: {
    layer: "AI first look", reply: "AI reply",
    u1: ["U1 main chip", "The marking reads DEMO-328. Probably the microcontroller."],
    reg: ["U2 regulator?", "I think this is the voltage regulator, but I am not sure."],
    usb: ["USB", "Power and data come in here."],
    hello: "I marked three things on the board. One of my boxes is wrong: can you find it and drag it onto the right part? You can also circle anything, press “Send marks to AI”, and I will answer.",
    fixed: "Thanks, you moved my “U2 regulator?” box onto U2. My first guess was on the crystal Y1. Your place is now the one on the canvas, so I will not move it back.",
    moved: (p) => `You moved my box, and it is now on ${p}.`,
    still: "My “U2 regulator?” box is still on the crystal Y1. Try dragging it to the chip at the lower right.",
    confirmed: (l) => `You confirmed my note on “${l}”.`,
    rejected: (l) => `You rejected my note on “${l}”. I will remember that and not claim it again for that spot.`,
    removed: (l) => `You deleted the mark “${l}”.`,
    pointed: (p) => `You are pointing at ${p}. I boxed it and labelled it on the canvas.`,
    nothing: "You marked an empty area of the board. I do not see a part there.",
    idle: "Nothing changed yet. Drag one of my boxes, confirm or reject a note below the picture, or draw a mark of your own.",
    found: "you asked about this",
  },
  "zh-TW": {
    layer: "AI 第一次看", reply: "AI 回覆",
    u1: ["U1 主晶片", "印字是 DEMO-328，應該是微控制器。"],
    reg: ["U2 穩壓器？", "我覺得這是穩壓器，但不太確定。"],
    usb: ["USB", "電源和資料從這裡進來。"],
    hello: "我在電路板上標了三個東西，其中一個框錯了。可以幫我找出來，拖到正確的零件上嗎？你也可以自己圈任何地方，按「把標註傳給 AI」，我會回答。",
    fixed: "謝謝，你把我的「U2 穩壓器？」框移到 U2 了。我原本猜在石英震盪器 Y1 上。畫布上現在以你的位置為準，我不會移回去。",
    moved: (p) => `你移動了我的框，它現在在${p}上。`,
    still: "我的「U2 穩壓器？」框還在石英震盪器 Y1 上。試著把它拖到右下角那顆晶片。",
    confirmed: (l) => `你確認了我對「${l}」的說明。`,
    rejected: (l) => `你否決了我對「${l}」的說明。我會記住，不會在同一個位置再這樣主張。`,
    removed: (l) => `你刪掉了「${l}」這個標記。`,
    pointed: (p) => `你指的是${p}。我在畫布上框起來並標上名稱了。`,
    nothing: "你標的地方是板子的空白處，我沒有看到零件。",
    idle: "目前還沒有變化。拖拉我的框、在圖片下方確認或否決說明，或自己畫一個標記。",
    found: "你問的是這個",
  },
};
export const words = (locale) => TEXT[locale] ?? TEXT.en;

// The marks on the canvas when the page opens. The second one is wrong on purpose.
export function openingMarks(locale) {
  const w = words(locale);
  const claim = (mark, [label, note], confidence, says) => ({
    ...mark, label, note, author: "assistant", color: "orange", grounding: "model-estimate",
    ...assessmentInput({ confidence, evidence: [{ says, kind: "visual", region: [mark.x, mark.y, mark.x2, mark.y2] }] }, { observer: "model", images: { left: "img" }, where: "demo.evidence" }),
  });
  return [
    claim(box("ai-mcu", "U1"), w.u1, "high", w.u1[1]),
    claim(box("ai-reg", "Y1"), w.reg, "low", w.reg[1]),
    claim(box("ai-usb", "J1"), w.usb, "medium", w.usb[1]),
  ];
}

// The part a mark is about: the one holding its centre (an arrow: its head).
export function partAt(mark) {
  const points = Array.isArray(mark.points) && mark.points.length ? mark.points : null;
  let x = mark.x, y = mark.y;
  if (mark.type === "arrow") { x = mark.x2; y = mark.y2; }
  else if (points) { x = points.reduce((s, p) => s + p.x, 0) / points.length; y = points.reduce((s, p) => s + p.y, 0) / points.length; }
  else if (mark.x2 !== undefined) { x = (mark.x + mark.x2) / 2; y = (mark.y + mark.y2) / 2; }
  const px = x * WIDTH, py = y * HEIGHT, pad = 14;
  return Object.keys(PARTS).find((k) => { const [a, b, c, d] = PARTS[k].rect; return px >= a - pad && px <= c + pad && py >= b - pad && py <= d + pad; }) ?? null;
}

// What the visitor did since the last answer -> what to say, and marks to add.
export function answer({ locale, edits, reviews, fresh, marks }) {
  const w = words(locale), lang = locale === "zh-TW" ? "zh" : "en", says = [], add = [];
  const byId = new Map(marks.map((m) => [m.id, m]));
  const movedIds = new Set(edits.filter((e) => e.kind === "move-mark" && e.author === "assistant").map((e) => e.id));
  for (const id of movedIds) {
    const mark = byId.get(id), part = mark && partAt(mark);
    if (!mark) continue;
    if (id === "ai-reg" && part === "U2") says.push(w.fixed);
    else if (part) says.push(w.moved(PARTS[part][lang]));
    else says.push(w.nothing);
  }
  for (const e of edits) if (e.kind === "remove-mark") says.push(w.removed(e.label ?? e.id));
  for (const { id, review } of reviews) {
    const label = byId.get(id)?.label ?? id;
    if (review === "confirmed") says.push(w.confirmed(label));
    if (review === "rejected") says.push(w.rejected(label));
  }
  const named = new Set();
  let empty = false;
  for (const mark of fresh) {
    const part = partAt(mark);
    if (!part) { empty = true; continue; }
    if (named.has(part)) continue;
    named.add(part);
    says.push(w.pointed(PARTS[part][lang]));
    add.push({ ...box("ai-reply-" + part, part), author: "assistant", color: "green", grounding: "model-estimate", label: part, note: w.found, confidence: "high" });
  }
  if (empty && !named.size) says.push(w.nothing);
  const reg = byId.get("ai-reg");
  if (says.length && reg && partAt(reg) === "Y1") says.push(w.still);
  return { text: says.join(" ") || w.idle, add };
}
