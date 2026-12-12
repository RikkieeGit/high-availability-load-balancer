#!/usr/bin/env bash
# Runs one k6 experiment in Docker on control-panel.
# Usage: bash run.sh steady|ramp|failover [VAR=value ...]
# Examples:
#   bash run.sh steady
#   bash run.sh steady RATE=10 DURATION=3m
#   bash run.sh failover LOG_FAILS=1
set -euo pipefail
cd "$(dirname "$0")"

exp="${1:?usage: bash run.sh steady|ramp|failover [VAR=value ...]}"
shift || true
[ -f "${exp}.js" ] || { echo "no such experiment: ${exp}"; exit 1; }

mkdir -p results
envs=(-e "TARGET=${TARGET:-http://localhost}")
for kv in "$@"; do envs+=(-e "$kv"); done

docker run --rm --network host \
  --user "$(id -u):$(id -g)" \
  -v "$PWD":/scripts -w /scripts \
  "${envs[@]}" \
  grafana/k6:0.55.0 run \
  --summary-export="results/${exp}.json" \
  "${exp}.js" 2>&1 | tee "results/${exp}.log"
