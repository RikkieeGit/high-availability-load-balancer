# High-Availability Load Balancer Lab

A hands-on infrastructure project that spreads traffic across servers on different cloud providers, survives server failures, and shows live per-server load on a dashboard.

> **Status:** infrastructure, worker app, load balancer, monitoring and the first three load experiments are done. Alerting and the harder failure experiments are next. See [Progress](#progress).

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
- **Alerting:** a notification (Telegram or Discord) will fire when a worker goes down (planned).
- **Private networking:** all traffic between servers runs over Tailscale (WireGuard). Worker app and metrics ports, Prometheus and Grafana are bound to Tailscale addresses only (working).

## Architecture

```
                 Internet
                    |
                    v  :80 (public)
  +---------------------------------------------+
  |  control-panel (Hetzner, Helsinki)          |
  |  HAProxy | Prometheus | Grafana | k6        |
  |  Alertmanager                  [planned]    |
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
| Metrics and dashboards | Prometheus, node_exporter, Grafana |
| Load testing | k6 (run in Docker) |
| OS | Ubuntu 22.04 LTS |
| Later phases | Alertmanager, GitHub Actions (CI/CD), Ansible, Terraform |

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

Measured from `control-panel` through HAProxy, with a request mix of 80% `GET /` and 20% `GET /work` (20 to 100 ms of CPU burn).

| Experiment | Requests | Failed | Responses (oracle1 / oracle2) | Latency (median / p95 / max) |
|---|---|---|---|---|
| 1. Steady, 5 req/s for 2 min | 600 | 0 | 300 / 300 | 152 ms / 249 ms / 410 ms |
| 2. Ramp, 2 to 60 req/s over about 4.5 min | 6,960 | 0 | 3,480 / 3,480 | 152 ms / 266 ms / 805 ms |
| 3. Failover, one worker stopped, 10 req/s for 2 min | 1,201 | 0 | 343 / 858 | 152 ms / 296 ms / 1.41 s |

What these show:

- **Round robin splits traffic exactly evenly** under steady and ramping load.
- **Both workers handled 60 req/s with no failures.** p95 latency rose only from 249 ms to 266 ms across the whole ramp, so the workers' limit was not reached.
- **Most of the latency is the network.** The fastest request took about 148 ms, which is the Helsinki to India round trip. The app itself answers in a few milliseconds.
- **Failover with a stopped worker lost no requests.** Worker 1 served 343 of the 1,201 responses, so it was out of rotation for a large part of the test, and worker 2 absorbed the traffic. The slowest request (1.41 s) is most likely one that was in flight when the worker stopped and was retried on the other, but the data does not confirm this.
- **Health checks cost about 300 ms each** across regions, as shown on the HAProxy stats page.

Other measurements:

| Check | Result |
|---|---|
| Round-trip latency, Helsinki to workers | about 150 ms over a direct Tailscale path |
| Worker memory footprint | app about 34 MiB, node_exporter about 19 MiB, over 450 MiB still available on a 1 GB server |

Raw k6 output for each run is saved in `load-tests/results/`.

## Development plan

| Phase | Goal | State |
|---|---|---|
| 1. Base | Provision servers, join the Tailscale network, add swap, harden SSH and firewall | done |
| 2. App | Worker app with health, normal, CPU-burn and metrics endpoints, deployed to both workers | done |
| 3. Balancer | HAProxy with round robin and active health checks | done |
| 4. Observability | Prometheus, exporters, Grafana dashboard, then alerts | dashboard done, alerts next |
| 5. Experiments | Load and failure tests, recording the numbers | experiments 1 to 3 done |
| 6. Hardening | Firewall rules, TLS, known-limitations list | planned |
| 7. Automation | GitHub Actions deploys, then Ansible and Terraform so the setup can be rebuilt from scratch | planned |
| 8. Write-up | Diagrams, dashboard screenshots, results table | in progress |

## Experiments

| # | Experiment | State |
|---|---|---|
| 1 | Steady load with round robin: does traffic split evenly? | done |
| 2 | Ramp to overload: at what request rate does each worker degrade? | partly done, 60 req/s did not reach the limit |
| 3 | Kill one worker mid-test: how many requests fail, and how long until recovery? | done for a clean stop |
| 4 | Tune health check timing: failover speed against false-alarm trade-off | planned |
| 5 | Compare round robin, least connections and weighted balancing | planned |
| 6 | Cut the network link to one worker: network fault versus crash | planned |
| 7 | Control plane failure: documented as a known single point of failure | planned |

## Success criteria

| Criterion | Status |
|---|---|
| Traffic splits evenly across both workers under normal load | met (exact split in steady and ramp tests) |
| With one worker killed, new requests succeed within about 5 seconds, and failed requests are counted | met for a clean stop (0 failed); a silent failure is not tested yet |
| The dashboard reflects each server's load within about 10 seconds | met (5 second scrape and refresh, observed live) |
| An alert reaches Telegram or Discord when a worker goes down | not yet |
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
- [ ] Control plane CPU and memory panel (node_exporter on `control-panel`)
- [ ] Harder ramp to find the workers' limit
- [ ] Silent-failure experiment (network cut) and health check tuning
- [ ] Least connections and weighted balancing comparison
- [ ] Alerting
- [ ] Host firewall on the workers (currently protected by Oracle network rules and Tailscale-only port binding)
- [ ] External check that only SSH and port 80 are reachable
- [ ] CI/CD and infrastructure as code

## Known limitations

- The control plane is a single point of failure. Adding a second balancer with DNS failover is a possible extension.
- Both workers are in the same region, so a regional outage affects both. A third worker elsewhere would address this.
- The workers have only 1 GB of RAM and a small share of one CPU, so the application and exporters must stay small. This is also useful, since overload is easy to demonstrate.
- Cross-region latency (about 150 ms) is included in measured response times.
- k6 runs on the same two vCPUs as HAProxy, Prometheus and Grafana, and the control plane's own CPU is not monitored yet, so a much heavier ramp could be limited by the control plane and not by the workers.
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
│       ├── .env.example
│       ├── prometheus/
│       │   ├── prometheus.yml
│       │   └── targets/workers.yml.example
│       └── grafana/
│           ├── provisioning/
│           └── dashboards/lb-overview.json
├── load-tests/             k6 experiments
│   ├── common.js
│   ├── steady.js
│   ├── ramp.js
│   ├── failover.js
│   ├── run.sh
│   └── results/            saved run output
├── .gitignore
└── README.md
```

Planned additions: `infra/` (Terraform and Ansible), `docs/` (diagrams and experiment write-ups).

## What this project demonstrates

Load balancing and failover design, multi-cloud networking, observability with Prometheus and Grafana, load and chaos testing, and infrastructure automation, with measured results rather than just configuration.
