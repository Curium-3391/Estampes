# Pavane sidecar

The circuit engine of the `org.estampes.pavane` module
([docs/PAVANE.md](../docs/PAVANE.md), #386): the
Pavane SDK and ngspice behind a Unix socket, built like the calculator
(`cas-service/`). It is optional: without it Estampes works unchanged and only
that module says it cannot run.

## Build and run

The SDK (`pavane-sdk`, MPL-2.0) is not published to a package index and is not
copied into this repository, so you need a checkout of its `sdk/` folder at the
commit named in `sdk.pin`:

```sh
PAVANE_SDK_DIR=/path/to/sdk docker compose -f compose.yaml -f compose.pavane.yaml up -d --build
```

The image builds a wheel from that folder and **fails unless the version, the
hash of the installed sources and the hash of the wheel equal `sdk.pin`**. The
wheel stays in the image (`/opt/wheel`), and `hello` reports the version, the
source hash (`sdkHash`) and the ngspice version.

To move to another SDK: change `version`, `pavaneCommit` and the two hashes in
`sdk.pin`. A failing build prints the values it found; check that the checkout
is the commit you meant before copying them.

The container has no network, a read-only root, uid 1000, no capabilities and
process, memory and CPU limits.

## Protocol `pavane-rpc/1`

4-byte big-endian length + UTF-8 JSON, the calculator's envelope.

| method | params | result |
| --- | --- | --- |
| `hello` | | protocol, versions, registered models and their hashes, limits |
| `health` | | versions; an error if the engine or ngspice is missing |
| `simulate` | `ir` or `netlist`, `analysis?`, `timeoutMs?` | measurements and evidence |
| `check` | `ir` or `netlist`, `spec`, `analysis?`, `timeoutMs?` | `PASS` / `FAIL` / `INCOMPLETE` / `SIM_ERROR` / `INVALID_INPUT` |
| `search` | `ir` or `netlist`, `spec`, `variables`, `analysis?`, `seed?`, `maxEvals?`, `step?`, `strategy?`, `timeoutMs?` | best candidate and history (rows without the SDK's per-evaluation `stages` and `moves`, which would not fit a reply); sends `{v, id, progress}` frames first |
| `cancel` | `target` (a request id) | `{cancelled}` |

Error codes: `bad_request`, `unsupported`, `timeout`, `cancelled`,
`resource_limit`, `engine_unavailable`, `internal`.

A circuit that is refused by the SDK is a normal result with verdict or status
`INVALID_INPUT`, not a protocol error. A cancelled `search` answers with what it
has (`partial: true`); it only fails with `cancelled` if it cannot stop within
the grace period. Closing the connection kills its requests.

A `PASS` means the simulated readings met the listed limits under the listed
conditions and models. It is not a verification of the design.

## What a request may contain

A circuit comes as `ir` (`circuit-ir/1`: structured components, nets and
parameters) or as `netlist` (text, with optional `subckt`, `portMap` and
`supplies`), never as a path. Netlist text goes through the SDK's allow-list
parser, so `.include`, `.lib`, `.control`, voltage sources and anything else it
does not know are refused with line numbers (MOS lines must name a model on the
parser's list, such as `NMOS_OTA` / `PMOS_OTA`); the answer then carries the `ir`
that was actually simulated. A component names a model by id; the deployer
registers the files:

| variable | meaning |
| --- | --- |
| `PAVANE_SKY130_LIB` | path (in the container) of `sky130.lib.spice`, mounted read-only |
| `PAVANE_SKY130_SHA256` | expected hash; the model is refused if it differs |

The image sets `PAVANE_SKY130_LIB` to its own copy: the 1.8 V nfet and pfet of
[skywater-pdk-libs-sky130_fd_pr](https://github.com/google/skywater-pdk-libs-sky130_fd_pr)
(Apache-2.0, `LICENSE` beside them in `/opt/pavane/sky130`). The build downloads
each file from one commit and checks its hash, so it needs to reach
raw.githubusercontent.com. `sky130/sky130.lib.spice` is our own entry file; the
upstream one loads every device and takes seconds per simulation. To use another
library, mount it and override the variable; set it empty to offer `level1`
only. Only the entry file is hashed, not the files it includes.

## Limits

`ESTAMPES_PAVANE_WORKERS` (2), `_QUEUE` (8), `_CHECK_TIMEOUT_MS` (120000),
`_SEARCH_TIMEOUT_MS` (600000), `_CANCEL_GRACE_MS` (30000), `_MEMORY_MB` (1024),
`_MAX_FILE_MB` (32), `_MAX_REQUEST_BYTES` (256 KiB), `_MAX_REPLY_BYTES` (1 MiB).
A request's `timeoutMs` can lower the ceiling, never raise it.

## Tests

```sh
python3 -m unittest discover -s pavane-service/tests -v
```

`test_server.py` uses a stub engine and runs anywhere on Linux (also through
`npm test`). `test_real_sdk.py` runs when `pavane_sdk` is importable and
ngspice is installed; public CI has neither, so there it is skipped.
