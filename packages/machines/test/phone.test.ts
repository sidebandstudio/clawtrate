import { describe, expect, it } from "vitest";
import { TUNNEL_PORTS } from "../../engine/src/tunnel/tunnel.ts";
import { PHONE_HOST_PATTERN, PHONE_PORTS } from "../src/keep.ts";
import { tailnetName } from "./fixtures.ts";

describe("the phone's address", () => {
  it("is a Tailscale name: two lower-case labels before its domain", () => {
    for (const ok of [
      tailnetName("box", "tail1234"),
      tailnetName("a", "b"),
      tailnetName("my-mac-2", "tail-x9"),
      tailnetName("x".repeat(63), "y"),
    ]) {
      expect(PHONE_HOST_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of [
      tailnetName("tail1234"),
      tailnetName("a", "b", "c"),
      tailnetName("Box", "tail1234"),
      tailnetName("-box", "tail1234"),
      tailnetName("box-", "tail1234"),
      tailnetName("x".repeat(64), "y"),
      tailnetName("bo_x", "tail1234"),
      `${tailnetName("box", "tail1234")}.`,
      `${tailnetName("box", "tail1234")}.example`,
      `box.tail1234.${["evilts", "net"].join(".")}`,
      `box.tail1234x${["ts", "net"].join(".")}`,
      "localhost",
      ["192", "0", "2", "1"].join("."),
      "[::1]",
      "router.home.example",
      "",
    ]) {
      expect(PHONE_HOST_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it("is on one of the engine's own tunnel ports", () => {
    expect(PHONE_PORTS).toEqual([...TUNNEL_PORTS]);
  });
});
