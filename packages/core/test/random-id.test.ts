import { afterEach, describe, expect, it, vi } from "vitest";
import { newSendId, randomId, sendAgainId, sendAgainPrefix } from "../src/bytes.ts";

describe("randomId", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes a version 4 UUID from getRandomValues on a page without randomUUID", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(0xff),
    });
    expect(randomId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) });
    expect(randomId()).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("refuses rather than fall back to Math.random when there is no crypto", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() => randomId()).toThrow();
  });
});

describe("#6310: the id a message goes again under", () => {
  // What the engine takes as a send's id and can settle (`isMessageSendId`).
  const SEND_ID = /^message-send:[0-9a-f]{32}$/;

  it("#6310: is a send's id, the same for the same message and attempt, and no other's", () => {
    expect(newSendId()).toMatch(SEND_ID);
    for (const attempt of [1, 2, 4]) expect(sendAgainId("m1", attempt)).toMatch(SEND_ID);
    expect(sendAgainId("m1", 1)).toBe(sendAgainId("m1", 1));
    const ids = [sendAgainId("m1", 1), sendAgainId("m1", 2), sendAgainId("m2", 1)];
    expect(new Set(ids).size).toBe(3);
    expect(sendAgainId("m1", 2).startsWith(sendAgainPrefix("m1"))).toBe(true);
    expect(sendAgainId("m2", 1).startsWith(sendAgainPrefix("m1"))).toBe(false);
  });

  it("#6310: past the counted attempts is one of its own, still known as that message again", () => {
    const [first, second] = [sendAgainId("m1"), sendAgainId("m1")];
    expect(first).toMatch(SEND_ID);
    expect(second).not.toBe(first);
    expect(first.startsWith(sendAgainPrefix("m1"))).toBe(true);
  });
});
