# Pavane circuit engine (`org.estampes.pavane`)

An optional built-in module that simulates analog circuits, checks them against
a specification and searches component sizes. The engine is the Pavane SDK with
ngspice, run by [pavane-service](../pavane-service/README.md) in a container with
no network. Estampes works unchanged without it.

## Turning it on

1. Start the sidecar: `PAVANE_SDK_DIR=/path/to/sdk docker compose -f compose.yaml -f compose.pavane.yaml up -d --build`. The override sets `ESTAMPES_PAVANE_SOCKET` for Estampes.
2. Approve the module in the Store. It asks for `pavane.compute`, `module.storage.write`, `canvas.write` and `workspace.write`.

When `ESTAMPES_PAVANE_SOCKET` is set, `/healthz` shows `pavane` with the SDK and ngspice versions, or why it is unavailable (also while the module is disabled).

## Capabilities

| capability | runs | what it does |
| --- | --- | --- |
| `simulate_netlist` | at once | measures a circuit; judges and stores nothing |
| `save_design` | background job | stores a circuit, criteria and conditions; the job's `models` names a new design |
| `check_design` | background job | hard circuit rules, then every condition, then each criterion |
| `size_search` | background job | searches parameter values within your bounds, same topology |
| `delete_design` | at once | deletes a design with its check and search results, in two steps |
| `show_result` | at once | information card for a design: last check, last search, out of date or not |

A circuit is SPICE netlist text (the SDK's allow-list parser) or `circuit-ir/1` JSON.

## What a result means

- `PASS` means the simulated readings met the criteria under the listed conditions and models. It is **not** a design verification, and `independently_verified` is always `false`.
- Missing evidence is never `PASS`.
- What you do not name, the engine chooses: conditions and the slew-rate bench (`v3` with the pinned SDK). Replies and stored checks and searches say what was used (`effective_analysis`), and a saved design keeps the bench it was saved with. A design saved while `v1` was the default keeps `v1`, under which a fast circuit is reported as not converged and the slew rate is not judged; save it again to change it.
- The worst reading of each criterion, and the condition it came from, are the engine's (`worst_value`, `worst_condition`). A criterion with a missing reading has no worst value.
- When the engine reports a condition as not converged, the replies and result cards say so next to the verdict, naming the stage (AC or transient). Evidence keeps `ac_converged`, `tran_converged`, `ac_failure` and `tran_failure`; an Estampes older than this refuses a stored check that has them. The verdict itself stays the engine's.
- A finished search means its budget ran out, not that the specification is met. Its best candidate must be saved and checked.
- Every verdict, worst reading, size limit and hash comes from the engine; Estampes computes none.

## Stored data

Three models, readable by another module only if you approve it (#389): `design` (by name, at most 16), `check` and `search` (one per design, updated in place). A result is out of date when the hashes it was made for differ from the design's. Saving under an existing name replaces a design.

`delete_design` first only reports what would be deleted and returns a `confirm` code; the assistant asks you, then calls it again with that code. This is a step for the assistant, not a button, so the server cannot prove you answered. Deleting frees the design's place among the 16 and cannot be undone. The server keeps an empty marker in place of each deleted record; earlier values remain in the storage engine's history until it compacts it.

A cancelled or timed-out search keeps what the engine had reported, marked `partial`. A refused search stores nothing: the job fails with the engine's reasons. An earlier best candidate is never replaced by a result without one.

## Explorer (`org.estampes.pavane-explorer`)

A second, read-only module over the three stored models. It asks for `module.models.read` and the Store lists each model for you to approve. `list_designs` gives each design's verdict, search state and whether they are out of date; `show_design` puts the criteria and the reading of every condition on a card; `show_history` plots the best score so far of the last search on axes of its own; on a canvas that already has a plot it asks for a new one. It runs no engine and writes nothing, so it works with the sidecar stopped.

## Limits

The image has two sets of MOS models. `NMOS_OTA` / `PMOS_OTA` netlist lines use the built-in Level-1 card. `X` lines naming `sky130_fd_pr__nfet_01v8` / `sky130_fd_pr__pfet_01v8` (w and l in µm) use SkyWater SKY130, with a `process_corner` of `tt`, `ss`, `ff`, `sf` or `fs` per condition. A circuit uses one set, not both. No other SKY130 device is included.

SKY130 has models for W from 0.36 µm (nfet) or 0.42 µm (pfet) and L from 0.15 µm, both up to 100 µm. The engine enforces this: `simulate_netlist` refuses a size outside it and says which (`MODEL_GEOMETRY`); `check_design` fails it on the `device_geometry` rule. A size search keeps its `min`/`max` inside the range (also for matched ratios), reports the narrowed bounds in `model_limits`, and says so when the best candidate sits on one. Result cards name the models (Level-1 or SKY130) each result came from.

SKY130 is slower: in a two-CPU container, a 5T OTA search of 20 evaluations over 3 conditions took about 90 s. A long search can reach the engine's 10-minute limit and then returns a partial result.

There are no waveform plots: the engine returns scalar readings.

## Tests

`node --test tests/pavane-module.test.js`. Two tests use the real engine when `PAVANE_SDK_SRC` names the SDK's `sdk/src` and ngspice is installed, and the SKY130 one also needs `PAVANE_SKY130_LIB` to name the entry file beside its model files; otherwise they are skipped, as in CI.

## Matched components

A search variable may name further components in `match`; all of them take the
same value at every step:

```json
{"component": "mu1_ml", "match": ["mu1_mr"], "param": "w", "min": 2e-5, "max": 3.2e-4}
```

Use one variable per pair and per parameter (input pair, current mirror). Members
must have the same type and start value, and may not appear in another variable
for that parameter. For a ratioed mirror, write a member as
`{"component": "mu_out", "ratio": 2}`: it stays at twice the value of
`component`, and must already start there. `min` and `max` bound `component`
only. Without
`match` the search changes each component on its own. A pavane service built
with an SDK that has no matching is refused rather than ignoring `match`.

## How a size search moves

By default the engine moves all variables together (`joint`). `strategy:
"coordinate"` changes one at a time, as searches did before: with the same seed
it gives the same candidates as the previous SDK. The same seed therefore gives
a different result than before unless you ask for `coordinate`. The result card
warns when the best candidate's readings did not converge.

## A best candidate on a search limit

When the engine reports that the best candidate sits on a variable's limit,
`size_search` says so (`at_bounds`, `advice`) and the result card shows it: the
search could not look past that limit, so widen the range and search again, or,
for a device model's limit, change something else. Searches stored before the
engine reported this are still read by comparing the best values with the ranges.

## Upgrading

Rebuild the pavane service together with Estampes. A service built from an older
SDK is refused with that instruction. Stored designs, checks and searches stay
as they are and are not marked out of date by the upgrade. Going back to an older
Estampes, it refuses stored checks and searches that carry the new fields.

## Gate area limit

A design may bound `gate_area_um2`, the sum of W×L over its MOS devices, like
any other criterion: `{"metric": "gate_area_um2", "max": 200}`. It is worked out
from the sizes, not simulated, and is gate area only, not layout area. Without
it a search can keep widening devices while gain and bandwidth improve. The
score is the smallest margin over all criteria, so the search balances area
against the other limits; it does not look for the smallest passing area. An
engine older than this reports the criterion as `NA` and the check as
`INCOMPLETE`.
