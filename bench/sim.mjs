// npm run sim [-- seconds seed seed …]: the expert driver in the empty city, fast-forwarded
// (src/sim/harness.js). Defaults: ten simulated minutes on seeds 1–5 and 2026, the M2 exit run.
import { runExpert, formatRun } from '../src/sim/harness.js';

const [secArg, ...seedArgs] = process.argv.slice(2);
const seconds = Number(secArg) || 600;
const seeds = seedArgs.length ? seedArgs.map(Number) : [1, 2, 3, 4, 5, 2026];
let worst = 0;
for (const seed of seeds) {
  const r = runExpert({ seed, seconds });
  worst = Math.max(worst, r.lateral.max);
  console.log(formatRun(r));
}
console.log(`worst lateral error ${worst.toFixed(3)} m (limit 0.6 m): ${worst < 0.6 ? 'pass' : 'FAIL'}`);
process.exit(worst < 0.6 ? 0 : 1);
