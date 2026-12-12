// Experiment 2b: push past the first ramp to find where the workers degrade.
// Climbs to 180 requests/s and stops by itself if the system is clearly failing.
// Use WORK_SHARE=0.5 to make half the requests CPU-heavy.
import { hit, servedByThresholds } from './common.js';

const STAGE = __ENV.STAGE_DURATION || '1m';

export const options = {
  scenarios: {
    ramp_hard: {
      executor: 'ramping-arrival-rate',
      startRate: 20,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 600,
      stages: [
        { target: 60, duration: STAGE },
        { target: 100, duration: STAGE },
        { target: 140, duration: STAGE },
        { target: 180, duration: STAGE },
        { target: 0, duration: '30s' },
      ],
    },
  },
  thresholds: Object.assign(
    {
      // Safety stops: abort if over a third of requests fail or p95 passes 5 seconds
      http_req_failed: [{ threshold: 'rate<0.33', abortOnFail: true, delayAbortEval: '20s' }],
      http_req_duration: [{ threshold: 'p(95)<5000', abortOnFail: true, delayAbortEval: '30s' }],
    },
    servedByThresholds
  ),
};

export default function () {
  hit(false);
}
