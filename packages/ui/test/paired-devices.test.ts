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
import { fullDate } from "../src/format.ts";
import { outcomeNote, pairedDetails } from "../src/setup/PairedDevices.tsx";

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
      text: "Nothing was sent. Check the list before trying again.",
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
      "This device doesn't have permission to rename or remove paired devices on homelab. Nothing changed.",
    );
    expect(refused("other", "remove")).toBe("Clawtrate couldn't remove iPhone. Nothing changed.");
    expect(refused("other", "rename")).toBe("Clawtrate couldn't rename iPhone. Nothing changed.");
  });

  it("unknown: never Removed or Renamed, nor Nothing changed; and when the list read again failed", () => {
    expect(say({ kind: "unknown" }, "remove", "iPhone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was removed.",
    );
    expect(say({ kind: "unknown" }, "rename", "iPhone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was renamed.",
    );
    expect(say({ kind: "unknown" }, "remove", "iPhone", "homelab", "failed")?.text).toBe(
      "Clawtrate couldn't confirm whether iPhone was removed, and couldn't read the list again.",
    );
    for (const again of ["listed", "failed"] as const) {
      const text = say({ kind: "unknown" }, "remove", "iPhone", "homelab", again)!.text;
      expect(text).not.toMatch(/^Removed|^Renamed|Nothing changed|Here is the list/);
    }
  });

  it("#4146: a device not marked, or still marked, says so, and an outcome not known never claims either", () => {
    const refused = { kind: "failed", reason: "other" } as const;
    expect(say(refused, "mark", "Phone", "homelab")?.text).toBe(
      "Clawtrate couldn't mark Phone as yours. Nothing changed.",
    );
    expect(say(refused, "unmark", "Phone", "homelab")?.text).toBe(
      "Phone is still marked as yours. Clawtrate couldn't change it.",
    );
    expect(say({ kind: "unknown" }, "mark", "Phone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether Phone is marked as yours.",
    );
    expect(say({ kind: "unknown" }, "unmark", "Phone", "homelab", "listed")?.text).toBe(
      "Clawtrate couldn't confirm whether Phone is still marked as yours.",
    );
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
    canOperate: true,
    canManage: true,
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
          onConnectAgain: () => {},
          onInstall: () => {},
          onTurnedAway: () => {},
          onGone: () => {},
          onClose: () => {},
          phoneAsk: 0,
          onPhoneAsked: () => {},
        }),
      }),
    ).replaceAll("&#x27;", "'");
  }

  it("on the machine in use while it is connected, after its phones", () => {
    for (const connection of [base, onBox()]) {
      const html = page(connection);
      expect(html).toContain('data-testid="paired-devices"');
      expect(html.indexOf("Phones and other computers")).toBeLessThan(
        html.indexOf("Paired devices"),
      );
    }
  });

  it("not while the machine in use isn't connected", () => {
    expect(page(onBox({ status: "reconnecting" }))).not.toContain("Paired devices");
  });

  it("without manage there: says where it can be done, with nothing to press", () => {
    const html = page(onBox({ canManage: false }));
    expect(html).toContain('data-testid="paired-devices-not-allowed"');
    expect(html).toContain(
      "This device doesn't have permission to view, rename or remove paired devices on homelab.",
    );
    expect(html).not.toContain('data-testid="device-remove"');
    expect(html).not.toContain('data-testid="device-rename"');
  });
});

describe("devices of the same name told apart", () => {
  const at = Date.UTC(2026, 0, 1, 12, 11, 10);
  const device = (id: string, name: string, createdAt: number) => ({
    id,
    name,
    createdAt,
    lastSeenAt: createdAt,
    connected: false,
  });
  /** "Jan 1, 12:11:10 PM", as the row says a pairing to the second. */
  const seconds = (when: number) =>
    new Date(when).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });

  it("by when each joined, to the minute when the minutes differ", () => {
    const details = pairedDetails([
      device("a-1111", "iPhone", at),
      device("b-2222", "iPhone", at + 3 * 86_400_000),
      device("c-3333", "iPad", at),
    ]);
    expect(details.get("a-1111")).toBe(`Joined ${fullDate(at)}`);
    expect(details.get("b-2222")).toBe(`Joined ${fullDate(at + 3 * 86_400_000)}`);
    // A name of its own needs nothing.
    expect(details.has("c-3333")).toBe(false);
  });

  it("to the second when two paired in the same minute, 23 seconds apart", () => {
    const later = at + 23_000;
    expect(fullDate(at)).toBe(fullDate(later));
    const details = pairedDetails([
      device("a-1111", "iPhone", at),
      device("b-2222", "iPhone", later),
    ]);
    expect(details.get("a-1111")).toBe(`Joined ${seconds(at)}`);
    expect(details.get("b-2222")).toBe(`Joined ${seconds(later)}`);
    expect(details.get("a-1111")).not.toBe(details.get("b-2222"));
  });

  it("with the end of the id for a tie at the second, and never the whole id", () => {
    const details = pairedDetails([
      device("device-a1f3", "iPhone", at),
      device("device-9c2e", "iPhone", at + 400),
    ]);
    expect(details.get("device-a1f3")).toBe(`Joined ${seconds(at)} · ID ending a1f3`);
    expect(details.get("device-9c2e")).toBe(`Joined ${seconds(at)} · ID ending 9c2e`);
    for (const detail of details.values()) expect(detail).not.toContain("device-");
  });
});
