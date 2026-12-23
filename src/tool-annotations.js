// MCP tool annotations (readOnlyHint, destructiveHint, idempotentHint, openWorldHint) for every tool.
// One table, one reason per row, so each decision can be reviewed. makeServer() applies it and refuses
// to register a tool that has no row. Every registration also writes the same four values as literals, so
// that directory scanners which read the source see them; tests/tool-annotations.test.js keeps the two
// equal and checks the live tool list.
//
// How each hint is decided (from what the handler does, never to fill a field):
//   readOnly    false when the call changes anything a user or a module relies on: canvas marks, layers,
//               workspaces, notebooks, modules, panel layout, stored images. Derived-view and render caches
//               that the server can rebuild from the image do not count.
//   destructive true when the call can remove or overwrite data that was there before (delete marks, reset,
//               refresh over an object, remove a workspace, uninstall a module). Additive writes are false.
//               Read-only tools are false.
//   idempotent  true when repeating the call with the same arguments leaves the same state and adds nothing
//               (set-by-id, content-addressed, command-id replay, or a stale second call that is refused).
//               False when a repeat adds another record, another workspace, or toggles. Read-only tools: true.
//   openWorld   true when the call can reach outside this server: fetch a URL, or run module code that may use
//               the network with its approved grant. Everything else: false.

const R = (reason) => ({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, reason });
const W = (destructive, idempotent, openWorld, reason) => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: openWorld, reason });

