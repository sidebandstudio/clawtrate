// Bots on another computer, as drawn: the sheet says where a link leads before Connect; Settings ›
// Computer says which computer, can't reach it, or was let go, in the design's words; a gateway
// and a host other than the desktop app are drawn as before.
import {
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type OtherComputerRead,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  connectProblem,
  ConnectOtherBody,
  isTailscaleHost,
  OTHER_WORDS,
  OtherComputerCover,
} from "../src/OtherComputer.tsx";
import { Settings } from "../src/Settings.tsx";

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

const unescape = (html: string) => html.replaceAll("&#x27;", "'");

const bridgeOf = (state: ClawtrateState, kind: HostInfo["kind"] = "desktop") =>
  ({
    info: { kind, version: "1.0.0" } as HostInfo,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  }) as unknown as ClawtrateBridge;

const base: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  serverVersion: "1.0.0",
  canWrite: true,
  canAdmin: true,
};
const thisMac: ConnectionState = { ...base, engine: true, computer: "this Mac" };
const studio = (change: Partial<ConnectionState>): ConnectionState => ({
  ...base,
  engine: true,
  computer: "studio",
  gatewayUrl: "wss://studio.example.net/ws",
  otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
  ...change,
});

function computerSection(connection: ConnectionState, kind: HostInfo["kind"] = "desktop") {
  const state: ClawtrateState = { ...initialState, connection };
  return unescape(
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state, kind),
        children: createElement(Settings, {
          connection,
          info: { kind, version: "1.0.0" } as HostInfo,
          accounts: { ...initialAccountsState, status: "ready" },
          checkIns: undefined,
          bots: [],
          waitingMessages: "",
          initialSection: "gateway",
          updateReading: {
            snapshot: null,
            localChoice: null,
            working: false,
            message: null,
            pending: null,
          } as never,
          onClose: () => {},
        }),
      }),
    ),
  );
}

function sheet(read: OtherComputerRead | null, where = false, text = "") {
  return unescape(
    renderToStaticMarkup(
      createElement(ConnectOtherBody, {
        here: "this Mac",
        text,
        read,
        problem: null,
        busy: false,
        where,
        fieldId: "field",
        onText: () => {},
        onPaste: () => {},
        onConnect: () => {},
        onWhere: () => {},
        onClose: () => {},
      }),
    ),
  );
}

const connectButton = (html: string) =>
  /<button[^>]*data-variant="primary"[^>]*>Connect<\/button>/.exec(html)?.[0] ?? "";

describe("Connect to another computer", () => {
  it("says where a link leads before anything connects, and Connect waits for a link it can read", () => {
    const empty = sheet(null);
    expect(empty).toContain(OTHER_WORDS.lede);
    expect(empty).toContain(">Paste<");
    expect(empty).not.toContain("It leads to");
    expect(connectButton(empty)).toContain('aria-disabled="true"');

    const link = "clawtrate://pair?host=studio.example.net&code=ABCDEFGHIJKLMNOPQRST";
    const read = sheet({ kind: "read", host: "studio.example.net", here: false }, false, link);
    expect(read).toContain("It leads to studio.example.net, over an encrypted connection.");
    expect(connectButton(read)).not.toContain("aria-disabled");
    expect(read).not.toContain(">Paste<");

    const invalid = sheet({ kind: "invalid" }, false, "ws://studio.example.net/ws");
    expect(invalid).toContain("That isn't a setup code Clawtrate can use.");
    expect(connectButton(invalid)).toContain('aria-disabled="true"');
  });

  it("unfolds Where do I get one? to the two places, in the design's words", () => {
    expect(sheet(null)).toContain("Where do I get one?");
    const open = sheet(null, true);
    expect(open).not.toContain("Where do I get one?");
    expect(open).toContain("Clawtrate is open on that computer");
    expect(open).toContain("There: Settings, Computer, Connect a phone, then Copy code.");
    expect(open).toContain("It runs there with no window");
    expect(open).toContain(
      "In a terminal there, run <code>clawtrate-engine pair</code> and copy the link it prints.",
    );
  });

  it("says an expired code, a used code and an address that doesn't answer in the design's words", () => {
    expect(connectProblem({ kind: "expired" }, "this Mac").line).toBe(
      "This code has expired. Make a new one on that computer.",
    );
    expect(connectProblem({ kind: "used" }, "this Mac").line).toBe(
      "This code couldn't be used. It may have been used already. Make a new one on that computer.",
    );
    expect(connectProblem({ kind: "unreachable", name: "studio" }, "this PC").line).toBe(
      "Could not reach studio from this PC.",
    );
    // Any other failure names the computer, with the reason under it when there is one.
    expect(connectProblem({ kind: "failed", name: "studio", reason: "Why." }, "this Mac")).toEqual({
      line: "Couldn't connect to studio.",
      reason: "Why.",
    });
    expect(connectProblem({ kind: "failed", name: "studio" }, "this Mac")).toEqual({
      line: "Couldn't connect to studio.",
    });
  });
});

