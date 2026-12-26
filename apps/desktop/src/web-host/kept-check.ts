// The check of a machine's kept view across a restart, for the engine's end-to-end specs only: the
// web host on its engine, given `CLAWTRATE_KEPT_CHECK` (a test profile's folder), serves the desktop
// app's machines runtime over it, with the view, this device's sessions and the machine kept in
// that folder, sealed by the stand-in below. Only this entry imports it: the desktop app seals with
// the system's secure storage, and never loads this file. `CLAWTRATE_KEPT_LINK`, a setup link, pairs
// the other machine on a first start. With `CLAWTRATE_KEPT_ROAD`, a port on loopback, each address
// elsewhere leads there, dialled as the app dials one.

import type { SecretBox } from "@clawtrate/core/node";
import type { EngineSocket } from "@clawtrate/engine-client";
import type { Transport } from "@clawtrate/machines";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { sealedMachineStore, withMachines, type MachinesRuntime } from "../host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../host/other-computer.ts";
import type { EngineHostRuntime } from "../host/runtime.ts";
import { dialSameComputer } from "../host/same-computer.ts";
import { savedViews } from "../host/saved-view.ts";

/** A stand-in for secure storage that keeps nothing secret: what it seals isn't plain text. */
const checkBox: SecretBox = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
};

/** No machine is reached over SSH here: every call is refused. */
const refused = async (): Promise<never> => {
  throw new Error("No machine is reached over SSH in this check.");
};
const noTransport: Transport = {
  run: refused,
  resolve: refused,
  known: refused,
  forward: refused,
} as unknown as Transport;

/** Dials addresses elsewhere as the app does, each one led to `port` on loopback. */
const dialBy = (port: string, dir: string) =>
  dialSameComputer({
    home: join(dir, "no-engine"),
    open: (url) => {
      const { host, pathname } = new URL(url);
      return new WebSocket(`ws://127.0.0.1:${port}${pathname}`, {
        headers: { host },
      }) as unknown as EngineSocket;
    },
  });

/** The machines runtime over `local`, everything it keeps in `dir`. */
export async function keptCheck(
  local: EngineHostRuntime,
  dir: string,
  link: string | undefined,
): Promise<MachinesRuntime> {
  // The profile's folder, as the app's data folder is there before anything is kept in it.
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const road = process.env.CLAWTRATE_KEPT_ROAD;
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(dir, "other-computer"), checkBox),
    open:
      road === undefined
        ? (url) => new WebSocket(url) as unknown as EngineSocket
        : dialBy(road, dir),
    deviceName: "Clawtrate check",
  });
  const runtime = await withMachines({
    computers,
    transport: noTransport,
    store: sealedMachineStore(join(dir, "machine"), checkBox),
    views: savedViews(join(dir, "machine-views"), checkBox),
    pkg: null,
    deviceName: "Clawtrate check",
  });
  if (link !== undefined && computers.pairings().size === 0) {
    const answer = await runtime.connect(link);
    if (answer.kind !== "connected") throw new Error(`The check couldn't pair: ${answer.kind}.`);
  }
  return runtime;
}
