// Experiment 3: kill one worker mid-test. How many requests fail, and for how long?
// Run with LOG_FAILS=1 to print the time of every failed request.
import { hit, servedByThresholds } from './common.js';

const RATE = Number(__ENV.RATE || 10);
const DURATION = __ENV.DURATION || '2m';
const LOG_FAILS = __ENV.LOG_FAILS === '1';

export const options = {
  scenarios: {
    failover: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 30,
      maxVUs: 100,
    },
  },
  thresholds: servedByThresholds,
};

export default function () {
  hit(LOG_FAILS);
}
