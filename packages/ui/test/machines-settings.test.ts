// Settings › Machines on the engine: a machine's state row follows its connection, for this Mac, a
// machine added over SSH and a computer added with a setup code; and a failed removal says what
// the frame says for its `at`. Every name is made up.
import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type FoundMachine,
  type HostInfo,
  type MachineResult,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { removeFailed } from "../src/setup/machine-words.ts";
import { MachinePage, machinesOf, type Machine } from "../src/setup/MachinesSection.tsx";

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

const base: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  serverVersion: "1.0.0",
  canWrite: true,
  canAdmin: true,
  engine: true,
  computer: "this Mac",
};
const ENDED = {
  status: "error" as const,
  error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
};

/** The app on the machine added over SSH, as the host shows it. */
const onBox = (change: Partial<ConnectionState> = {}, revoked = false): ConnectionState => ({
  ...base,
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked, removal: null }, run: null },
  ...change,
});
/** The app on a computer added with a setup code. */
const onCode = (change: Partial<ConnectionState> = {}): ConnectionState => ({
  ...base,
  computer: "studio",
  otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
  ...change,
});

const machine = (connection: ConnectionState, found: FoundMachine[] = []) =>
  machinesOf(connection, found)[0]!;

/** A machine's page, as drawn. */
function page(connection: ConnectionState, shown: Machine = machine(connection)) {
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => ({ ...initialState, connection }),
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(MachinePage, {
        machine: shown,
        connection,
        here: "this Mac",
        hereState: null,
        other: shown.kind === "here" ? null : (connection.otherComputer ?? null),
        onDetails: null,
        onRemove: () => {},
        onClose: () => {},
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

describe("a machine's state row", () => {
  it("this Mac: where its bots work, and no Remove", () => {
    const html = page(base);
    expect(html).toContain("Bots work while this Mac is on.");
    expect(html).not.toContain("Remove");
  });

  it("over SSH: connected over SSH or Tailscale, can't reach it with Try now, not connected with Connect again", () => {
    expect(page(onBox())).toContain("Connected · over SSH");
    const tailnet: FoundMachine = {
      name: "homelab",
      from: ["ssh", "tailscale"],
      windows: false,
      online: null,
    };
    expect(page(onBox(), machine(onBox(), [tailnet]))).toContain("Connected · over Tailscale");

    const trying = page(onBox({ status: "reconnecting" }));
    expect(trying).toContain("Can't reach homelab<");
    expect(trying).toContain("Clawtrate keeps trying. Your bots keep running there.");
    expect(trying).toContain(">Try now<");
    expect(trying).not.toContain("Connected ·");

    // Let go there, by the engine's error or the host's word.
    for (const ended of [page(onBox(ENDED)), page(onBox({ status: "reconnecting" }, true))]) {
      expect(ended).toContain("This Mac is no longer connected to homelab");
      expect(ended).toContain("It was removed there, or went unused for 30 days.<");
      expect(ended).not.toContain("setup code");
      expect(ended).toContain(">Connect again<");
    }
    expect(page(onBox())).toContain(">Remove Clawtrate from homelab…<");

    // Kept, but not the one in use: nothing is known of its connection.
    const kept = machinesOf(
      {
        ...base,
        machine: {
          kept: { name: "homelab", current: false, revoked: false, removal: null },
          run: null,
        },
      },
      [],
    )[1]!;
    const idle = page(base, kept);
    expect(idle).toContain(">Not in use<");
    expect(idle).not.toContain("settings-card-dot");
  });

  it("with a setup code: connected with a setup code, can't reach it, not connected with Paste a setup code", () => {
    expect(page(onCode())).toContain("Connected · with a setup code");
    expect(page(onCode({ status: "reconnecting" }))).toContain(">Try now<");
    const ended = page(onCode(ENDED));
    expect(ended).toContain("This Mac is no longer connected to studio");
    expect(ended).toContain(
      "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
    );
    expect(ended).toContain(">Paste a setup code<");
    expect(page(onCode())).toContain(">Remove studio from this Mac…<");
  });

  it("lists where the bots live first, and the others with Switch", () => {
    expect(machinesOf(onBox(), []).map(({ kind, current }) => [kind, current])).toEqual([
      ["ssh", true],
      ["here", false],
    ]);
    // A machine kept after a failed removal is no longer in use, and shown as not connected.
    const kept = machinesOf(
      {
        ...base,
        machine: {
          kept: {
            name: "homelab",
            current: false,
            revoked: true,
            removal: { state: "remove-failed" },
          },
          run: null,
        },
      },
      [],
    );
    expect(kept.map(({ kind, current, state }) => [kind, current, state])).toEqual([
      ["here", true, null],
      ["ssh", false, "ended"],
    ]);
  });
});

describe("a failed removal", () => {
  const failed = (at: string) =>
    removeFailed({ state: "remove-failed", at } as MachineResult, "homelab");

  it("says it couldn't reach the machine when nothing answered, claiming nothing of what is there", () => {
    for (const at of ["reach", "no-answer"])
      expect(failed(at)).toBe("Couldn't reach homelab to remove Clawtrate.");
  });

  it("says it couldn't remove Clawtrate for every other at", () => {
    for (const at of ["running", "service", "root", "home", "link", "program"])
      expect(failed(at)).toBe(
        "Couldn't remove Clawtrate from homelab. It's still installed there, and your bots keep running.",
      );
  });
});
