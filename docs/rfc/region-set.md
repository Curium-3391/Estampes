# RegionSet: editable regions of an image (#116)

Status: **proposed**. No code yet. It fixes the direction agreed for #116 (a record of its own, not ordinary marks) and lists what must be true before it ships.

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

- Outlines are the editable geometry. A mask, when present, is an immutable content-addressed asset; editing a region does not rewrite it, and the region records that its outline no longer matches.
- Region ids are never reused. A merge or split creates new ids that name their parents.
- Coordinates are always relative to the source image. Geometry found in a processed view is mapped back through the view's stored transform, with the view's id and recipe hash recorded.
- Measurements are not stored. They are computed from the outline and a `calibrate_scale` scale, so real units appear only when a scale exists.
- Engine output is `unverified`. Only a person can confirm.

Limits (to be set from measurement in A2): regions per set, points per outline, bytes per record, mask pixels.

## Operations

`create` (from `detect_features` `regions`, or by hand), `get` (paged, with a summary), `update` (outline, class), `merge`, `split`, `delete`, `confirm` / `reject`, `undo`. Every write names the expected revision and is refused when it has moved on. Existing `detect_features` behaviour does not change; saving a set is opt-in.

## Downgrade and portability: must be proven, not assumed

Builds before this one do not know the `regionset` kind. A2 must run the previous build against storage written by the new one, on the same pattern as [axes placement](axes-placement.md), and show that:

1. every canvas and workspace still opens and can be edited;
2. the previous build leaves region set records untouched, through restarts and compaction;
3. upgrading again shows the sets unchanged.

If any of these fails, A2 stops and the maintainer decides. A canvas must never gain a property that an older build validates strictly: such an object is dropped and lost.

A set also has to survive: restart, workspace copy (an independent set, `derivedFrom` recorded), and `.estampes` export/import. A bundle carrying sets needs an additive entry that older importers either ignore or refuse with a clear message; which of the two happens today has to be checked in A2.

## Steps

1. **A2a** record, schema validation, create/get, restart, downgrade test.
2. **A2b** edit operations, revision conflicts, undo.
3. **A2c** drawing on the canvas and editing in the widget.
4. **A2d** workspace copy and bundle round trip.
5. **A3** `detect_features` can save its regions as a set.

## Open questions

- Whether a person can edit a set in the widget in the first release (A2c), or only through the assistant. Proposed: show in A2c, edit by dragging outline points later.
- Whether masks are needed before a heavy segmentation worker (#119) exists. Proposed: not before; A2 stores outlines only and reserves the field.
