// Plain drawing (present_visual `shapes`): the assistant draws figures that
// are not claims about the picture, so they have no label, note or review.
// Each becomes an ordinary scene `shape` object. Ellipses, arcs and Bézier
// paths are flattened to points here, so the stored format stays as it was.
import { z } from "zod";
import { GroupSchema } from "./objects.js";

export const MAX_SHAPES_PER_CALL = 60;
export const DRAW_KINDS = Object.freeze(["line", "polyline", "polygon", "rect", "circle", "ellipse", "arc", "arrow", "path", "point", "dots", "text"]);
const MAX_PATH_POINTS = 2000, CURVE_STEPS = 16, ROUND_STEPS = 64;

const N = z.number().finite().min(-1e6).max(1e6);
const Radius = z.number().positive().max(1e6);
const Point = z.array(N).length(2);
export const ShapeInputSchema = z.object({
  id: z.string().regex(/^o\d{1,6}$/).optional().describe("Edit this shape you drew; omit to draw a new one"),
  kind: z.enum(DRAW_KINDS).optional().describe("Required unless only restyling an id"),
  points: z.array(Point).max(MAX_PATH_POINTS).optional().describe("[[x,y],...]: polyline, polygon, dots; path = cubic Béziers [start, control, control, end, control, control, end, ...]"),
  x: N.optional(), y: N.optional(), x2: N.optional(), y2: N.optional(),
  r: Radius.optional().describe("circle, arc: radius in x units"),
  rx: Radius.optional(), ry: Radius.optional(),
  start: z.number().finite().min(-360).max(360).optional().describe("arc: degrees, counter-clockwise from the right"),
  end: z.number().finite().min(-360).max(720).optional(),
  closed: z.boolean().optional().describe("path: join and allow a fill"),
  smooth: z.boolean().optional().describe("polyline, polygon: curve through the points"),
  text: z.string().max(80).optional(), size: z.number().min(6).max(64).optional(),
  frame: z.string().min(1).max(64).optional().describe("id of an axes-2d object: coordinates are then axis units, y up"),
  color: z.string().max(16).optional().describe("gold (default), blue, red, green, yellow, magenta, cyan, white, black, gray, ink or #rrggbb"),
  fill: z.string().max(16).optional().describe("same colours; drawn translucent (opaque for point, dots, text and a canvas circle)"),
  fillOpacity: z.number().min(0).max(1).optional().describe("opacity of the fill: 1 is solid"),
  bold: z.boolean().optional().describe("text"), align: z.enum(["start", "middle", "end"]).optional().describe("text: x is its left, middle or right"),
  group: GroupSchema.optional().describe("shapes with the same name are selected, moved and deleted together; \"\" leaves the group"),
  order: z.enum(["front", "back"]).optional().describe("draw over or under the other shapes of its layer; a new shape is on top"),
  width: z.number().min(0.2).max(12).optional().describe("line width, canvas 1000 wide (default 2.5)"),
  dash: z.enum(["solid", "dashed", "dotted"]).optional(), opacity: z.number().min(0.1).max(1).optional(),
}).strict();

const need = (shape, ...keys) => {
  const missing = keys.filter((k) => shape[k] === undefined);
  if (missing.length) throw new Error(shape.kind + " needs " + missing.join(", "));
};

function bezier(points, closed) {
  if (points.length < 4 || (points.length - 1) % 3) throw new Error("path needs 4, 7, 10, ... points (start, then control, control, end for each curve)");
  const curves = (points.length - 1) / 3;
  const steps = Math.min(CURVE_STEPS, Math.floor((MAX_PATH_POINTS - 1) / curves));
  const out = [points[0]];
  for (let c = 0; c < curves; c++) {
    const [a, b, d, e] = points.slice(c * 3, c * 3 + 4);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      out.push([0, 1].map((k) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * d[k] + t * t * t * e[k]));
    }
  }
  // A closed path that already ends where it began needs no repeated point.
  if (closed && out.length > 3 && out.at(-1)[0] === out[0][0] && out.at(-1)[1] === out[0][1]) out.pop();
  return out;
}

