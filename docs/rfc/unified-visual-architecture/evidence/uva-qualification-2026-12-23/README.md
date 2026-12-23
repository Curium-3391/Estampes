# UVA qualification run, 2026-12-23

Raw output behind "Performance and memory thresholds" in
[UVA store](../../../../UVA-BETA.md). Commit `2e9dcd3`, one run of each case.

Environment: an 8-core Mac with 16 GiB, OrbStack (Docker 29.8.2), containers
limited to 4 CPUs and 6 GiB (the live-server kill: 4 GiB), Node 22.24.0,
`linux-process-crash-test` profile, stores on named volumes. Another Estampes
deployment was running on the same machine.

To repeat: build the image as `estampes-qualify:test` (`docker build`), run
`npm ci` on the host, copy `run.sh` and `kill-live.mjs` into `qualify-results/`
at the repository root and start `qualify-results/run.sh`.

After review, both scripts were changed: `run.sh` now exits non-zero when any
case fails, and a passing run removes its test container and volumes. The logs
here are from the versions before that change. The scripts do not compare the
results with the thresholds; do that by reading the reports.

| Files | Case |
| --- | --- |
| `document-*.log` | One document of that many MiB: commit, cold opens, full verify |
| `history-*.json`, `history-*.log` | 200 and 1000 commits (`day100`: one simulated day per 100 commits; `day0`: real clock), then `usage`, `verify`, `checkpoint` |
| `crash-sigkill.log` | 10 trials of 10 `SIGKILL`s of a bare store process |
| `kill-live.json`, `kill-live.log` | 30 `SIGKILL`s of a test server container during saves (`ESTAMPES_UVA_MIRROR_IDLE_SEC=0`) |
| `export-roundtrip.log`, `many-documents.log` | Export and recovery; 40 documents |
