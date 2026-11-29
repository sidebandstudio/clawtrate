// What the Computer tab leaves out without the computer plugin, and what its gateway-desktop line
// says (#1243). A gateway with the plugin keeps every row as before.

import { describe, expect, it } from "vitest";
import { afterRead, desktopLine, machineRows, withoutPlugin } from "../src/work/computer-plain.ts";

describe("rows with nothing to report (#1243)", () => {
  it("a gateway without the plugin is told by the hello or by the plugin's absence", () => {
    expect(withoutPlugin({ plugin: false }, null)).toBe(true);
    expect(withoutPlugin({ plugin: true }, { availability: "absent" })).toBe(true);
    expect(withoutPlugin({ plugin: true }, { availability: "ready" })).toBe(false);
    expect(withoutPlugin({ plugin: null }, null)).toBe(false);
    expect(withoutPlugin(undefined, null)).toBe(false);
  });

  it("F-147: with the plugin, every row shows as before, Not reported included", () => {
    expect(
      machineRows({ withoutPlugin: false, target: null, setting: { host: null }, browser: null }),
    ).toEqual({ target: true, setting: true, browser: true });
    expect(
      machineRows({ withoutPlugin: false, target: null, setting: null, browser: null }).setting,
    ).toBe(false);
  });

  it("F-147: without the plugin, a row with nothing to report is left out", () => {
    expect(
      machineRows({ withoutPlugin: true, target: null, setting: { host: null }, browser: null }),
    ).toEqual({ target: false, setting: false, browser: false });
    // An approval that named no machine is nothing to report either.
    expect(
      machineRows({
        withoutPlugin: true,
        target: { host: null, nodeId: null },
        setting: null,
        browser: null,
      }).target,
    ).toBe(false);
  });

  it("F-147: without the plugin, what the gateway does report stays", () => {
    expect(
      machineRows({
        withoutPlugin: true,
        target: { host: "gateway", nodeId: null },
        setting: { host: "auto" },
        browser: "The gateway's machine",
      }),
    ).toEqual({ target: true, setting: true, browser: true });
    expect(
      machineRows({
        withoutPlugin: true,
        target: { host: null, nodeId: "media-box" },
        setting: { host: "node" },
        browser: null,
      }),
    ).toEqual({ target: true, setting: true, browser: false });
  });
});

describe("the gateway's desktop (F-150, #1243)", () => {
  it("an idle desktop, not prepared and with no reason, says nothing", () => {
    expect(desktopLine({ available: false, error: null }, null)).toBeNull();
    expect(desktopLine({ available: true, error: null }, null)).toBeNull();
    expect(desktopLine(null, null)).toBeNull();
  });

  it("an unavailable desktop with a reason says so, the reason scrubbed behind the i", () => {
    expect(
      desktopLine(
        { available: false, error: "COMPUTER_HOST_BUSY: The desktop is busy. Run x." },
        null,
      ),
    ).toEqual({ kind: "unavailable", detail: "The desktop is busy." });
  });

  it("after a failed prepare: says what it found, once, until the tab is next opened", () => {
    const failed = afterRead(null, { available: false, error: "The display didn't start." }, true);
    expect(failed).toEqual({ reason: "The display didn't start." });
    expect(desktopLine({ available: false, error: null }, failed)).toEqual({
      kind: "prepare-failed",
      detail: "The display didn't start.",
    });
    // A later plain read, with the reason gone, keeps what the prepare found.
    expect(afterRead(failed, { available: false, error: null }, false)).toBe(failed);
    // The desktop becoming available ends it.
    expect(afterRead(failed, { available: true, error: null }, false)).toBeNull();
    // A prepare that worked says nothing.
    expect(afterRead(null, { available: true, error: null }, true)).toBeNull();
    // A failed prepare with no reason still says it failed, with no "i".
    expect(desktopLine(null, { reason: null })).toEqual({ kind: "prepare-failed", detail: null });
  });
});
