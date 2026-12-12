#!/usr/bin/env bash
# Runs one k6 experiment in Docker on control-panel.
# Usage: [RUN_LABEL=name] bash run.sh steady|ramp|ramp-hard|failover [VAR=value ...]
# Examples:
#   bash run.sh steady
#   bash run.sh steady RATE=10 DURATION=3m
#   bash run.sh failover LOG_FAILS=1
#   RUN_LABEL=ramp-hard-b bash run.sh ramp-hard    (saves results/ramp-hard-b.*)
set -euo pipefail
cd "$(dirname "$0")"

exp="${1:?usage: bash run.sh steady|ramp|ramp-hard|failover [VAR=value ...]}"
shift || true
[ -f "${exp}.js" ] || { echo "no such experiment: ${exp}"; exit 1; }

label="${RUN_LABEL:-$exp}"
mkdir -p results
envs=(-e "TARGET=${TARGET:-http://localhost}")
for kv in "$@"; do envs+=(-e "$kv"); done

docker run --rm --network host \
  --user "$(id -u):$(id -g)" \
  -v "$PWD":/scripts -w /scripts \
  "${envs[@]}" \
  grafana/k6:0.55.0 run \
  --summary-export="results/${label}.json" \
  "${exp}.js" 2>&1 | tee "results/${label}.log"