describe("Settings › Computer", () => {
  it("offers the way in on this Mac's engine, in the desktop app only", () => {
    const html = computerSection(thisMac);
    expect(html).toContain("Bots on another computer?");
    expect(html).toContain("Use this Mac to work with them.");
    expect(computerSection(thisMac, "web")).not.toContain("Bots on another computer?");
    // Remembered, the way back to it.
    const remembered = computerSection({
      ...thisMac,
      otherComputer: {
        name: "studio",
        host: "studio.example.net",
        current: false,
        here: "this Mac",
      },
    });
    expect(remembered).toContain("Bots on studio");
  });

  it("says which computer the bots run on, with the way back, Forget and a phone's code there", () => {
    const html = computerSection(studio({}));
    expect(html).toContain("Your bots run on studio");
    expect(html).toContain("studio.example.net");
    expect(html).toContain(">Connected<");
    expect(html).toContain("Use this Mac instead");
    expect(html).toContain("Forget studio…");
    expect(html).toContain("Phones and other apps");
    expect(html).toContain("Makes a setup code for studio.");
    expect(html).toContain("Make a code");
    expect(html).toContain(
      "Turning sharing off, and signing an agent in, are done on studio itself.",
    );
    expect(html).not.toContain("Bots on another computer?");
  });

  it("says it can't reach that computer, and that it was let go there", () => {
    const trying = computerSection(studio({ status: "reconnecting" }));
    expect(trying).toContain("Can't reach studio<");
    expect(trying).toContain("Clawtrate keeps trying. Your bots keep running there.");
    expect(trying).toContain("Check that studio is on and online.");
    expect(trying).toContain(">Reconnecting…<");
    expect(trying).toContain(">Try now<");
    // Settings › Computer keeps the way back to this Mac.
    expect(trying).toContain("Use this Mac instead");
    const ended = computerSection(
      studio({
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
      }),
    );
    expect(ended).toContain("This Mac is no longer connected to studio");
    expect(ended).toContain(
      "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
    );
    expect(ended).toContain("Paste a setup code");
    expect(ended).toContain("Use this Mac instead");
  });

  it("covers the window with one thing to do, and no way back to an empty Mac", () => {
    const cover = (connection: ConnectionState) =>
      unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(OtherComputerCover, { connection }),
          }),
        ),
      );
    const trying = cover(studio({ status: "reconnecting" }));
    expect(trying).toContain(">Try now<");
    expect(trying).not.toContain("Use this Mac instead");
    const tailnet = cover(
      studio({
        status: "reconnecting",
        otherComputer: {
          name: "studio",
          host: "studio.example-tailnet.ts.net",
          current: true,
          here: "this Mac",
        },
      }),
    );
    expect(tailnet).toContain("Check that studio is on and connected to Tailscale.");
    const ended = cover(
      studio({
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
      }),
    );
    expect(ended).toContain(">Paste a setup code<");
    expect(ended).not.toContain("Use this Mac instead");
    expect(ended.match(/<button/g)).toHaveLength(1);
  });

  it("knows a Tailscale address by its name or its range, and nothing else", () => {
    // Private-range addresses are built from their parts: no tracked file carries one.
    const v4 = (...parts: number[]) => parts.join(".");
    const v6 = (...groups: string[]) => groups.join(":");
    for (const host of [
      "studio.example-tailnet.ts.net",
      "Studio.Example-Tailnet.TS.NET:443",
      v4(100, 64, 0, 1),
      `${v4(100, 127, 255, 254)}:4410`,
      `[${v6("fd7a", "115c", "a1e0", "", "1")}]:443`,
      `[${v6("FD7A", "115C", "A1E0", "", "1")}]`,
    ])
      expect(isTailscaleHost(host), host).toBe(true);
    for (const host of [
      "studio.example.net",
      "ts.net.example.com",
      v4(100, 63, 255, 255),
      v4(100, 128, 0, 1),
      `${v4(10, 0, 0, 5)}:4410`,
      `[${v6("fd7a", "115c", "a1e1", "", "1")}]:443`,
    ])
      expect(isTailscaleHost(host), host).toBe(false);
  });

  it("leaves a gateway's Computer as it was", () => {
    const html = computerSection(base);
    for (const words of ["Bots on another computer?", "Your bots run on", "Can't reach"])
      expect(html).not.toContain(words);
  });
});
