# RegionSet: editable regions of an image (#116)

Status: **A2a, A2b and A3 implemented** (`create_region_set`, `get_region_set`, `edit_region_set`), with `confirm` / `reject` in the widget (A2c); the rest is proposed. It fixes the direction agreed for #116 (a record of its own, not ordinary marks) and lists what must be true before it ships.

## Why not marks

A grain or cell map easily holds hundreds or thousands of regions. A document allows 5000 annotations and 128 points per stroke, every mark is part of every canvas commit and of what the model reads back, and a mask cannot be a mark. Regions need their own identity, edit history and size limits.

## The record

One record per region set, kept like the other records (`src/uva/record-store.js`) under a new kind, `regionset`, id `rs:<16 hex>`.

```text
schema      "estampes.regionset/1"
id, revision
source      { imageId, sourceAssetSha256, derivedViewId?, recipeHash? }
frame       "source-normalized"      // 0..1 of the oriented source, the space marks use
provenance  { engine, engineVersion, params, createdAt }
mask?       { assetSha256, width, height, encoding: "label-png16" }
regions[]   { id: "r<n>", outline: [[x,y], ...], holes?: [...],
              class?, confidence?, verification: "unverified" | "confirmed" | "rejected",
              origin: "engine" | "user" | "assistant", editedByUser? }
rejected[]  outlines a person rejected, so a rerun does not bring them back
```

- Outlines do not cross or touch themselves and do not repeat a point; holes lie strictly inside their outline and apart from each other. Regions may overlap, so the summary's `summedAreaFraction` counts a shared part once per region.
- Outlines are the editable geometry. A mask, when present, is an immutable content-addressed asset; editing a region does not rewrite it, and the region records that its outline no longer matches.
- Region ids are never reused. A merge or split creates new ids that name their parents.
- Coordinates are always relative to the source image. Geometry found in a processed view is mapped back through the view's stored transform, with the view's id and recipe hash recorded.
- Measurements are not stored. They are computed from the outline and a `calibrate_scale` scale, so real units appear only when a scale exists.
- Engine output is `unverified`. Only a person can confirm.

Limits as of A2a (`REGION_LIMITS` in `src/regions/store.js`): 128 sets per server (each takes one of the store's 512 documents), 1000 regions per set, 3 to 128 points per outline, 8 holes per region, 20000 points and 768 KiB per record (the store allows 1 MiB per document). A set of 1000 regions with 16 points each is about 390 KB. Mask limits are set when masks exist.

## Operations

`create` (from `detect_features` `regions`, or by hand), `get` (paged, with a summary), `update` (outline, class), `merge`, `split`, `delete`, `confirm` / `reject`, `undo`. Every write names the expected revision and is refused when it has moved on. Existing `detect_features` behaviour does not change; saving a set is opt-in.

## What the previous build does with sets (measured in A2a)

The build before A2a was run against storage holding one committed set and one set still in `uva-pending/records` after a `SIGKILL`: the canvas and workspace opened and were edited, twice with restarts; the pending file was byte-identical afterwards; a history compaction with that build's own persistence code, a month ahead on a test clock, left the region set document unchanged and `verify` passed; the new build then returned both sets unchanged. The old build has no region tools and cannot read a set. A set is always written on its own, never in a multi-record intent with another kind, because an older build cannot apply such an intent. `scripts/uva-to-legacy.mjs` of the older build leaves region sets in the UVA store; the newer one writes them to `regionsets/`.

As of A2b: `edit_region_set` applies `add`, `update`, `merge`, `split` and `delete` together or not at all. Merged outlines and split parts are given by the caller. Any change to a region makes it `unverified` again. Undo takes back one edit at a time, newest first, as a new revision; there is no redo. The record keeps up to 20 changes beside the regions, fewer when they would not fit its size limit, and a change too large to be kept is refused. `confirm` and `reject` (with `rejected[]`) are a person's acts and come with the widget in A2c.

## Downgrade and portability: must be proven, not assumed

Builds before this one do not know the `regionset` kind. A2 must run the previous build against storage written by the new one, on the same pattern as [axes placement](axes-placement.md), and show that:

1. every canvas and workspace still opens and can be edited;
2. the previous build leaves region set records untouched, through restarts and compaction;
3. upgrading again shows the sets unchanged.

If any of these fails, A2 stops and the maintainer decides. A canvas must never gain a property that an older build validates strictly: such an object is dropped and lost.

A set also has to survive restart and `.estampes` export/import. A set belongs to an image, not to one canvas of it, so a workspace copy shows the same sets and makes no second set (this replaces the earlier idea of an independent set per copy). A bundle carries the sets of its images as `regionsets/<n>.json`, without their change history; region ids and verdicts are kept, every region is checked again on import, and a set already there with the same regions is not made twice. Importers from before A2d check those files' hashes and otherwise ignore them: the sets do not arrive there, and nothing says so.

## Steps

1. **A2a** record, schema validation, create/get, restart, downgrade test. Done.
2. **A2b** edit operations, revision conflicts, undo. Done, except confirm / reject (moved to A2c).
3. **A2c** drawing on the canvas and editing in the widget. First part done: `get_region_set` with `picture: true` returns the image with the set outlined and numbered. Done next: confirm / reject in the widget's "Region sets" section (app-only tools `get_region_view`, `review_region_set`, so it rests on the host keeping them from the model). Done next: `create_region_set` with `detect` leaves out detections that overlap (IoU 0.8 or more) a region a person rejected on that image, unless one of the same shape is confirmed; `rejected[]` keeps the outline when a rejected region is later edited away, and travels in bundles. `detect.keepRejected` saves them anyway. Done next: a person drags the selected region's outline in the widget (app-only `reshape_region`; a small dot mid-edge adds a vertex) and the region becomes unverified. Removing single vertices, holes, and sets on paired views and workspaces are still open.
4. **A2d** bundle round trip. Done.
5. **A3** detected regions can be saved as a set. Done as `create_region_set` with `detect`, which runs the `regions` engine itself, so `detect_features` stays read-only and outlines need not pass through the conversation. It takes up to 1000 regions. Only outer outlines are traced (no holes). On 12 ground-truthed grain images (400×300) about 1 to 3 % of the traced outlines pinched or doubled back; they are cut to their main loop (under 0.15 % of the area lost), and 0 to 2 per image whose edges cross are left out and counted in the result.

## Open questions

- Whether a person can edit a set in the widget in the first release (A2c), or only through the assistant. Proposed: show in A2c, edit by dragging outline points later.
- Whether masks are needed before a heavy segmentation worker (#119) exists. Proposed: not before; A2 stores outlines only and reserves the field.