// The geometry of one input as shape props. `aspect` is canvas height / width:
// canvas x and y are fractions of different lengths, while axis units are not.
function geometry(shape, aspect) {
  const space = shape.frame ? { space: "frame", frame: shape.frame } : { space: "canvas" };
  const stretch = shape.frame ? 1 : 1 / aspect, up = shape.frame ? 1 : -1;
  const round = (cx, cy, rx, ry, from, sweep, steps) => Array.from({ length: steps }, (_, i) => {
    const a = ((from + (sweep * i) / (sweep === 360 ? steps : steps - 1)) * Math.PI) / 180;
    return [cx + rx * Math.cos(a), cy + up * ry * Math.sin(a)];
  });
  const pick = (kind, ...keys) => ({ kind, ...space, ...Object.fromEntries(keys.filter((k) => shape[k] !== undefined).map((k) => [k, shape[k]])) });
  switch (shape.kind) {
    case "line":
      need(shape, "x", "y", "x2", "y2");
      return { kind: "polyline", ...space, points: [[shape.x, shape.y], [shape.x2, shape.y2]], smooth: false };
    case "polyline": case "polygon": return { ...pick(shape.kind, "points"), smooth: shape.smooth === true };
    case "dots": return pick("dots", "points");
    case "rect": case "arrow": return pick(shape.kind, "x", "y", "x2", "y2");
    case "point": return pick("point", "x", "y");
    case "text": return pick("text", "x", "y", "text", "size");
    case "circle":
      // On axes a circle is a circle in the data, whatever the axes' scales.
      if (!shape.frame) return pick("circle", "x", "y", "r");
      need(shape, "x", "y", "r");
      return { kind: "polygon", ...space, points: round(shape.x, shape.y, shape.r, shape.r, 0, 360, ROUND_STEPS), smooth: false };
    case "ellipse":
      need(shape, "x", "y", "rx", "ry");
      return { kind: "polygon", ...space, points: round(shape.x, shape.y, shape.rx, shape.ry, 0, 360, ROUND_STEPS), smooth: false };
    case "arc": {
      need(shape, "x", "y", "start", "end");
      const rx = shape.rx ?? shape.r, ry = shape.ry ?? (shape.r === undefined ? undefined : shape.r * stretch);
      if (rx === undefined || ry === undefined) throw new Error("arc needs r, or rx and ry");
      const sweep = ((shape.end - shape.start) % 360 + 360) % 360 || 360;
      return { kind: "polyline", ...space, points: round(shape.x, shape.y, rx, ry, shape.start, Math.min(sweep, 359.999), Math.ceil(sweep / 6) + 2), smooth: false };
    }
    case "path":
      need(shape, "points");
      return { kind: shape.closed ? "polygon" : "polyline", ...space, points: bezier(shape.points, shape.closed), smooth: false };
  }
}

// Scene operations for one call's shapes and removals. `existing` looks up an
// object by id, to keep the style an edit does not restate.
export function drawOperations(shapes, removals, { aspect, existing, visibility }) {
  const orders = [];
  const ops = shapes.map((shape, i) => {
    try {
      const { color, width, dash, opacity, fill, id, kind, fillOpacity, bold, align, group, order } = shape;
      const look = Object.fromEntries(Object.entries({ fillOpacity, bold, align }).filter(([, v]) => v !== undefined));
      const extra = { ...(Object.keys(look).length ? { look } : {}), ...(group !== undefined && (group || id) ? { group } : {}) };
      const style = Object.fromEntries(Object.entries({ color, width, dash, opacity }).filter(([, v]) => v !== undefined));
      const hasGeometry = ["points", "x", "y", "x2", "y2", "r", "rx", "ry", "start", "end", "closed", "smooth", "text", "size", "frame"].some((k) => shape[k] !== undefined);
      if (!kind && (!id || hasGeometry)) throw new Error("kind is required to draw or reshape");
      const old = id ? existing(id) : null;
      if (id && !old) throw new Error("no object " + id + " on this canvas");
      if (old && old.type !== "shape") throw new Error(id + " is not a shape (it is " + old.type + ")");
      const props = { ...(kind ? geometry(shape, aspect) : {}), ...(fill !== undefined ? { fill } : {}) };
      if (Object.keys(style).length) props.style = { ...old?.props.style, ...style };
      const ref = order && !id ? "shape" + i : null;
      if (order) orders.push({ op: "object.order", id: id ?? "$" + ref, to: order });
      return id ? { op: "object.update", id, props, ...extra } : { op: "object.create", type: "shape", props, visibility, ...extra, ...(ref ? { ref } : {}) };
    } catch (error) { throw new Error("shapes[" + i + "]: " + error.message); }
  });
  return [...ops, ...orders, ...removals.map((id) => ({ op: "object.delete", id }))];
}

// A move, resize or turn the user made on the canvas, as new shape props.
// `center` is in canvas fractions; dx and dy too. The work is done in width
// units (y * aspect) so that a turn does not skew the figure.
export const TransformSchema = z.object({
  dx: z.number().finite().min(-4).max(4).default(0), dy: z.number().finite().min(-4).max(4).default(0),
  scale: z.number().finite().min(0.02).max(50).default(1), rotate: z.number().finite().min(-360).max(360).default(0),
  scaleX: z.number().finite().min(0.02).max(50).default(1), scaleY: z.number().finite().min(0.02).max(50).default(1),
  center: z.array(N).length(2).optional(),
  vertex: z.object({ i: z.number().int().min(0).max(MAX_PATH_POINTS), to: z.array(N).length(2) }).strict().optional(),
}).strict();

