# High-Availability Load Balancer Lab

A hands-on infrastructure project that spreads traffic across servers on different cloud providers, survives server failures, and shows live per-server load on a dashboard.

> **Status:** infrastructure, worker app, load balancer, monitoring, Discord alerting and four load experiments are done. A retuned connection limit and the silent-failure test are next. See [Progress](#progress).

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

Each variant was run once, so differences are indicative, not proven.

### What the results show

- **Round robin splits traffic evenly** in every run, to within about 1%.
- **The workers handle 60 req/s without trouble and degrade somewhere above that.** At up to 180 req/s the median rose from 152 ms to about 270 ms and p95 from 0.27 s to about 1.7 s.
- **Most latency is network.** The fastest request took about 148 ms, the Helsinki to India round trip. The app itself answers in a few milliseconds.
- **Health checks caused false alarms under overload.** In the baseline run HAProxy marked each worker DOWN for about 5 s with `Layer7 timeout` (check duration 2.1 to 2.2 s against a 2 s limit). The workers were busy, not dead. The two events did not overlap, so the service stayed up.
- **Variant B (tolerant checks) showed no flaps and no failed requests,** but latency was the same as the baseline, so the overload itself was unchanged. The 303 baseline failures were probably requests hitting the 5 s client timeout (the slowest request in B was 4.9 s), so the difference may be partly luck.
- **Variant C (connection limit) was worse than the baseline on the client side.** The 693 failures match HAProxy's 503 count (about 690 in Prometheus), and p95 doubled because requests waited up to 3 s in the queue. A likely cause is that a limit of 20 is too low, since each connection is held for the whole cross-region round trip, so it started throttling healthy workers. This is a hypothesis to test, not a finding.
- **Failover with a cleanly stopped worker lost no requests** (0 of 1,201 with the baseline checks, 0 of 1,201 with variant B), because HAProxy resends refused connections to the other worker immediately.
- **Failure detection time (measured locally, no network delay):** baseline 2.1 to 3.8 s, variant B 6.1 to 7.8 s. Variant B trades about 4 seconds of slower detection for fewer false alarms.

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
| 5. Experiments | Load and failure tests, recording the numbers | experiments 1 to 4 run, more planned |
| 6. Hardening | Firewall rules, TLS, known-limitations list | planned |
| 7. Automation | GitHub Actions deploys, then Ansible and Terraform so the setup can be rebuilt from scratch | planned |
| 8. Write-up | Diagrams, dashboard screenshots, results table | in progress |

## Experiments

| # | Experiment | State |
|---|---|---|
| 1 | Steady load with round robin: does traffic split evenly? | done |
| 2 | Ramp to overload: at what request rate does each worker degrade? | done, degradation between 60 and 180 req/s; which server saturates first is not yet confirmed |
| 3 | Kill one worker mid-test: how many requests fail, and how long until recovery? | done for a clean stop |
| 4 | Tune health check timing and overload protection | variants B and C run once; retuned C planned |
| 5 | Compare round robin, least connections and weighted balancing | planned |
| 6 | Cut the network link to one worker: network fault versus crash | planned |
| 7 | Control plane failure: documented as a known single point of failure | planned |

## Success criteria

| Criterion | Status |
|---|---|
| Traffic splits evenly across both workers under normal load | met (exact split in steady and ramp tests) |
| With one worker killed, new requests succeed within about 5 seconds, and failed requests are counted | met for a clean stop (0 failed); a silent failure is not tested yet |
| The dashboard reflects each server's load within about 10 seconds | met (5 second scrape and refresh, observed live) |
| An alert reaches Discord when a worker goes down | met (tested by stopping a worker) |
| Only SSH and port 80 are reachable from the internet | not yet verified from outside |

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
- [ ] Retune the connection limit (variant C2) and confirm which server saturates first
- [ ] Silent-failure experiment (network cut)
- [ ] Least connections and weighted balancing comparison
- [x] Alerting (Discord, tested by stopping a worker)
- [ ] Host firewall on the workers (currently protected by Oracle network rules and Tailscale-only port binding)
- [ ] External check that only SSH and port 80 are reachable
- [ ] CI/CD and infrastructure as code

## Known limitations

- The control plane is a single point of failure. Adding a second balancer with DNS failover is a possible extension.
- Both workers are in the same region, so a regional outage affects both. A third worker elsewhere would address this.
- The workers have only 1 GB of RAM and a small share of one CPU, so the application and exporters must stay small. This is also useful, since overload is easy to demonstrate.
- Cross-region latency (about 150 ms) is included in measured response times.
- k6 runs on the same two vCPUs as HAProxy, Prometheus and Grafana. The control plane's CPU is now monitored, but its peak during the ramps has not been checked yet, so it is not confirmed that the workers, and not the control plane, were the limit.
- Each health check variant was run once, and the ramp is noisy, so differences between variants are indicative.
- The failover test used a clean `docker stop`, which closes the port immediately. A worker that stops responding without closing the connection is harder for the balancer and is not tested yet.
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
│       ├── haproxy-variants/   experiment 4 configs (B and C)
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
│   └── experiment-4.md
├── .gitignore
└── README.md
```

Planned additions: `infra/` (Terraform and Ansible) and more write-ups in `docs/`.

## What this project demonstrates

Load balancing and failover design, multi-cloud networking, observability with Prometheus and Grafana, load and chaos testing, and infrastructure automation, with measured results rather than just configuration.
