import type { SecretBox } from "@clawtrate/core/node";
import type { EngineSocket } from "@clawtrate/engine-client";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { cancelledDevices } from "../src/host/cancelled-devices.ts";

describe.runIf(process.platform === "win32")("pending device removals on Windows", () => {
  it("#6058: a sealed removal replaces the old file and a restart deletes it once the device is gone", async () => {
    const dir = tempDir("pending-");
    const box: SecretBox = {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text).map((byte) => byte ^ 0x5a),
      decrypt: async (bytes) =>
        Buffer.from(bytes)
          .map((byte) => byte ^ 0x5a)
          .toString(),
    };
    const start = () => cancelledDevices(join(dir, "machine"), box);
    const queue = start();
    const key = "A".repeat(43);
    const save = async (token: string) => {
      const slot = queue.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      slot.remember({ engineId: "study", deviceId: "desk", key, token });
      await queue.flush();
    };
    await save("stand-in-first");
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    const file = join(dir, names[0]!);
    const first = await readFile(file);
    await save("stand-in-next");
    expect(await readdir(dir)).toEqual(names);
    const next = await readFile(file);
    expect(next).not.toEqual(first);
    expect(next.toString()).not.toContain("stand-in-next");

    const sent: string[] = [];
    const dial = () => {
      const socket: EngineSocket = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send(data) {
          sent.push(JSON.parse(data).credential);
          this.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "revoked" }) } as never);
        },
        close() {},
      };
      queueMicrotask(() => socket.onopen?.(undefined as never));
      return socket;
    };
    await start().retry("study", dial, 1000, AbortSignal.timeout(5000), key);
    expect(sent).toEqual(["stand-in-next"]);
    expect(await readdir(dir)).toEqual([]);
  });
});
