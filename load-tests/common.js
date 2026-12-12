import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

export const TARGET = __ENV.TARGET || 'http://localhost';

// Counts responses per worker, using the X-Served-By header set by the app
const servedBy = new Counter('served_by_total');

// Share of requests that burn CPU (GET /work). Default 20%, override with WORK_SHARE=0.5
const WORK_SHARE = Number(__ENV.WORK_SHARE || 0.2);

// Request mix: fast requests plus CPU-burning requests of 20 to 100 ms
export function hit(logFails) {
  const roll = Math.random();
  let url;
  let name;
  if (roll >= WORK_SHARE) {
    url = `${TARGET}/`;
    name = 'GET /';
  } else {
    const ms = 20 + Math.floor(Math.random() * 81);
    url = `${TARGET}/work?ms=${ms}`;
    name = 'GET /work';
  }

  const res = http.get(url, { tags: { name: name }, timeout: '5s' });
  const server = res.headers['X-Served-By'] || 'none';
  servedBy.add(1, { server: server });

  const ok = check(res, { 'status is 200': (r) => r.status === 200 });
  if (!ok && logFails) {
    console.warn(`${new Date().toISOString()} FAIL status=${res.status} server=${server}`);
  }
  return res;
}

// Forces the per-worker counters to appear in the end-of-test summary
export const servedByThresholds = {
  'served_by_total{server:worker-oracle1}': ['count>=0'],
  'served_by_total{server:worker-oracle2}': ['count>=0'],
};
