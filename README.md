# High-Availability Load Balancer Lab

A hands-on infrastructure project that spreads traffic across servers on different cloud providers, survives server failures, and shows live per-server load on a dashboard.

> **Status:** infrastructure, worker app, load balancer, monitoring, Discord alerting and four load experiments are done. The remaining work is automation and the final write-up. See [Progress](#progress).

---

## The problem

A single server is a single point of failure. If it crashes or gets overloaded, every user is affected. Real systems solve this by running several servers behind a load balancer that:

- spreads requests so no one server is overwhelmed,
- detects a failing server and stops sending it traffic,
- makes the whole thing observable, so operators can see problems before users do.

This project builds that setup end to end, across two cloud providers and two regions, and measures how it behaves when things go wrong.

## What it does

- **Load balancing:** HAProxy distributes requests across worker servers (working).
- **Failover:** active health checks remove a dead worker within seconds, and retries cover the gap (working, tested with a clean worker stop).
- **Live dashboard:** Grafana shows requests per second, latency percentiles (p50/p95/p99), 5xx errors, CPU, memory, swap, active sessions and failed health checks for each worker (working).
- **Load generator:** k6 scripts push traffic on demand, including a CPU-burning endpoint to trigger overload on purpose (working).
- **Alerting:** Alertmanager sends a Discord message when a worker goes down and again when it recovers (working).
- **Private networking:** all traffic between servers runs over Tailscale (WireGuard). Worker app and metrics ports, Prometheus and Grafana are bound to Tailscale addresses only (working).

## Architecture

```
                 Internet
                    |
                    v  :80 (public)
  +---------------------------------------------+
  |  control-panel (Hetzner, Helsinki)          |
  |  HAProxy | Prometheus | Grafana | k6        |
  |  Alertmanager                               |
  +--------------------+------------------------+
                       |  Tailscale (private, encrypted)
          +------------+------------+
          v                         v
  +----------------+        +----------------+
  | worker-oracle1 |        | worker-oracle2 |
  | Oracle, India  |        | Oracle, India  |
  | app + exporter |        | app + exporter |
  +----------------+        +----------------+
```

| Node | Provider | Specs | Role |
|---|---|---|---|
| `control-panel` | Hetzner CPX22 (Helsinki) | 2 vCPU, 4 GB RAM | Load balancer, monitoring, load generator |
| `worker-oracle1` | Oracle Cloud free tier (India) | 1 vCPU, 1 GB RAM | App worker |
| `worker-oracle2` | Oracle Cloud free tier (India) | 1 vCPU, 1 GB RAM | App worker |

## Tech stack

| Area | Tools |
|---|---|
| Worker app | Python 3.12, FastAPI, uvicorn, prometheus-client |
| Load balancing | HAProxy 2.8 |
| Networking | Tailscale (WireGuard) |
| Containers | Docker, Docker Compose |
| Metrics, dashboards and alerts | Prometheus, node_exporter, Grafana, Alertmanager (Discord) |
| Load testing | k6 (run in Docker) |
| OS | Ubuntu 22.04 LTS |
| Later phases | GitHub Actions (CI/CD), Ansible, Terraform |

## Worker app

One small service, identical on both workers, configured by environment variables:

| Endpoint | Purpose |
|---|---|
| `/health` | Instant health check used by HAProxy |
| `/` | Fast response containing the name of the server that handled it |
| `/work?ms=N` | Burns CPU for N milliseconds (capped by `MAX_WORK_MS`) to trigger overload on demand |
| `/metrics` | Prometheus metrics: request counts and latency per endpoint, labelled by server |

Every response also carries an `X-Served-By` header.

## Deployment

Code lives in Git. Each server clones the repo and runs only its own part.

**Workers** (`compose/worker/`):

```bash
git clone https://github.com/RikkieeGit/high-availability-load-balancer.git
cd high-availability-load-balancer/compose/worker
cp .env.example .env        # set SERVER_NAME and TAILSCALE_IP
docker compose up -d --build
```

**Control plane** (`compose/control/`):

```bash
cd high-availability-load-balancer/compose/control
cp .env.example .env                                              # Tailscale and worker IPs, Grafana password
cp prometheus/targets/workers.yml.example prometheus/targets/workers.yml   # worker Tailscale IPs
docker compose up -d
```

**Load tests** (on the control plane):

```bash
cd high-availability-load-balancer/load-tests
bash run.sh steady
```

Real `.env` files and `workers.yml` stay on the servers and are never committed.

## Results

Measured from `control-panel` through HAProxy, with a request mix of 80% `GET /` and 20% `GET /work` (20 to 100 ms of CPU burn). All latency includes the roughly 150 ms Helsinki to India round trip.

| Experiment | Requests | Failed | Responses (oracle1 / oracle2) | Latency (median / p95 / max) |
|---|---|---|---|---|
| 1. Steady, 5 req/s for 2 min | 600 | 0 | 300 / 300 | 152 ms / 249 ms / 410 ms |
| 2. Ramp, 2 to 60 req/s over about 4.5 min | 6,960 | 0 | 3,480 / 3,480 | 152 ms / 266 ms / 805 ms |
| 3. Failover, one worker stopped, 10 req/s for 2 min | 1,201 | 0 | 343 / 858 | 152 ms / 296 ms / 1.41 s |

### Experiment 2b and 4: pushing past the limit (20 to 180 req/s over 4.5 min)

| Run | Requests | Failed | Median / p95 / max | Responses (oracle1 / oracle2) | False DOWN events |
|---|---|---|---|---|---|
| Baseline (2 s check timeout, 2 failures) | 26,384 | 303 (1.14%) | 274 ms / 1.67 s / 5.0 s | 13,093 / 12,988 | 2, about 5 s each |
| B: 5 s check timeout, 3 failures | 26,431 | 0 | 261 ms / 1.64 s / 4.9 s | 13,238 / 13,193 | none seen |
| C: max 20 connections per worker, 3 s queue | 26,224 | 693 (2.64%) | 325 ms / 3.26 s / 3.7 s | 12,841 / 12,690 | none seen |
| D: 3 s server timeout, retry on timeout, cut sessions on DOWN | 25,988 | 2,021 (7.77%) | 299 ms / 3.97 s / 5.0 s | not recorded | both workers down together for about 3 s, 898 sessions in flight |

Each variant was run once, so differences are indicative, not proven.

### What the results show

- **Round robin splits traffic evenly** in every run, to within about 1%.
- **The workers handle 60 req/s without trouble and degrade somewhere above that.** At up to 180 req/s the median rose from 152 ms to about 270 ms and p95 from 0.27 s to about 1.7 s.
- **Most latency is network.** The fastest request took about 148 ms, the Helsinki to India round trip. The app itself answers in a few milliseconds.
- **Health checks caused false alarms under overload.** In the baseline run HAProxy marked each worker DOWN for about 5 s with `Layer7 timeout` (check duration 2.1 to 2.2 s against a 2 s limit). The workers were busy, not dead. The two events did not overlap, so the service stayed up.
- **Variant B (tolerant checks) showed no flaps and no failed requests,** but latency was the same as the baseline, so the overload itself was unchanged. The 303 baseline failures were probably requests hitting the 5 s client timeout (the slowest request in B was 4.9 s), so the difference may be partly luck.
- **Variant C (connection limit) was worse than the baseline on the client side.** The 693 failures match HAProxy's 503 count (about 690 in Prometheus), and p95 doubled because requests waited up to 3 s in the queue. A likely cause is that a limit of 20 is too low, since each connection is held for the whole cross-region round trip, so it started throttling healthy workers. This is a hypothesis to test, not a finding.
- **A frozen worker is harder than a stopped one.** With the baseline configuration, 38 of 1,200 requests failed (3.16%) before HAProxy marked the worker DOWN, against zero for a cleanly stopped worker. The failed requests waited for the client's 5 s timeout.
- **Variant D fixes the frozen-worker case locally but was the worst under overload.** It retries requests that get no answer in 3 s on the other worker. On the real ramp, 7.77% of requests failed and p95 rose to 3.97 s (baseline: 1.14% and 1.67 s). Both workers were also marked DOWN together for about 3 s, with 898 sessions in flight. A likely cause is that the 3 s timeout abandons requests that a slow but healthy worker would have finished, and the worker still does the original work while also taking the retry. This is a hypothesis based on one run.
- **No setting is best at everything.** Tolerant checks (B) handled overload well and frozen-worker detection badly (locally). Fast give-up and retry (D) handled a frozen worker well and overload badly. The baseline sits between them, and remains the default configuration.
- **Failover with a cleanly stopped worker lost no requests** (0 of 1,201 with the baseline checks, 0 of 1,201 with variant B), because HAProxy resends refused connections to the other worker immediately.
- **Failure detection time (measured locally, no network delay):** baseline 2.1 to 3.8 s, variant B 6.1 to 7.8 s. Variant B trades about 4 seconds of slower detection for fewer false alarms.

### Experiment 6: a frozen worker

One worker's app was frozen with `docker pause` for about 45 s during 2 minutes of load at 10 req/s. A frozen worker accepts connections but never answers, which is harder than a stopped one.

| Run | Requests | Failed | Median / p95 / max | HAProxy view |
|---|---|---|---|---|
| Baseline, real setup | 1,200 | 38 (3.16%) | 153 ms / 333 ms / 5.0 s | worker DOWN (`Layer7 timeout`) at 11:59:13, UP again 42 s later |

Local measurements (no network delay, 60 s runs, one run each):

| Config | Worker marked DOWN after | Failed | Max latency |
|---|---|---|---|
| Baseline | 6.9 s | 34 of 601 (5.65%) | 5.0 s |
| B (tolerant checks) | 23.9 s | 120 of 601 (19.96%) | 5.0 s |
| D (hang handling) | 6.9 s | 0 of 601 | 3.1 s |

The frozen-worker runs for B and D were not repeated on the real setup. Procedure and a results template are in `docs/experiment-6.md`.

### Other observations

| Check | Result |
|---|---|
| Round-trip latency, Helsinki to workers | about 150 ms over a direct Tailscale path |
| Health check round trip | about 300 ms |
| Worker memory footprint | app about 34 MiB, node_exporter about 19 MiB, over 450 MiB still available on a 1 GB server |
| Unexplained outage | on Dec 12 `worker-oracle1` was unreachable for about 19 s (`Layer4 timeout`) with no test running; HAProxy detected it and recovered on its own |

Raw k6 output for each run is saved in `load-tests/results/`. The procedure and a results template for experiment 4 are in `docs/experiment-4.md`.

## Development plan

| Phase | Goal | State |
|---|---|---|
| 1. Base | Provision servers, join the Tailscale network, add swap, harden SSH and firewall | done |
| 2. App | Worker app with health, normal, CPU-burn and metrics endpoints, deployed to both workers | done |
| 3. Balancer | HAProxy with round robin and active health checks | done |
| 4. Observability | Prometheus, exporters, Grafana dashboard, then alerts | done |
| 5. Experiments | Load and failure tests, recording the numbers | experiments 1 to 4 and 6 run |
| 6. Hardening | Firewall rules, TLS, known-limitations list | planned |
| 7. Automation | GitHub Actions deploys, then Ansible and Terraform so the setup can be rebuilt from scratch | planned |
| 8. Write-up | Diagrams, dashboard screenshots, results table | in progress |

## Experiments

| # | Experiment | State |
|---|---|---|
| 1 | Steady load with round robin: does traffic split evenly? | done |
| 2 | Ramp to overload: at what request rate does each worker degrade? | done, degradation between 60 and 180 req/s; which server saturates first is not yet confirmed |
| 3 | Kill one worker mid-test: how many requests fail, and how long until recovery? | done for a clean stop |
| 4 | Tune health check timing and overload protection | variants B, C and D run once each; no setting is best at everything |
| 5 | Compare round robin, least connections and weighted balancing | planned |
| 6 | Silent failure: frozen worker and network cut | frozen worker done (baseline on the real setup, B and D locally); network cut not run |
| 7 | Control plane failure: documented as a known single point of failure | planned |

## Success criteria

| Criterion | Status |
|---|---|
| Traffic splits evenly across both workers under normal load | met (exact split in steady and ramp tests) |
| With one worker killed, new requests succeed within about 5 seconds, and failed requests are counted | met for a clean stop (0 failed); with a frozen worker the baseline lost 3.16% of requests |
| The dashboard reflects each server's load within about 10 seconds | met (5 second scrape and refresh, observed live) |
| An alert reaches Discord when a worker goes down | met (tested by stopping a worker) |
| Only SSH and port 80 are reachable from the internet | met for the control plane (scan shows 22 and 80 only); see [Security verification](#security-verification) |

## Progress

- [x] Architecture and requirements defined
- [x] Servers provisioned on Oracle Cloud and Hetzner
- [x] Tailscale network connecting all three servers
- [x] Swap configured on all servers
- [x] Docker installed on all servers
- [x] SSH hardening and host firewall on the control plane
- [x] Worker application deployed on both workers
- [x] HAProxy load balancing and health checks
- [x] Prometheus and Grafana dashboard
- [x] k6 load tests: steady, ramp and failover
- [x] Control plane CPU and memory monitoring (node_exporter on `control-panel`)
- [x] Harder ramp (up to 180 req/s) and health check variants B and C
- [x] Frozen-worker experiment (baseline on the real setup; B and D measured locally)
- [x] Health check and overload variants B, C and D
- [ ] Optional: confirm which server saturates first (CPU peaks during the ramp)
- [ ] Optional: network-cut experiment
- [ ] Least connections and weighted balancing comparison
- [x] Alerting (Discord, tested by stopping a worker)
- [x] External TCP port scan of all three servers (selected ports)
- [ ] Host firewall on the workers (decided against for now; protected by Oracle network rules and Tailscale-only port binding)
- [ ] Full-range and UDP scan, and review of the Oracle security list
- [ ] CI/CD and infrastructure as code

## Security verification

Checked from outside with a TCP scan of ports 22, 80, 443, 3000, 8000, 8404, 9090, 9093 and 9100 on each server's public address.

| Server | Open to the internet | Notes |
|---|---|---|
| `control-panel` | 22, 80 | as designed: SSH and the HAProxy entry point |
| `worker-oracle2` | 22 | as designed |
| `worker-oracle1` | 22, 443 | 443 belongs to a separate application on the same server (nginx on the host, proxying to a container bound to `127.0.0.1`), not to this project |

None of the application, metrics or monitoring ports (8000, 9100, 3000, 9090, 9093, 8404) answered from outside. On `worker-oracle1`, `docker ps` shows the worker app published on the Tailscale address only (`<tailscale-ip>:8000`), and the node exporter's startup log shows it listening on the Tailscale address.

Not verified yet:

- ports outside the nine scanned, and UDP;
- the Oracle security list rules (the network firewall in front of the workers);
- SSH password login on the two workers (it is disabled on the control plane);
- the node exporter's binding on `worker-oracle2`.

Decision: no host firewall (`ufw`) on the workers for now. Oracle's network rules and the Tailscale-only port binding already give the exposure above, and a host firewall on top of Oracle's default iptables rules and Docker's own rules is a common cause of lockouts on small servers.

## Known limitations

- The control plane is a single point of failure. Adding a second balancer with DNS failover is a possible extension.
- Both workers are in the same region, so a regional outage affects both. A third worker elsewhere would address this.
- `worker-oracle1` also runs an unrelated application behind nginx, so it shares its small CPU and memory with that workload, and its results may differ from `worker-oracle2`.
- The workers have only 1 GB of RAM and a small share of one CPU, so the application and exporters must stay small. This is also useful, since overload is easy to demonstrate.
- Cross-region latency (about 150 ms) is included in measured response times.
- k6 runs on the same two vCPUs as HAProxy, Prometheus and Grafana. The control plane's CPU is now monitored, but its peak during the ramps has not been checked yet, so it is not confirmed that the workers, and not the control plane, were the limit.
- Each health check variant was run once, and the ramp is noisy, so differences between variants are indicative.
- A network cut (packets silently dropped) has not been tested. The frozen-worker test was run on the real setup only for the baseline configuration.
- Variants B, C and D were each run once, and variant D's frozen-worker result comes from a local test, so conclusions about them are indicative.
- Images are built on the workers for now. Building once in CI and pulling a finished image is a planned improvement.

## Repository layout

```
.
├── app/                    worker application
│   ├── Dockerfile
│   ├── main.py
│   └── requirements.txt
├── compose/
│   ├── worker/             app and node_exporter
│   │   ├── docker-compose.yml
│   │   └── .env.example
│   └── control/            HAProxy, Prometheus, Grafana
│       ├── docker-compose.yml
│       ├── haproxy.cfg
│       ├── haproxy-variants/   experiment 4 and 6 configs (B, C, D)
│       ├── alertmanager/       Discord alert routing
│       ├── .env.example
│       ├── prometheus/
│       │   ├── prometheus.yml
│       │   ├── alert-rules.yml
│       │   └── targets/workers.yml.example
│       └── grafana/
│           ├── provisioning/
│           └── dashboards/lb-overview.json
├── load-tests/             k6 experiments
│   ├── common.js
│   ├── steady.js
│   ├── ramp.js
│   ├── ramp-hard.js
│   ├── failover.js
│   ├── run.sh
│   └── results/            saved run output
├── docs/
│   ├── experiment-4.md
│   └── experiment-6.md
├── .gitignore
└── README.md
```

Planned additions: `infra/` (Terraform and Ansible) and more write-ups in `docs/`.

## What this project demonstrates

Load balancing and failover design, multi-cloud networking, observability with Prometheus and Grafana, load and chaos testing, and infrastructure automation, with measured results rather than just configuration.
