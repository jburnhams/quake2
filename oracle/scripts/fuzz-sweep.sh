#!/usr/bin/env bash
# Run many fuzz seeds in parallel and group every difference found.
#   oracle/scripts/fuzz-sweep.sh [first-seed] [cases-per-worker] [workers] [ticks]
# e.g. oracle/scripts/fuzz-sweep.sh 14000 6 3 2000   -> 18 cases (seeds 14000-14017), 3 processes.
# Env: FUZZ_RAND_ONLY=1, FUZZ_DEMO=1 pass through. Each worker needs ~4 GB of heap at 2000 ticks;
# the default is 3 workers for a 16 GB machine. Output: oracle/build/sweep/<first-seed>/report.md
set -euo pipefail
cd "$(dirname "$0")/../.."
SEED=${1:-14000}; PER=${2:-6}; WORKERS=${3:-3}; TICKS=${4:-2000}
OUT=oracle/build/sweep/$SEED
rm -rf "$OUT"; mkdir -p "$OUT"
export NODE_OPTIONS=${NODE_OPTIONS:---max-old-space-size=5000}
pids=()
for ((w = 0; w < WORKERS; w++)); do
  FUZZ_CASES=$PER FUZZ_SEED=$((SEED + w * PER)) FUZZ_TICKS=$TICKS FUZZ_SHRINK=0 FUZZ_OUT="$OUT/w$w" \
    npx vitest run -c oracle/vitest.config.ts oracle/tests/fuzz.oracle.test.ts -t fresh >"$OUT/w$w.log" 2>&1 &
  pids+=($!)
done
failed=0
for p in "${pids[@]}"; do wait "$p" || { echo "worker $p failed (see $OUT/w*.log)" >&2; failed=1; }; done
node oracle/scripts/fuzz-sweep-report.mjs "$OUT" | tee "$OUT/report.md"
exit $failed
