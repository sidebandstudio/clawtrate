// A web host with a stub client, run as a child process so a test can see
// whether hostile requests crash it. Prints its port once listening.

import { createStore, initialState } from "@clawtrate/core";
import { createEngineSession, type EngineClient } from "@clawtrate/engine-client";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { startWebHost, type WebHostOptions } from "../../src/web-host/server.ts";

// The test makes the folder and removes it: a host it stops leaves nothing behind.
const staticDir = process.env.STUB_STATIC_DIR!;
writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate</title>");
const store = createStore(initialState);
const runtime: WebHostOptions["runtime"] = {
  client: {
    store,
    get state() {
      return store.get();
    },
    // Viewers may open and close tasks; the stub keeps nothing for them.
    follow: () => {},
    unfollow: () => {},
  } as unknown as WebHostOptions["runtime"]["client"],
  info: { kind: "web", version: "test", devGateway: null },
  policy: {},
  session: (policy) => createEngineSession(runtime.client as unknown as EngineClient, policy),
};
const host = startWebHost({
  runtime,
  staticDir,
  host: "127.0.0.1",
  port: 0,
  accessToken: process.env.STUB_ACCESS_TOKEN ?? "stub-token",
});
host.server.once("listening", () => {
  console.log(`PORT ${(host.server.address() as AddressInfo).port}`);
});
process.on("SIGTERM", () => void host.close().then(() => process.exit(0)));
