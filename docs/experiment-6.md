# Experiment 6: silent failure (hung or unreachable worker)

## Why

The failover tests so far used `docker stop`, which closes the port at once. HAProxy gets "connection refused" and resends the request to the other worker immediately. Real failures are often silent: a worker that hangs, or a network path that stops delivering packets. Then requests stall until a timeout, and failover is much slower.

## Variants

| Run | Config file | Idea |
|---|---|---|
| Baseline | `haproxy.cfg` | 30 s server timeout, no retry on timeout |
| B | `haproxy-variants/b-tolerant-checks.cfg` | 5 s check timeout, 3 failures to go down |
| D | `haproxy-variants/d-hang-handling.cfg` | baseline checks, plus: 3 s server timeout, retry on timeout (redispatched to the other worker), and sessions stuck on a worker are cut when it is marked DOWN |

## Local measurement (no network delay, one run each)

A worker was frozen for 30 s during 60 s of load at 10 req/s. k6 timeout is 5 s.

| Config | Worker marked DOWN after | Failed requests | Max latency |
|---|---|---|---|
| Baseline | 6.9 s | 34 of 601 (5.65%) | 5.0 s |
| B | 23.9 s | 120 of 601 (19.96%) | 5.0 s |
| D | 6.9 s | 0 of 601 | 3.1 s |

Why: with a hung worker the connection succeeds but no answer comes, so a health check only fails after its timeout. Variant B needs three checks of up to 5 s each, so it keeps sending traffic to the hung worker for about 24 s. Variant D gives up on a request after 3 s and retries it on the healthy worker.

Possible cost of D: a 3 s server timeout also applies to slow-but-alive workers. In the real ramp the slowest requests took about 4.9 s, so under heavy overload D may cut and retry requests that would otherwise have finished, which adds load. A local overload test showed no failures, but the real ramp is the proper check.

## Procedure (on `control-panel`)

1. Select the variant in `compose/control/.env` (`HAPROXY_CONFIG=...`, none for baseline) and apply it:
   ```bash
   cd ~/high-availability-load-balancer/compose/control
   docker compose up -d haproxy
   curl -s localhost/
   ```
2. Start the test (2 minutes, 10 req/s):
   ```bash
   cd ../../load-tests
   RUN_LABEL=hang-baseline bash run.sh failover LOG_FAILS=1
   ```
3. About 30 s in, freeze the app on `worker-oracle1`:
   ```bash
   docker pause lb-lab-app
   ```
   About 75 s in, release it:
   ```bash
   docker unpause lb-lab-app
   ```
4. Afterwards, count the failures and find their time span:
   ```bash
   grep -c FAIL results/hang-baseline.log
   grep FAIL results/hang-baseline.log | head -1
   grep FAIL results/hang-baseline.log | tail -1
   ```
   Then list the state changes:
   ```bash
   cd ../compose/control
   docker compose logs --no-log-prefix --timestamps haproxy --since 10m | grep -E "^[^ ]+ Server app/.* is (DOWN|UP)"
   ```
5. Repeat for B (`RUN_LABEL=hang-b`) and D (`RUN_LABEL=hang-d`). Because the freeze lasts about 45 s, you will also get a Discord `WorkerDown` alert for each run.

## Optional: network cut instead of a freeze

This drops packets from `control-panel` to the worker's app port only. SSH and the node exporter keep working, so Prometheus still sees the host as alive while the app is unreachable.

On `worker-oracle1`:
```bash
sudo iptables -t raw -I PREROUTING -s 100.104.34.70 -p tcp --dport 8000 -j DROP
```
To undo it:
```bash
sudo iptables -t raw -D PREROUTING -s 100.104.34.70 -p tcp --dport 8000 -j DROP
sudo iptables -t raw -L PREROUTING -n
```
The last command should no longer list the rule. This variant has not been tested here, and `docker pause` freezes the process with a similar effect but not an identical one.

## Results on the real setup

| Run | Marked DOWN after | Failed | Max latency | Split (1 / 2) |
|---|---|---|---|---|
| Baseline | | | | |
| B | | | | |
| D | | | | |
