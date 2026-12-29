// The rail's task actions and arrangement through the client and the bridge:
// what reaches the gateway, at which tier, and what the state shows.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_KEY_PRINT_CHARS } from "../src/ssh-machines.ts";

describe("the rail's actions through the client", () => {
  it("F-016: the bridge keeps a section choice's write conditions and accepts legacy moves", () => {
    const command = (fields: Record<string, unknown>) => ({
      type: "changeSidebar",
      base: null,
      change: { op: "section", botId: "pip", ...fields },
    });
    for (const fields of [
      { section: "Planning" },
      { section: null },
      { section: "Planning", requireExisting: true },
      { section: null, fromSection: "Planning" },
    ])
      expect(parseBridgeCommand(command(fields))).toEqual(command(fields));
    expect(parseBridgeCommand(command({ section: null, fromSection: "  Planning  " }))).toEqual(
      command({ section: null, fromSection: "Planning" }),
    );
    for (const fields of [
      { section: "Planning", requireExisting: "yes" },
      { section: null, requireExisting: true },
      { section: null, fromSection: 5 },
      { section: null, fromSection: "  " },
    ])
      expect(() => parseBridgeCommand(command(fields))).toThrow();
  });

  it("#4227: the bridge keeps a settle's stop, and the cancel of a Connect again", () => {
    const stamp = { gatewayId: "g-1", target: 1 };
    for (const command of [
      { type: "archiveTask", key: "agent:pip:main", stop: true, stamp },
      { type: "archiveTask", key: "agent:pip:main", stop: false, stamp },
      { type: "machineConnectAgain", homeId: "home-1", cancel: true },
      { type: "machineConnectAgain", homeId: "home-1" },
    ])
      expect(parseBridgeCommand(command)).toEqual(command);
  });

  it("#5412: the bridge takes only the computer to update its engine over SSH, and needs one", () => {
    const command = { type: "machineUpdateEngine", homeId: "home-1" };
    expect(parseBridgeCommand({ ...command, command: "sh", name: "box" })).toEqual(command);
    expect(parseBridgeCommand({ ...command, stops: true })).toEqual({ ...command, stops: true });
    expect(parseBridgeCommand({ ...command, stops: "yes" })).toEqual(command);
    for (const homeId of [undefined, "x".repeat(10_000), 5])
      expect(() => parseBridgeCommand({ ...command, homeId })).toThrow();
  });

  it("#4178: the bridge takes one line of up to 60 characters as a computer's name, or none", () => {
    const command = (name: unknown) => ({ type: "otherComputerRename", homeId: "home-1", name });
    for (const name of ["Den", "x".repeat(60), null])
      expect(parseBridgeCommand(command(name))).toEqual(command(name));
    for (const name of ["", "   ", "two\nlines", "x".repeat(61), 5, undefined])
      expect(() => parseBridgeCommand(command(name))).toThrow("That name can't be used.");
  });
});

it("#7445: the bridge keeps that a Connect again makes a new key first, and only a plain yes to it", () => {
  const command = { type: "machineConnectAgain", homeId: "home-1", by: "w1" };
  expect(parseBridgeCommand({ ...command, newKey: true })).toEqual({ ...command, newKey: true });
  for (const newKey of [false, "yes", 1, null])
    expect(parseBridgeCommand({ ...command, newKey })).toEqual(command);
});

it("#5442: a yes to a new computer's key crosses the bridge as its fingerprint alone, and nothing longer or else does", () => {
  const trust = `SHA256:${"k9".repeat(21)}x`;
  for (const command of [
    { type: "machineAdd", name: "mac-mini", by: "w1", trust },
    { type: "machineConnectAgain", homeId: "home-1", by: "w1", trust },
  ]) {
    expect(parseBridgeCommand({ ...command, line: "a known-hosts line" })).toEqual(command);
    for (const wrong of ["x".repeat(MAX_KEY_PRINT_CHARS + 1), 7, null, { fingerprint: trust }])
      expect(() => parseBridgeCommand({ ...command, trust: wrong })).toThrow();
  }
});
