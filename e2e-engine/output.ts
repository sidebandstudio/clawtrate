import { randomBytes } from "node:crypto";

// Playwright clears output before global setup can claim the run id. Each runner picks
// a fresh suffix, even if it inherited a worker's environment. Only a worker connected
// to the runner over IPC needs the suffix again when it loads the config.
export function engineOutputDir({ env, connected }: Pick<NodeJS.Process, "env" | "connected">) {
  const run = (env.CLAWTRATE_E2E_RUN ??= randomBytes(4).toString("hex"));
  if (!/^[0-9a-f]{8}$/.test(run))
    throw new Error("CLAWTRATE_E2E_RUN must be 8 lowercase hex digits");

  if (!connected || env.TEST_WORKER_INDEX === undefined)
    env.CLAWTRATE_E2E_OUTPUT_ID = randomBytes(12).toString("hex");
  const outputId = env.CLAWTRATE_E2E_OUTPUT_ID;
  if (!outputId || !/^[0-9a-f]{24}$/.test(outputId))
    throw new Error("CLAWTRATE_E2E_OUTPUT_ID must be 24 lowercase hex digits");

  return `test-results/engine-${run}-${outputId}`;
}
