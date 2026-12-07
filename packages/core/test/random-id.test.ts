import { afterEach, describe, expect, it, vi } from "vitest";
import { randomId } from "../src/bytes.ts";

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
