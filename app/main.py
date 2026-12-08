import os
import time

from fastapi import FastAPI, Query, Request, Response
from prometheus_client import (
    CONTENT_TYPE_LATEST,
    Counter,
    Histogram,
    generate_latest,
)

SERVER_NAME = os.getenv("SERVER_NAME", "unnamed")
MAX_WORK_MS = int(os.getenv("MAX_WORK_MS", "2000"))

REQUESTS = Counter(
    "app_requests_total",
    "Total HTTP requests handled",
    ["server", "path", "status"],
)
LATENCY = Histogram(
    "app_request_duration_seconds",
    "HTTP request latency in seconds",
    ["server", "path"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5),
)

app = FastAPI(title="lb-lab worker", docs_url=None, redoc_url=None)


@app.middleware("http")
async def instrument(request: Request, call_next):
    start = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
        response.headers["X-Served-By"] = SERVER_NAME
        return response
    finally:
        route = request.scope.get("route")
        path = route.path if route else "unmatched"
        if path != "/metrics":
            elapsed = time.perf_counter() - start
            REQUESTS.labels(SERVER_NAME, path, str(status)).inc()
            LATENCY.labels(SERVER_NAME, path).observe(elapsed)


@app.get("/health")
async def health():
    return {"status": "ok", "server": SERVER_NAME}


@app.get("/")
async def root():
    return {"served_by": SERVER_NAME}


@app.get("/work")
def work(ms: int = Query(200, ge=0)):
    burn_ms = min(ms, MAX_WORK_MS)
    end = time.perf_counter() + burn_ms / 1000
    while time.perf_counter() < end:
        pass
    return {"served_by": SERVER_NAME, "requested_ms": ms, "burned_ms": burn_ms}


@app.get("/metrics")
async def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
