// Info cards as pixels, for the preview and export of a canvas that holds nothing else (the widget lists cards beside the canvas).
const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
// Control characters are not allowed in XML.
const clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\uFFFE\uFFFF]+/g, " ");
// Width in em: CJK and full-width glyphs are square, the rest are about half.
const em = (ch) => (ch.codePointAt(0) >= 0x2e80 ? 1 : 0.58);
function wrap(text, max) {
  const lines = [];
  let line = "", used = 0;
  for (const ch of clean(text)) {
    if (used + em(ch) > max && line) { lines.push(line); line = ""; used = 0; }
    line += ch; used += em(ch);
  }
  lines.push(line);
  return lines;
}
// Lines of every card at font size `size`, and the height they take.
function layout(cards, width, size) {
  const pad = size, gap = size * 0.4, lineH = size * 1.4, inner = width - pad * 4;
  const labelW = Math.min(inner * 0.3, size * 12);
  const boxes = cards.map((card) => {
    const title = wrap(card.title, inner / (size * 1.2));
    const rows = card.rows.map((r) => ({ label: wrap(r.label, (labelW - gap) / size), value: wrap(r.value, (inner - labelW) / size) }));
    const height = pad * 2 + title.length * lineH * 1.2 + rows.reduce((h, r) => h + Math.max(r.label.length, r.value.length) * lineH + gap, 0);
    return { title, rows, height };
  });
  return { boxes, pad, gap, lineH, labelW, total: boxes.reduce((h, b) => h + b.height + pad, pad) };
}
// SVG in canvas pixels, or "" unless every object is an info card.
export function cardsOnlySvg(objects, W, H) {
  if (!objects.length || objects.some((r) => r.object.type !== "info-card")) return "";
  const cards = objects.map((r) => r.object.props).filter((p) => p.shown !== false);
  if (!cards.length) return "";
  let size = Math.max(10, Math.min(W, 1600) / 70), plan = layout(cards, W, size);
  // Smaller type until everything fits the canvas.
  while (plan.total > H && size > 6) { size *= 0.92; plan = layout(cards, W, size); }
  const { boxes, pad, gap, lineH, labelW } = plan;
  const text = (x, y, s, fill, fontSize = size, weight = "") => `<text x="${x}" y="${y}" font-family="system-ui, -apple-system, Segoe UI, Arial, sans-serif" font-size="${fontSize}" fill="${fill}"${weight}>${xml(s)}</text>`;
  let top = pad, out = "";
  for (const box of boxes) {
    out += `<rect x="${pad}" y="${top}" width="${W - pad * 2}" height="${box.height}" rx="${size / 2}" fill="#FFFFFF" stroke="#C9CED6" stroke-width="${size / 12}"/>`;
    let y = top + pad + size;
    for (const line of box.title) { out += text(pad * 2, y, line, "#17212A", size * 1.2, ' font-weight="700"'); y += lineH * 1.2; }
    for (const row of box.rows) {
      row.label.forEach((line, i) => { out += text(pad * 2, y + i * lineH, line, "#5B6673"); });
      row.value.forEach((line, i) => { out += text(pad * 2 + labelW, y + i * lineH, line, "#17212A"); });
      y += Math.max(row.label.length, row.value.length) * lineH + gap;
    }
    top += box.height + pad;
  }
  return out;
}
