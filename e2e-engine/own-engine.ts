// A web host on an engine of the spec file's own, started before its first check and removed after
// its last. For checks that make many bots, tasks and runs: on the shared engine they would crowd
// the lists other specs read, such as the "@" menu, which shows the engine's bots first and 50 rows
// in all. Written to a run record of its own, so after a killed run the next run stops the host
// and removes its engine's home.

import { test } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { stopChild } from "../e2e/global-setup.ts";
import type { RunRecord } from "../e2e/run-record.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

/** The startup link of this file's own host, once `beforeAll` has started it. */
export function ownEngine(): () => string {
  let record: RunRecord | null = null;
  let host: { child: ChildProcess; url: string } | null = null;
  test.beforeAll(async () => {
    record = engineRecord();
    host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
  });
  test.afterAll(async () => {
    if (host) await stopChild(host.child);
    if (record) cleanUpEngine(record);
  });
  return () => {
    if (host === null) throw new Error("this file's engine has not started");
    return host.url;
  };
}
