#!/bin/bash
# All runs use throwaway containers and estq-* volumes; the live deployment is not touched.
cd "$(dirname "$0")/.." || exit 1
R=qualify-results
failed=0
step() { echo "$1 exit $2"; [ "$2" -eq 0 ] || failed=1; }
box() { docker run --rm --cpus 4 --memory 6g -v "$PWD/tests:/app/tests:ro" -v estq-scratch:/uva-beta -v "$PWD/$R:/out" -e TMPDIR=/uva-beta -e PR1D_SCRATCH=/uva-beta estampes-qualify:test "$@"; }
for mb in 1 8 16 32 63.96875; do
  echo "== document $mb MiB $(date)"
  box timeout 900 node scripts/pr1d-investigation/benchmark.mjs document $mb > $R/document-$mb.log 2>&1; step document-$mb $?
done
for spec in "200 100" "1000 100" "1000 0"; do
  set -- $spec; name=history-$1-day$2
  echo "== $name $(date)"
  box sh -c "bad=0; node scripts/uva-qualify.mjs --only history --history $1 --store 1 --edit one --day-every $2 --progress 50 --keep 1 --out /tmp/r.json >/dev/null || bad=1; echo qualify-failed \$bad; cat /tmp/r.json > /tmp/c.json;
    d=\$(node -p \"require('/tmp/c.json').scenarios.history.keptAt\"); node -p \"JSON.stringify(require('/tmp/c.json'))\" > /uva-beta/$name.json;
    for a in usage verify; do echo == \$a; node scripts/uva-maintenance.mjs \$d linux-process-crash-test \$a || bad=1; done; echo == checkpoint; node scripts/uva-maintenance.mjs \$d linux-process-crash-test checkpoint '{\"name\":\"qualify\"}' || bad=1; exit \$bad" > $R/$name.log 2>&1
  step $name $?
  docker run --rm -v estq-scratch:/uva-beta:ro estampes-qualify:test cat /uva-beta/$name.json > $R/$name.json; step $name-report $?
done
echo "== crash, export, many-documents $(date)"
for only in crash-sigkill export-roundtrip many-documents; do box node scripts/uva-qualify.mjs --only $only --store 1 --trials 10 --crashes 10 > $R/$only.log 2>&1; step $only $?; done
echo "== live-server kill $(date)"
node $R/kill-live.mjs 30 > $R/kill-live.log 2>&1; step kill-live $?
[ $failed -eq 0 ] && docker volume rm estq-scratch >/dev/null
echo "== done $(date) failed=$failed"
exit $failed
