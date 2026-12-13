// Settings › Machines › a machine › Paired devices: what each outcome of a press says, the name
// rule the window checks before sending, and where the group is drawn. The presses themselves are
// driven in a browser (visual/paired-devices.visual.spec.ts). Every name is made up.
import {
  initialState,
  isDeviceName,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { isDeviceName as engineTakes } from "../../engine/src/wire/frames.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { MachinePage, machinesOf } from "../src/setup/MachinesSection.tsx";
import { outcomeNote } from "../src/setup/PairedDevices.tsx";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("what a press's outcome says", () => {
  const say = (...args: Parameters<typeof outcomeNote>) => outcomeNote(...args);

  it("nothing once done: the announcer says Removed or Renamed", () => {
    expect(say({ kind: "done" }, "remove", "iPhone", "homelab")).toBeNull();
    expect(say({ kind: "done" }, "rename", "iPhone", "homelab")).toBeNull();
  });

  it("stale: nothing was sent, and the list is the one now", () => {
    expect(say({ kind: "stale" }, "remove", "iPhone", "homelab")).toEqual({
      text: "The list changed before this went through, so nothing was sent. Here is the list now.",
      alert: false,
    });
  });

  it("refused: why, by its kind, and that nothing changed", () => {
    const refused = (
      reason: "gone" | "name" | "not-allowed" | "other",
      action: "remove" | "rename",
    ) => say({ kind: "failed", reason }, action, "iPhone", "homelab")?.text;
    expect(refused("gone", "remove")).toBe("iPhone isn't paired with homelab any more.");
    expect(refused("name", "rename")).toBe(
      "That name can't be used. Use one line of up to 60 characters.",
    );
    expect(refused("not-allowed", "remove")).toBe(
      "This device can't change paired devices on homelab. Nothing changed.",
    );
    expect(refused("other", "remove")).toBe("Clawtrate couldn't remove iPhone. Nothing changed.");
    expect(refused("other", "rename")).toBe("Clawtrate couldn't rename iPhone. Nothing changed.");
  });

  it("unknown: never Removed or Renamed; the list read again, or that it couldn't be either", () => {
    expect(say({ kind: "unknown" }, "remove", "iPhone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was removed. Here is the list now.",
    );
    expect(say({ kind: "unknown" }, "rename", "iPhone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was renamed. Here is the list now.",
    );
    expect(say({ kind: "unknown" }, "remove", "iPhone", "homelab", "failed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was removed, and couldn't read the list again.",
    );
    for (const again of ["listed", "failed"] as const) {
      const text = say({ kind: "unknown" }, "remove", "iPhone", "homelab", again)!.text;
      expect(text).not.toMatch(/^Removed|^Renamed/);
    }
  });
});

describe("a device's name, as the window checks it before sending", () => {
  it("is the engine's own rule", () => {
    for (const name of [
      "iPhone",
      "Sam's iPad",
      "  spaced  ",
      "x".repeat(60),
      "x".repeat(61),
      "",
      "   ",
      "two\nlines",
      "tab\there",
      "​",
      "👩‍💻 desk",
      "é".repeat(60),
    ])
      expect(isDeviceName(name), JSON.stringify(name)).toBe(engineTakes(name));
  });
});

describe("where Paired devices is drawn", () => {
  const base: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    gatewayUrl: "ws://127.0.0.1:1/ws",
    gatewayId: "gw",
    connectedAt: 100,
    canWrite: true,
    canAdmin: true,
    engine: true,
    computer: "this Mac",
  };
  const onBox = (change: Partial<ConnectionState> = {}): ConnectionState => ({
    ...base,
    computer: "homelab",
    otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
    machine: { kept: { name: "homelab", current: true, revoked: false, removal: null }, run: null },
    ...change,
  });
  const reads: string[] = [];
  function page(connection: ConnectionState) {
    const bridge = {
      info: { kind: "desktop", version: "1.0.0" } as HostInfo,
      getState: () => ({ ...initialState, connection }),
      subscribe: () => () => {},
      send: () => new Promise(() => {}),
      invoke: (command: { type: string }) => {
        reads.push(command.type);
        return new Promise(() => {});
      },
    } as unknown as ClawtrateBridge;
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(MachinePage, {
          machine: machinesOf(connection, [])[0]!,
          connection,
          here: "this Mac",
          hereState: null,
          other: connection.otherComputer ?? null,
          onDetails: null,
          onRemove: () => {},
          onClose: () => {},
        }),
      }),
    ).replaceAll("&#x27;", "'");
  }

  it("on the machine in use while it is connected, after its phones", () => {
    for (const connection of [base, onBox()]) {
      const html = page(connection);
      expect(html).toContain('data-testid="paired-devices"');
      expect(html.indexOf("Phones and other apps")).toBeLessThan(html.indexOf("Paired devices"));
    }
  });

  it("not while the machine in use isn't connected", () => {
    expect(page(onBox({ status: "reconnecting" }))).not.toContain("Paired devices");
  });

  it("without manage there: says where it can be done, with nothing to press", () => {
    const html = page(onBox({ canAdmin: false }));
    expect(html).toContain('data-testid="paired-devices-not-allowed"');
    expect(html).toContain(
      "Paired devices can be seen and removed from a device with full access to homelab.",
    );
    expect(html).not.toContain('data-testid="device-remove"');
    expect(html).not.toContain('data-testid="device-rename"');
  });
});
