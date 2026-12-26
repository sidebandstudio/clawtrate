// Vitest runs this in its worker before each test file. check.ts runs Vitest once more only when
// no worker got this far (#1816).
import { writeFileSync } from "node:fs";

const started = process.env.CLAWTRATE_IOS_STARTED;
if (started) writeFileSync(started, "");
