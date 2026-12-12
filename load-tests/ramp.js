// Experiment 2: ramp to overload. At what request rate does each worker degrade?
import { hit, servedByThresholds } from './common.js';

const STAGE = __ENV.STAGE_DURATION || '1m';

export const options = {
  scenarios: {
    ramp: {
      executor: 'ramping-arrival-rate',
      startRate: 2,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: 200,
      stages: [
        { target: 10, duration: STAGE },
        { target: 20, duration: STAGE },
        { target: 40, duration: STAGE },
        { target: 60, duration: STAGE },
        { target: 0, duration: '30s' },
      ],
    },
  },
  thresholds: Object.assign(
    {
      // Safety stop: abort if more than half the requests are failing
      http_req_failed: [{ threshold: 'rate<0.5', abortOnFail: true, delayAbortEval: '20s' }],
      http_req_duration: ['p(95)<2000'],
    },
    servedByThresholds
  ),
};

export default function () {
  hit(false);
}
