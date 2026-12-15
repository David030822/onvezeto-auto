// npm run sim [-- [empty] [seconds] [seed …]]: fast-forwarded runs with no rendering
// (src/sim/harness.js).
//   npm run sim                 the M3 exit run: the full city (lights, 30 cars, parked cars,
//                               50 pedestrians, the ego expert), 30 simulated minutes on seeds 1–5
//                               and 2026. Passes with no gridlock and the expert at 0 collisions
//                               and 0 red-light runs.
//   npm run sim -- empty        the M2 exit run: the expert alone in the empty city, 10 minutes,
//                               lateral error under 0.6 m.
//   npm run sim -- 60 7         60 s on seed 7 (also after `empty`).
//   npm run sim -- bikes        the M3 run with 8 cyclists among the cars (M7.3).
import { runExpert, formatRun, runCity, formatCityRun } from '../src/sim/harness.js';

const args = process.argv.slice(2);
const empty = args[0] === 'empty';
if (empty) args.shift();
// npm run sim -- bikes [seconds] [seed …]: the same with 8 cyclists (M7.3, #126).
const bikes = args[0] === 'bikes' ? (args.shift(), 8) : 0;
const [secArg, ...seedArgs] = args;
const seconds = Number(secArg) || (empty ? 600 : 1800);
const seeds = seedArgs.length ? seedArgs.map(Number) : [1, 2, 3, 4, 5, 2026];

if (empty) {
  let worst = 0;
  for (const seed of seeds) {
    const r = runExpert({ seed, seconds });
    worst = Math.max(worst, r.lateral.max);
    console.log(formatRun(r));
  }
  console.log(`worst lateral error ${worst.toFixed(3)} m (limit 0.6 m): ${worst < 0.6 ? 'pass' : 'FAIL'}`);
  process.exit(worst < 0.6 ? 0 : 1);
}

let ok = true;
for (const seed of seeds) {
  const r = await runCity({ seed, seconds, bikes });
  console.log(formatCityRun(r));
  if (r.gridlock || r.ego.collisions || r.ego.redRuns) ok = false;
}
console.log(`no gridlock, expert at 0 collisions and 0 red-light runs on every seed: ${ok ? 'pass' : 'FAIL'}`);
process.exit(ok ? 0 : 1);
