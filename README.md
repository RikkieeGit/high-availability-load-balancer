# lb-lab: Multi-Cloud Load Balancing & Failover Lab

A hands-on infrastructure project that spreads traffic across servers on different cloud providers, survives server failures, and shows live per-server load on a dashboard.

> **Status:** planning complete, infrastructure baseline in place, application and load balancer next. See [Progress](#progress).

---

## The problem

A single server is a single point of failure. If it crashes or gets overloaded, every user is affected. Real systems solve this by running several servers behind a load balancer that:

- spreads requests so no one server is overwhelmed,
- detects a failing server and stops sending it traffic,
- makes the whole thing observable, so operators can see problems before users do.

This project builds that setup end to end, across two cloud providers and two regions, and measures how it behaves when things go wrong.

## What it does

- **Load balancing:** HAProxy distributes requests across worker servers.
- **Failover:** health checks remove a dead or unhealthy worker within seconds, and retries cover the gap.
- **Live dashboard:** Grafana shows requests per second, latency percentiles (p50/p95/p99), error rate, CPU and memory for each server.
- **Load generator:** k6 pushes traffic on demand, including a CPU-burning endpoint to trigger overload on purpose.
- **Alerting:** a notification (Telegram or Discord) fires when a worker goes down.
- **Private networking:** all traffic between servers runs over Tailscale (WireGuard), so workers expose no application or metrics ports to the internet.

## Architecture

```
                 Internet
                    |
                    v  :80 (public)
  +---------------------------------------------+
  |  control-panel (Hetzner, Helsinki)          |
  |  HAProxy  |  Prometheus  |  Grafana         |
  |  Alertmanager  |  k6 load generator         |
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

Measured baseline: about 150 ms round-trip between Helsinki and the workers over a direct Tailscale path.

## Tech stack

| Area | Tools |
|---|---|
| Load balancing | HAProxy |
| Networking | Tailscale (WireGuard) |
| Containers | Docker, Docker Compose |
| Metrics and dashboards | Prometheus, node_exporter, Grafana, Alertmanager |
| Load testing | k6 |
| OS | Ubuntu 22.04 LTS |
| Later phases | GitHub Actions (CI/CD), Ansible, Terraform |

## Development plan

| Phase | Goal |
|---|---|
| 1. Base | Provision servers, join the Tailscale network, add swap, harden SSH and firewall |
| 2. App | Small web service with `/health`, a normal endpoint, a CPU-burn endpoint and `/metrics`, deployed to both workers |
| 3. Balancer | HAProxy with round robin and active health checks |
| 4. Observability | Prometheus, exporters, Grafana dashboards, then alerts |
| 5. Experiments | Load and failure tests (below), recording the numbers |
| 6. Hardening | Firewall rules, TLS, known-limitations list |
| 7. Automation | GitHub Actions deploys, then Ansible and Terraform so the setup can be rebuilt from scratch |
| 8. Write-up | Diagrams, dashboard screenshots, results table |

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
- [ ] SSH hardening and host firewalls
- [ ] Worker application
- [ ] HAProxy load balancing and health checks
- [ ] Monitoring stack and dashboards
- [ ] Load and failure experiments
- [ ] Alerting
- [ ] CI/CD and infrastructure as code

## Known limitations

- The control plane is a single point of failure. Adding a second balancer with DNS failover is a possible extension.
- Both workers are in the same region, so a regional outage affects both. A third worker elsewhere would address this.
- The workers have only 1 GB of RAM, so the application and exporters must stay small. This is also useful, since overload is easy to demonstrate.
- Cross-region latency (about 150 ms) is included in measured response times.

## Repository layout (planned)

```
lb-lab/
├── app/               worker application and Dockerfile
├── compose/
│   ├── control/       HAProxy, Prometheus, Grafana, Alertmanager
│   └── worker/        app and node_exporter
├── load-tests/        k6 scripts
├── infra/             Terraform and Ansible
├── docs/              diagrams and experiment write-ups
└── README.md
```

## What this project demonstrates

Load balancing and failover design, multi-cloud networking, observability with Prometheus and Grafana, load and chaos testing, and infrastructure automation, with measured results rather than just configuration.
