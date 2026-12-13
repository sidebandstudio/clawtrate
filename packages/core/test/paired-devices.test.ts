// Paired devices are the desktop host's own commands: a session over a gateway's client, as the
// web host has, refuses each of them, before anything reaches a client.
import { describe, expect, it } from "vitest";
import { createBridgeSession } from "../src/bridge.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { NO_OTHER_COMPUTER } from "../src/other-computer.ts";

describe("Paired devices on a host without its own engine", () => {
  it("refuses the list, a rename and a remove, and asks the client for nothing", async () => {
    const asked: string[] = [];
    // Any use of the client is noted: none may happen.
    const client = new Proxy({} as ClawtrateClient, {
      get: (_target, key) => {
        asked.push(String(key));
        return () => {
          throw new Error(`client.${String(key)} was used`);
        };
      },
    });
    const session = createBridgeSession(client);
    const stamp = { gatewayId: "engine-1", target: 1, hello: 1, list: 1 };
    asked.length = 0;
    for (const command of [
      { type: "pairedDevices" },
      { type: "pairedDeviceRename", stamp, deviceId: "device-1", name: "iPad" },
      { type: "pairedDeviceRemove", stamp, deviceId: "device-1" },
    ] as const)
      await expect(session.apply(command), command.type).rejects.toThrow(NO_OTHER_COMPUTER);
    expect(asked).toEqual([]);
  });
});
