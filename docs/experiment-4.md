# Experiment 4: health check tuning and overload protection

## Why

During the `ramp-hard` run (up to 180 requests/s), HAProxy marked each worker DOWN for about 5 seconds with `Layer7 timeout` (check durations of 2.1 to 2.2 s against a 2 s limit). The workers were busy, not dead. Taking a busy worker out of rotation moves its traffic onto the other worker, which can make the overload worse.

## Variants

| Run | Config file | Change |
|---|---|---|
| Baseline | `haproxy.cfg` | check every 2 s, 2 s timeout, 2 failures to go down, 2 successes to come up |
| B | `haproxy-variants/b-tolerant-checks.cfg` | check every 3 s, 5 s timeout, 3 failures to go down, 2 successes to come up |
| C | `haproxy-variants/c-maxconn-queue.cfg` | baseline checks, plus at most 20 concurrent requests per worker. Extra requests queue in HAProxy for up to 3 s, then get a 503. Health checks do not count against the limit. |

## Procedure (on `control-panel`, in `compose/control`)

1. Pick the variant. Edit `.env` and set `HAPROXY_CONFIG=haproxy-variants/b-tolerant-checks.cfg` (or the C file; remove the line for baseline). Apply it:
   ```bash
   docker compose up -d haproxy
   docker compose logs --tail 5 haproxy
   curl -s localhost/
   ```
2. Note the start time: `date -u`.
3. Run the ramp with a label so results are kept apart:
   ```bash
   cd ../../load-tests
   RUN_LABEL=ramp-hard-b bash run.sh ramp-hard
   ```
4. Count health check flaps during the run:
   ```bash
   cd ../compose/control
   docker compose logs --no-log-prefix --timestamps haproxy --since 15m | grep -E "^[^ ]+ Server app/.* is (DOWN|UP)"
   ```
5. For variant C, count the 503s HAProxy returned (run in the Prometheus Graph tab):
   ```
   sum(increase(haproxy_backend_http_responses_total{proxy="app",code="5xx"}[10m]))
   ```
6. For variant B, also repeat the clean-stop failover test to see the cost of slower detection:
   ```bash
   RUN_LABEL=failover-b bash run.sh failover LOG_FAILS=1
   ```
   Stop `lb-lab-app` on `worker-oracle1` about 30 s in, and start it again at about 75 s.
7. Repeat each variant at least twice, since one ramp is noisy.

## Results

| Run | Requests | Failed | p95 | Max | Split (1 / 2) | False DOWN events | 503s from HAProxy |
|---|---|---|---|---|---|---|---|
| Baseline | 26,384 | 303 (1.14%) | 1.67 s | 5.0 s | 13,093 / 12,988 | 2 (about 5 s each) | not measured |
| B, run 1 | | | | | | | |
| B, run 2 | | | | | | | |
| C, run 1 | | | | | | | |
| C, run 2 | | | | | | | |

## Failover cost (clean stop)

Measured locally with near-zero network delay, so real values will be a little higher (add about 0.3 s per check cycle):

| Variant | Time from kill to DOWN | Time from restart to UP |
|---|---|---|
| Baseline | 2.1 to 3.8 s | about 3.5 s |
| B | 6.1 to 7.8 s | about 5.5 s |

Variant B trades about 4 seconds of slower failure detection for fewer false alarms. Measure it on the real setup with step 6 above.

## Notes on variant C

Locally, with a limit of 2 per worker and a 1 s queue, 40 simultaneous 400 ms requests produced 12 successful responses and 28 clean 503s after about 1 second, and both workers stayed healthy throughout. The limit of 20 is a first guess and may need tuning against the real results.
