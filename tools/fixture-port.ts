import { createHash } from "node:crypto";

/**
 * The port the visual tests serve the fixture on: the one `CLAWTRATE_FIXTURE_PORT` names; else 5341
 * in CI; else one of the checkout's own, from 20000 to 29999, the same at each run. Playwright takes
 * whatever answers on the port while the fixture is still built, so two checkouts on one port could
 * check each other's pages.
 */
export function fixturePort(checkout: string, env: NodeJS.ProcessEnv = process.env): number {
  if (env.CLAWTRATE_FIXTURE_PORT) return Number(env.CLAWTRATE_FIXTURE_PORT);
  if (env.CI) return 5341;
  return 20_000 + (createHash("sha256").update(checkout).digest().readUInt32BE(0) % 10_000);
}