export const TOOL_ANNOTATIONS = {
  // Demo number line
  show_number_line: R("renders a widget, stores nothing"),
  record_number_line_selection: R("validates a number and returns its coordinate"),

  // The shared canvas
  present_visual: W(true, false, true, "saves, edits and removes marks like draw_on_canvas, can start a canvas, and shows it; imageUrl / pairImageUrl fetch a URL"),
  load_visual_pixels: R("reads pixel slices"),
  upload_visual_image: W(false, false, false, "app-only; each slice is appended to an upload buffer and the last one stores the image"),
  load_visual_canvas: R("app-only; re-sends the canvas payload"),
  documents_get_changes: R("app-only; reads revisions"),
  commands_get_status: R("app-only; reads whether a command id was applied"),
  get_visual_state: R("exports the canvas as JSON"),
  load_visual_region: R("app-only; reads a pixel tile"),
  validate_visual_annotations: W(true, true, false, "app-only; saves the user's marks by id, overwriting a mark with the same id; same ids give the same state"),
  review_visual_link: W(false, true, false, "app-only; sets a verdict on one link, repeating sets the same verdict"),
  review_visual_finding: W(false, true, false, "app-only; sets a verdict on one note, repeating sets the same verdict"),
  review_gesture_group: W(false, true, false, "app-only; sets a verdict on a stroke group, repeating sets the same verdict"),
  edit_visual_canvas: W(true, true, false, "app-only; the user's mark and layer edits include delete and reset; a command id makes a retry a no-op"),
  manage_scratch_objects: W(true, false, false, "lists, publishes or discards the model's own scratch objects; discard deletes them, publish changes what the user sees"),
  edit_scene_object: W(true, false, false, "app-only; changes, deletes or restores a scene object; restore and relative edits are not repeatable"),
  edit_canvas_text: W(true, false, false, "app-only; creates, updates, deletes or undoes text; create adds one each time"),
  inspect_visual: R("legacy demo SVG crops"),
  draw_on_canvas: W(true, false, false, "adds, changes or removes marks like present_visual, without opening a card; reset and remove delete marks"),
  present_visual_evidence: R("legacy 3-PNG viewer, renders only"),

  // Images
  load_image: W(false, true, true, "stores a new image (content-addressed id, so the same bytes give the same imageId); imageUrl fetches a URL"),
  add_image_layer: W(false, false, false, "adds new layers on every call"),
  render_canvas: R("renders the canvas without changing it"),
  process_image: R("computes a view; the derived-view record is a rebuildable cache"),
  get_derived_view: R("re-renders a cached view"),
  inspect_image: R("reports metadata"),
  register_images: R("estimates a transform, stores nothing the user relies on"),
  compare_images: R("renders a comparison"),
  assess_image: R("measures sharpness and noise"),
  calibrate_scale: W(true, true, false, "replaces the scale of one measurement space; the same input sets the same scale"),
  measure_image: R("computes a measurement, not a mark"),
  calibrate_frame: W(true, true, false, "replaces the named frame of an image; the same input sets the same frame"),
  map_frame_points: R("converts points, stores nothing"),
  trace_to_data: R("reads a stroke and fits it, stores nothing"),
  create_region_set: W(false, false, false, "stores a new region set unless the same commandId is repeated"),
  get_region_set: R("reads stored region sets"),
  get_region_view: R("app-only; reads region sets and draws one"),
  review_region_set: W(false, true, false, "app-only; records the person's verdict on regions; the same commandId applies once"),
  reshape_region: W(true, true, false, "app-only; replaces one region's outline with the one the person dragged; the same commandId applies once, and edit_region_set can undo it"),
  edit_region_set: W(true, true, false, "changes and deletes regions of a stored set; the same commandId applies once"),
  render_pdf_page: W(false, true, true, "stores the rendered page as an image (content-addressed); pdfUrl fetches a URL"),
  detect_features: R("returns detections"),
  overlay_grid: R("returns a grid picture and cell centres"),

  // Layers
  get_visual_layers: R("reads layers"),
  edit_visual_layers: W(false, false, false, "changes opacity, visibility, order; undo/redo toggle history, so a repeat can differ"),

  // Workspaces
  create_workspace: W(false, false, true, "makes a new workspace each call (idempotencyKey makes a retry safe); URLs are fetched"),
  edit_workspace: W(false, false, true, "add, detach, arrange; remove only detaches (images and marks are kept, undoable); URLs are fetched"),
  merge_workspaces: W(false, false, false, "links or copies images into another workspace; nothing is deleted; commit makes an undo token"),
  split_workspace: W(false, false, false, "puts images in a new workspace; nothing is deleted; commit makes an undo token"),
  undo_workspace_change: W(true, true, false, "reverts a change, may remove a workspace it created (archived); a second call is refused"),
  export_workspace_bundle: W(false, false, false, "builds a bundle; a canvas or pair first becomes a new workspace"),
  import_workspace_bundle: W(false, true, true, "creates a workspace, importing the same bundle returns the same one; bundleUrl fetches a URL"),
  get_workspace_state: R("exports the workspace as JSON"),

  // Modules and the Store
  open_module_store: R("opens the Store view"),
  list_modules: R("lists modules"),
  search_capabilities: R("searches the catalog"),
  get_module_capabilities: R("reads capability schemas"),
  execute_module: W(true, false, true, "runs a module capability that can overwrite or remove its own objects; a module with an approved network grant can reach hosts it allows"),
  compute_module: W(true, false, true, "runs a module capability exactly like execute_module, without opening a card"),
  read_module_data: R("reads a module's stored model instances; shows no card"),
  get_module_job: R("reads a job's status"),
  cancel_module_job: W(false, true, false, "stops a running background job so that its result is not applied; repeating changes nothing"),
  prepare_module_change: W(false, true, false, "records a pending plan and an activity entry for the user to approve; changes no module state, and the same request reuses the plan"),
  get_derived_bindings: R("lists derived objects"),
  update_derived: W(true, false, false, "refresh, overwrite or detach derived objects; an object the person edited is never overwritten without a preview token"),
  get_flow: R("reads flows"),
  edit_flow: W(true, false, true, "creates, edits (nodes can be removed), undoes, runs and archives flows; a run replaces what a step drew and may use the network; commandId makes a retry safe"),
  store_get_catalog: R("app-only; Store catalog"),
  store_get_detail: R("app-only; module details"),
  store_get_plan: W(false, true, false, "app-only; records a pending plan and an activity entry for the user to confirm; the same request reuses the plan"),
  store_commit_plan: W(true, true, false, "app-only; applies a confirmed plan (enable, disable, install, update, remove); a plan applied twice reports repeated"),
  store_get_activity: R("app-only; reads recent activity"),

  // Surface and calculator
  surface_get_state: R("app-only; reads panels and notebooks"),
  surface_apply: W(false, false, false, "app-only; opens, closes and moves panels; open-panel without idempotencyKey can open another instance each time"),
  surface_cas: W(true, false, false, "app-only; adds, redefines or recomputes notebook cells and refreshes linked plots; runs in a separate sandbox without network"),
  surface_cas_cancel: W(false, true, false, "app-only; cancels one job, repeating changes nothing"),
  get_surface_state: R("reads panels and calculator cells"),
  manage_surface_panels: W(false, false, false, "opens or closes a panel and shows it; opening without imageId or workspaceId makes a new blank canvas each time"),
  uva_store: R("read-only view of the store"),
};

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];

export function annotationsFor(name) {
  const row = TOOL_ANNOTATIONS[name];
  if (!row) throw new Error("Tool " + name + " has no row in src/tool-annotations.js: decide its four MCP annotations before registering it");
  return Object.fromEntries(HINTS.map((h) => [h, row[h]]));
}
