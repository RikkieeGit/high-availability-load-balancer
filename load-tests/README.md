# Load tests

k6 scripts for the experiments. They run on `control-panel`, send traffic to HAProxy on `localhost:80`, and record the result in `results/`.

| Script | Experiment | What it does |
|---|---|---|
| `steady.js` | 1. Steady load | Constant request rate (default 5/s for 2 min). Shows how traffic splits across workers. |
| `ramp.js` | 2. Ramp to overload | Rate climbs from 2 to 60 requests/s in steps. Aborts if more than half the requests fail. |
| `failover.js` | 3. Worker failure | Constant 10 requests/s for 2 min. Stop a worker mid-test and see what fails. |

Request mix: 80% `GET /` and 20% `GET /work?ms=20..100` (random CPU burn).

## Run

On `control-panel`, as `deploy`:

```bash
cd ~/high-availability-load-balancer/load-tests
bash run.sh steady
bash run.sh ramp
bash run.sh failover LOG_FAILS=1
```

Options go after the script name, for example `bash run.sh steady RATE=10 DURATION=3m`.
Each run saves `results/<name>.json` (summary) and `results/<name>.log` (full output).

## Notes

- k6 shares the two vCPUs of `control-panel` with HAProxy, Prometheus and Grafana, so keep rates modest.
- The summary shows the number of responses per worker (`served_by_total`).
- Watch the Grafana dashboard while a test runs. Failed requests and their times appear in the log when `LOG_FAILS=1`.
