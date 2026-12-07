// Screenshot a compiled site at time t, through the same code path QA uses.
import { screenshotAt } from '../pipeline/qa.mjs';
await screenshotAt(process.argv[2], +process.argv[3], process.argv[4]);
