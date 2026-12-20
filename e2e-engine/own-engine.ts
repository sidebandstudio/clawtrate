// A web host on an engine of the spec file's own, started before its first check and removed after
// its last. For checks that make many bots, tasks and runs: on the shared engine they would crowd
// the lists other specs read, such as the "@" menu, which shows the engine's bots first and 50 rows
// in all. Written to a run record of its own, so a later run can remove an interrupted run's
// engine home once the host is gone.

import { test } from "@playwright/test";
import type { RunRecord } from "../e2e/run-record.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

/** The startup link of this file's own host, once `beforeAll` has started it. */
export function ownEngine(): () => string {
  let record: RunRecord | null = null;
  let host: Awaited<ReturnType<typeof startEngineHost>> | null = null;
  test.beforeAll(async () => {
    record = engineRecord();
    host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
  });
  test.afterAll(async () => {
    if (record) await cleanUpEngine(record);
  });
  return () => {
    if (host === null) throw new Error("this file's engine has not started");
    return host.url;
  };
}
