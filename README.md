# High-Availability Load Balancer Lab

A hands-on infrastructure project that spreads traffic across servers on different cloud providers, survives server failures, and shows live per-server load on a dashboard.

> **Status:** infrastructure, worker app and load balancer are live and tested. Monitoring (Prometheus and Grafana) is next. See [Progress](#progress).

---

## The problem

A single server is a single point of failure. If it crashes or gets overloaded, every user is affected. Real systems solve this by running several servers behind a load balancer that:

- spreads requests so no one server is overwhelmed,
- detects a failing server and stops sending it traffic,
- makes the whole thing observable, so operators can see problems before users do.

This project builds that setup end to end, across two cloud providers and two regions, and measures how it behaves when things go wrong.

## What it does

- **Load balancing:** HAProxy distributes requests across worker servers (working).
- **Failover:** active health checks remove a dead or unhealthy worker within seconds, and retries cover the gap (working).
- **Live dashboard:** Grafana will show requests per second, latency percentiles (p50/p95/p99), error rate, CPU and memory for each server (planned).
- **Load generator:** k6 will push traffic on demand, including a CPU-burning endpoint to trigger overload on purpose (planned).
- **Alerting:** a notification (Telegram or Discord) will fire when a worker goes down (planned).
- **Private networking:** all traffic between servers runs over Tailscale (WireGuard). Worker app and metrics ports are bound to the Tailscale address only, so they are not reachable from the internet (working).

## Architecture

```
                 Internet
                    |
                    v  :80 (public)
  +---------------------------------------------+
  |  control-panel (Hetzner, Helsinki)          |
  |  HAProxy                       [running]    |
  |  Prometheus | Grafana | Alertmanager | k6   |
  |                                [planned]    |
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
| Metrics and dashboards | Prometheus, node_exporter, Grafana, Alertmanager |
| Load testing | k6 |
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
cp .env.example .env        # set TAILSCALE_IP, WORKER1_IP, WORKER2_IP
docker compose up -d
```

Real `.env` files stay on the servers and are never committed.

## Results so far

| Check | Result |
|---|---|
| Round-trip latency, Helsinki to workers | about 150 ms over a direct Tailscale path |
| Balancing, round robin | requests alternate between the two workers |
| Failover, one worker stopped | all requests served by the remaining worker, none failed in a six-request test |
| Health check round trip | about 300 ms (two network round trips across regions) |
| Worker memory footprint | app about 34 MiB, node_exporter about 19 MiB, over 450 MiB still available on a 1 GB server |

More rigorous numbers (failed requests during a failure, recovery time, latency percentiles under load) will come from the planned experiments.

## Development plan

| Phase | Goal | State |
|---|---|---|
| 1. Base | Provision servers, join the Tailscale network, add swap, harden SSH and firewall | done |
| 2. App | Worker app with health, normal, CPU-burn and metrics endpoints, deployed to both workers | done |
| 3. Balancer | HAProxy with round robin and active health checks | done |
| 4. Observability | Prometheus, exporters, Grafana dashboards, then alerts | next |
| 5. Experiments | Load and failure tests (below), recording the numbers | planned |
| 6. Hardening | Firewall rules, TLS, known-limitations list | planned |
| 7. Automation | GitHub Actions deploys, then Ansible and Terraform so the setup can be rebuilt from scratch | planned |
| 8. Write-up | Diagrams, dashboard screenshots, results table | planned |

## Planned experiments

1. Steady load with round robin: does traffic split evenly?
2. Ramp to overload: at what request rate does each worker degrade?
3. Kill one worker mid-test: how many requests fail, and how long until recovery?
4. Tune health check timing: failover speed against false-alarm trade-off.
5. Compare round robin, least connections and weighted balancing.
6. Cut the network link to one worker: network fault versus crash.
7. Control plane failure: documented as a known single point of failure.

## Success criteria

- Traffic splits evenly across both workers under normal load.
- With one worker killed, new requests succeed within about 5 seconds, and failed requests during the switch are counted and reported.
- The dashboard reflects each server's load within about 10 seconds.
- An alert reaches Telegram or Discord when a worker goes down.
- Only SSH and port 80 are reachable from the internet.

## Progress

- [x] Architecture and requirements defined
- [x] Servers provisioned on Oracle Cloud and Hetzner
- [x] Tailscale network connecting all three servers
- [x] Swap configured on all servers
- [x] Docker installed on all servers
- [x] SSH hardening and host firewall on the control plane
- [x] Worker application deployed on both workers
- [x] HAProxy load balancing and health checks
- [x] Manual failover test (worker stopped, traffic shifts)
- [ ] Monitoring stack and dashboards
- [ ] Load and failure experiments
- [ ] Alerting
- [ ] Host firewall on the workers (currently protected by Oracle network rules and Tailscale-only port binding)
- [ ] CI/CD and infrastructure as code

## Known limitations

- The control plane is a single point of failure. Adding a second balancer with DNS failover is a possible extension.
- Both workers are in the same region, so a regional outage affects both. A third worker elsewhere would address this.
- The workers have only 1 GB of RAM and a small share of one CPU, so the application and exporters must stay small. This is also useful, since overload is easy to demonstrate.
- Cross-region latency (about 150 ms) is included in measured response times.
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
│   └── control/            HAProxy (Prometheus, Grafana, Alertmanager to follow)
│       ├── docker-compose.yml
│       ├── haproxy.cfg
│       └── .env.example
├── .gitignore
└── README.md
```

Planned additions: `load-tests/` (k6), `infra/` (Terraform and Ansible), `docs/` (diagrams and experiment write-ups).

## What this project demonstrates

Load balancing and failover design, multi-cloud networking, observability with Prometheus and Grafana, load and chaos testing, and infrastructure automation, with measured results rather than just configuration.
