// The channel the RFB client reads the gateway computer's stream from: bytes that arrive before
// the client listens are its handshake's start, so they reach it, in order, once it has attached.

import { toBase64, type ClawtrateBridge } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { DesktopChannel } from "../src/work/desktop-channel.ts";

describe("the gateway computer's channel", () => {
  it("keeps what arrives before the client listens, and gives it in order", async () => {
    const reads = [
      [1, 2, 3],
      [4, 5],
    ].map((bytes) => ({ data: toBase64(new Uint8Array(bytes)) }));
    const bridge = {
      invoke: async () => reads.shift() ?? new Promise(() => {}),
      send: async () => undefined,
    } as unknown as ClawtrateBridge;
    const channel = new DesktopChannel(bridge, 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const got: number[] = [];
    // As the client attaches: it listens, and only then is ready to read.
    channel.onmessage = (event) => got.push(...new Uint8Array(event.data));
    expect(got).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(got).toEqual([1, 2, 3, 4, 5]);
    channel.close();
  });
});
