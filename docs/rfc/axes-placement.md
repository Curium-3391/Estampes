# Tilted Graph axes: where `quad` is stored

Status: proposed with the change that adds `quad` (#78, #79).

## Decision

An `axes-2d` object may be laid on a tilted picture by giving `quad`: the four canvas points (0..1) of the plot area, in the data order (xMin,yMax), (xMax,yMax), (xMax,yMin), (xMin,yMin). In memory and in every tool it is `props.quad`. In the stored canvas it is written beside `props`, as `placement: { quad }` on the object. Grid, ticks, plots and frame-space shapes are drawn on the unit square and projected, so they stay editable vector objects. The `estampes.document/1` and `estampes.visual/2` versions do not change.

`quad` is a copy of the calibration, not a reference to it: calibrating again does not move axes already placed.

## Why it is stored outside `props`

Earlier builds validate `props` strictly and drop an object with an unknown prop. With `quad` inside `props`, an older build opening such a canvas lost the axes permanently. Object fields an older build does not know are kept and written back.

## Downgrading

Checked by running the build before this change against storage written by this one, on an image canvas and a `gph:` canvas:

- The canvas, its axes and its plots open. The axes are drawn **upright** in their default rectangle, so they no longer line up with the picture.
- It is **not read-only**. The older build can add plots and change the axes; the placement is kept, and this build draws the axes tilted again.
- Back up the storage directory before downgrading, as for any upgrade.

Not covered: axes deleted here and restored by an older build; `.estampes` bundles and workspace copies taken by an older build were not tried.

## Limits

A rect mark fixed to tilted axes keeps an upright box. Lens and screen curvature are not modelled.
