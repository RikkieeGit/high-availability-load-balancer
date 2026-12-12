// Experiment 1: steady load. Does traffic split evenly?
import { hit, servedByThresholds } from './common.js';

const RATE = Number(__ENV.RATE || 5);
const DURATION = __ENV.DURATION || '2m';

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
  thresholds: Object.assign(
    {
      http_req_failed: ['rate<0.01'],
      http_req_duration: ['p(95)<1000'],
    },
    servedByThresholds
  ),
};

export default function () {
  hit(false);
}