export function transformShape(props, { dx = 0, dy = 0, scale = 1, rotate = 0, scaleX = 1, scaleY = 1, center, vertex }, aspect) {
  if (props.space === "frame") throw new Error("this figure is placed on axes and keeps its data coordinates; it can be deleted, not moved");
  // One corner or end dragged on its own.
  if (vertex) {
    const { i, to } = vertex;
    if (props.points) {
      if (i >= props.points.length) throw new Error("no point " + i + " on this figure");
      return { ...props, points: props.points.map((p, j) => (j === i ? to : p)) };
    }
    if (props.kind !== "arrow" || i > 1) throw new Error("this figure has no points to move");
    return i ? { ...props, x2: to[0], y2: to[1] } : { ...props, x: to[0], y: to[1] };
  }
  if ((scale !== 1 || scaleX !== 1 || scaleY !== 1 || rotate) && !center) throw new Error("center is required to resize or turn");
  // A circle stretched more one way than the other is an ellipse, stored as points.
  if (props.kind === "circle" && Math.abs(scaleX - scaleY) > 1e-9) {
    const { x, y, r, ...rest } = props;
    const points = Array.from({ length: ROUND_STEPS }, (_, i) => [x + r * Math.cos((i * 2 * Math.PI) / ROUND_STEPS), y + (r * Math.sin((i * 2 * Math.PI) / ROUND_STEPS)) / aspect]);
    return transformShape({ ...rest, x: undefined, y: undefined, r: undefined, kind: "polygon", points, smooth: false }, { dx, dy, scale, rotate, scaleX, scaleY, center }, aspect);
  }
  const [cx, cy] = center ?? [0, 0];
  const cos = Math.cos((rotate * Math.PI) / 180), sin = Math.sin((rotate * Math.PI) / 180);
  const map = ([x, y]) => {
    const u = (x - cx) * scale * scaleX, v = (y - cy) * aspect * scale * scaleY;
    return [cx + u * cos - v * sin + dx, cy + (u * sin + v * cos) / aspect + dy];
  };
  const out = { ...props };
  if (props.points) out.points = props.points.map(map);
  else if (props.kind === "rect" && rotate) {
    // A turned box is no longer a rect.
    const { x, y, x2, y2, ...rest } = props;
    return { ...rest, x: undefined, y: undefined, x2: undefined, y2: undefined, kind: "polygon", points: [[x, y], [x2, y], [x2, y2], [x, y2]].map(map), smooth: false };
  } else {
    [out.x, out.y] = map([props.x, props.y]);
    if (props.x2 !== undefined) [out.x2, out.y2] = map([props.x2, props.y2]);
    if (props.r !== undefined) out.r = props.r * scale * scaleX;
    if (props.kind === "text" && scale !== 1) out.size = Math.min(64, Math.max(6, (props.size ?? 15) * scale));
  }
  return out;
}

// Colour, width, dash and fill the user gives shapes already drawn.
export const RestyleSchema = z.object({
  color: z.string().max(16).optional(), width: z.number().min(0.2).max(12).optional(), dash: z.enum(["solid", "dashed", "dotted"]).optional(),
  fill: z.string().max(16).nullable().optional(), fillOpacity: z.number().min(0).max(1).optional(), bold: z.boolean().optional(),
}).strict();

// One change of the user's to several shapes at once, as scene operations.
export function userShapeOperations(entry, ids, { transform, duplicate, restyle, order, group }, aspect) {
  // In drawing order, so that copies and reordered shapes keep theirs.
  const objects = [...(entry.objects?.values() ?? [])].filter((o) => ids.includes(o.id) && o.type === "shape");
  const missing = ids.find((id) => !objects.some((o) => o.id === id));
  if (missing) throw new Error(missing + " is not a shape on this canvas");
  const taken = new Set([...entry.objects.values()].map((o) => o.group));
  const newGroup = () => { let n = 1; while (taken.has("g" + n)) n++; taken.add("g" + n); return "g" + n; };
  if (group !== undefined) {
    const name = group ? newGroup() : "";
    return objects.map((o) => ({ op: "object.update", id: o.id, group: name }));
  }
  if (order) return (order === "back" ? [...objects].reverse() : objects).map((o) => ({ op: "object.order", id: o.id, to: order }));
  if (restyle) return objects.map((o) => {
    const { fill, fillOpacity, bold, ...style } = restyle;
    const props = { ...(Object.keys(style).length ? { style: { ...o.props.style, ...style } } : {}), ...(fill !== undefined ? { fill: fill ?? undefined } : {}) };
    const look = Object.fromEntries(Object.entries({ fillOpacity, bold }).filter(([, v]) => v !== undefined));
    return { op: "object.update", id: o.id, ...(Object.keys(props).length ? { props } : {}), ...(Object.keys(look).length ? { look } : {}) };
  });
  if (duplicate) {
    const copies = new Map();
    for (const o of objects) if (o.group && !copies.has(o.group)) copies.set(o.group, newGroup());
    return objects.map((o) => ({ op: "object.create", type: "shape", props: transformShape(o.props, { dx: 0.02, dy: 0.02 / aspect, ...transform }, aspect),
      ...(o.look ? { look: o.look } : {}), ...(o.group ? { group: copies.get(o.group) } : {}) }));
  }
  if (!transform) throw new Error("nothing to change");
  return objects.map((o) => ({ op: "object.update", id: o.id, props: transformShape(o.props, transform, aspect) }));
}
