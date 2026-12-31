// The app as it is on a Windows PC, for the tests of what it does with a machine there: a real host
// and a real engine in this process, dialled by a stream each time, over a made-up transport.
import type { ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import type { EngineClock, EngineSocket } from "@clawtrate/engine-client";
import type { Transport } from "@clawtrate/machines";
import { join } from "node:path";
import { expect, onTestFinished } from "vitest";
import { WebSocket } from "ws";

import { tempDir } from "../../../../test/temp-dir.ts";
import { keyedSocket } from "../../src/host/key-way.ts";
import { sealedMachineStore, withMachines, type MachineStore } from "../../src/host/machines.ts";
import { withOtherComputer } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { agents, boxTransport, engineBox, PKG, seedBox, until, type Say } from "./engine-box.ts";

const plainBox: SecretBox = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8"),
  decrypt: async (data) => Buffer.from(data).toString("utf8"),
};

/** The app on a Windows PC, and a computer with one bot, Ada, that it can reach. */
export async function pc(
  say: Say = {},
  more: {
    joinWaitMs?: number;
    store?: { path: string; box: SecretBox; cancelled?: MachineStore["cancelled"] };
    remote?: Awaited<ReturnType<typeof engineBox>>;
    forward?: Transport["forward"];
    /** Dials an engine through a forward's socket (`throughSocket`). */
    open?: Parameters<typeof withMachines>[0]["open"];
    /** How that computer's engine is started. */
    boxed?: Parameters<typeof engineBox>[0];
    /** The time its clients for that computer go by. */
    clock?: EngineClock;
  } = {},
) {
  const box = more.remote ?? (await engineBox(more.boxed));
  if (!more.remote) await seedBox(box.owner);
  const fake = boxTransport(box, { streams: true, key: box.owner.engineKey!, ...say });
  const { path, box: seal } = more.store ?? {
    path: join(tempDir("kept-"), "machine"),
    box: plainBox,
  };
  const store = sealedMachineStore(path, seal);
  if (more.store?.cancelled) store.cancelled = more.store.cancelled;
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("pc-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const runtime = await withMachines({
    computers: await withOtherComputer({
      local,
      store: { load: async () => null, save: async () => true },
      // The computer isn't this one: nothing answers here at the port its engine has there.
      open: (_url, _asks, key) =>
        keyedSocket(new WebSocket("ws://127.0.0.1:1/key") as unknown as EngineSocket, key ?? ""),
      deviceName: "Study PC",
    }),
    transport: more.forward ? { ...fake.transport, forward: more.forward } : fake.transport,
    store,
    pkg: PKG,
    deviceName: "Study PC",
    revokeWaitMs: 2_000,
    retryFirstMs: 20,
    quietRetryMs: 50,
    ...(more.joinWaitMs !== undefined && { joinWaitMs: more.joinWaitMs }),
    ...(more.open && { open: more.open }),
    ...(more.clock && { clock: more.clock }),
  });
  onTestFinished(() => runtime.close());
  const shows = <T>(pick: (state: ClawtrateState) => T | undefined | false) =>
    until(runtime.client.store, pick);
  return {
    box,
    fake,
    runtime,
    shows,
    kept: () => sealedMachineStore(path, seal).load(),
    /** Presses, and how that run ends. */
    async run(press: () => unknown) {
      const before = runtime.client.state.connection.machine?.run;
      press();
      return shows(({ connection: { machine } }) => {
        const run = machine?.run;
        return run != null && run !== before && run.status !== "running" && run;
      });
    },
    connected: () =>
      shows(
        (state) =>
          state.connection.status === "connected" &&
          state.connection.machine?.kept?.current === true &&
          state.bots.some((bot) => bot.name === "Ada"),
      ),
    waiting: () => shows((state) => state.connection.machine?.check?.state === "waiting"),
  };
}

/** The same, with that computer added and in use. */
export async function added(say?: Say, more?: Parameters<typeof pc>[1]) {
  const made = await pc(say, more);
  expect((await made.run(() => made.runtime.add("box"))).status).toBe("done");
  await made.connected();
  return made;
}
