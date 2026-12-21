// The web host's close ends every connection to it, even one a browser opened and never sent a
// request on (a spare it keeps for the next request): until that is closed, the server never says
// it has closed, and whatever waits on the close waits with it.
import { createStore, initialState } from "@clawtrate/core";
import { createEngineSession, type EngineClient } from "@clawtrate/engine-client";
import { writeFileSync } from "node:fs";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startWebHost, type WebHostOptions } from "../src/web-host/server.ts";

/** Whether `promise` settles within `ms`. */
const within = (promise: Promise<unknown>, ms: number) =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((done) => setTimeout(() => done(false), ms)),
  ]);

it("closes with a connection open that never sent a request, and ends that connection", async () => {
  const staticDir = tempDir("clawtrate-static-");
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate</title>");
  const store = createStore(initialState);
  const runtime: WebHostOptions["runtime"] = {
    client: {
      store,
      get state() {
        return store.get();
      },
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
    accessToken: "test-access-token",
  });
  await new Promise((listening) => host.server.once("listening", listening));
  const { port } = host.server.address() as AddressInfo;
  const taken = new Promise((accepted) => host.server.once("connection", accepted));
  const spare = connect(port, "127.0.0.1");
  try {
    // The host has taken the connection, and nothing has come on it.
    await taken;
    const ended = new Promise((closed) => spare.once("close", closed));

    expect(await within(host.close(), 2_000)).toBe(true);
    expect(await within(ended, 2_000)).toBe(true);
  } finally {
    spare.destroy();
  }
});
