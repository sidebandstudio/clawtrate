// This Mac's background engine is listed as "This Mac". Inside a sentence it is "this Mac", and at
// the head of one "This Mac"; a name a person gave stays as given, and so does another computer's.
import {
  initialState,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type OtherComputer,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { importUnavailable } from "../src/bots/file-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { computerTitle } from "../src/computer-title.ts";
import { computerLabel } from "../src/format.ts";
import {
  AddedNote,
  connectProblem,
  OtherComputerCover,
  OtherPhone,
  unreachedWords,
  WayInRow,
} from "../src/OtherComputer.tsx";
import { ComputersList } from "../src/settings/ComputersPage.tsx";
import { MachinePage, machinesOf } from "../src/setup/MachinesSection.tsx";
import { stripFor } from "../src/StatusStrip.tsx";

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

/** The app on this Mac's background bots, listed beside its own, as the host says it. */
const beside = (change: Partial<ConnectionState> = {}): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayName: "studio.local",
  gatewayId: "gw",
  engine: true,
  canOperate: true,
  canManage: true,
  computer: "this Mac",
  otherComputer: { name: "This Mac", host: "127.0.0.1:1", current: true, here: "this Mac" },
  ...change,
});
const away = (change: Partial<ConnectionState> = {}) =>
  beside({ status: "error", error: { code: "X", message: "Why.", hint: null }, ...change });
const ENDED = away({ error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null } });

const homes = (change: Partial<BotHome> = {}, current = true): BotHome[] => [
  {
    id: "here",
    kind: "here",
    name: "This Mac, while Clawtrate is open",
    current: !current,
    connected: true,
    bots: [],
    tasksByBot: {},
  } as unknown as BotHome,
  {
    id: "mine",
    kind: "code",
    thisMac: true,
    name: "This Mac",
    ownName: "This Mac",
    current,
    connected: true,
    bots: [],
    tasksByBot: {},
    ...change,
  } as unknown as BotHome,
];

const drawn = (state: Partial<ClawtrateState>, children: React.ReactElement) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info: { kind: "desktop", version: "1.0.0" } as HostInfo,
        getState: () => ({ ...initialState, ...state }),
        subscribe: () => () => {},
        send: () => new Promise(() => {}),
        invoke: () => new Promise(() => {}),
      } as unknown as ClawtrateBridge,
      children,
    }),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("<!-- -->", "");

/** The page in Settings › Computers of this Mac's background engine. */
const pageOf = (connection: ConnectionState, botHomes: BotHome[]) =>
  drawn(
    { connection, botHomes },
    createElement(MachinePage, {
      machine: machinesOf(connection, [], undefined, botHomes).find(({ kind }) => kind === "code")!,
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
  );

describe("#5207: this Mac inside a sentence", () => {
  it("#5207: the strip and the cards that wait for it say this Mac, and the screen's title This Mac", () => {
    const strip = (connection: ConnectionState) =>
      stripFor({ ...initialState, connection }, "none", null)!;
    expect(strip(away({ wait: { since: 1, failed: 1, stopped: true } })).text).toBe(
      "Couldn't connect to this Mac.",
    );
    const newer = { code: "PROTOCOL_MISMATCH", message: "", hint: null };
    expect(strip(away({ error: newer })).text).toBe("Can't reach this Mac");
    expect(unreachedWords(away())?.title).toBe("Couldn't connect to this Mac.");
    expect(importUnavailable("offline", away())).toBe(
      "Not connected to this Mac. Importing a bot needs the connection.",
    );
    expect(computerTitle(beside())).toBe("This Mac");
    const cover = (connection: ConnectionState) =>
      drawn(
        { connection, botHomes: homes() },
        createElement(OtherComputerCover, { state: { ...initialState, connection } }),
      );
    expect(cover(beside())).toContain("Connected to this Mac");
  });

  it("#5207: a sentence that begins with a computer's name has it as the list does, also one a person called this Mac", () => {
    const gaveUp = { why: "key", found: "none" } as const;
    const keyGone = { wait: { since: 1, failed: 1, gaveUp } };
    const words = unreachedWords(away(keyGone))!;
    expect(words.title).toBe("This Mac has no key to show");
    expect(words.line.join("")).toContain("restart Clawtrate on this Mac first");
    const mine = { homeId: "mine", name: "this Mac", listed: "This Mac", thisMac: true as const };
    expect(connectProblem({ kind: "gone" }, "this Mac", mine).line).toBe(
      "This Mac isn't on this list anymore.",
    );

    const typed = { name: "this Mac", host: "studio.example.net", current: true, here: "this PC" };
    expect(unreachedWords(away({ ...keyGone, otherComputer: typed }))?.title).toBe(
      "this Mac has no key to show",
    );
    const its = { homeId: "other", name: "this Mac", listed: "this Mac" };
    expect(connectProblem({ kind: "gone" }, "this PC", its).line).toBe(
      "this Mac isn't on this list anymore.",
    );
    // On the page of one that isn't in use.
    const idle = (otherComputer: OtherComputer) =>
      beside({ otherComputer: { ...otherComputer, current: false } });
    const changed = { connected: false, keyFound: "other" as const };
    expect(pageOf(idle(beside().otherComputer!), homes(changed, false))).toContain(
      ">This Mac shows a new key<",
    );
    const called = homes(
      { ...changed, name: "this Mac", ownName: "studio", called: "this Mac" },
      false,
    );
    delete called[1]!.thisMac;
    expect(pageOf(idle(typed), called)).toContain(">this Mac shows a new key<");
  });

  it("#5207: the way back to its bots says this Mac", () => {
    const otherComputer = { ...beside().otherComputer!, current: false };
    const connection = beside({ otherComputer });
    const way = (botHomes: BotHome[], change: Partial<ConnectionState> = {}) =>
      drawn(
        { connection, botHomes },
        createElement(WayInRow, { connection: { ...connection, ...change } }),
      );
    expect(way(homes({}, false))).toContain(">Bots on this Mac<");
    const desk = homes({ name: "Desk", called: "Desk" }, false);
    expect(way(desk, { otherComputer: { ...otherComputer, name: "Desk" } })).toContain(
      ">Bots on Desk<",
    );
    // Another computer of that name.
    expect(way([])).toContain(">Bots on This Mac<");
  });

  it("#5207: beside a list, this computer has a capital, and a name a person gave stays", () => {
    expect(computerLabel("this Mac")).toBe("This Mac");
    expect(computerLabel(undefined)).toBe("This computer");
    expect(computerLabel("this old Mac")).toBe("this old Mac");
  });

  it("#5207: its page's buttons say Switch to this Mac and Rename this Mac, and keep a name a person gave", () => {
    const idle = beside({
      otherComputer: { name: "This Mac", host: "127.0.0.1:1", current: false, here: "this Mac" },
    });
    const html = pageOf(idle, homes({}, false));
    expect(html).toContain('aria-label="Switch to this Mac"');
    expect(html).toContain('aria-label="Rename this Mac"');
    const given = pageOf(idle, homes({ called: "This Mac mini", name: "This Mac mini" }, false));
    expect(given).toContain('aria-label="Switch to This Mac mini"');
    expect(given).toContain('aria-label="Rename This Mac mini"');
  });

  it("#5207: Retry, and a phone's code, name this Mac", () => {
    const off = homes({ connected: false }, false);
    const connection = beside({
      otherComputer: { name: "This Mac", host: "127.0.0.1:1", current: false, here: "this Mac" },
    });
    const list = drawn(
      { connection, botHomes: off },
      createElement(ComputersList, {
        machines: machinesOf(connection, [], undefined, off),
        here: "this Mac",
        work: [],
        hereState: null,
        phones: true,
        removed: null,
        onOpen: () => {},
        onWork: () => {},
        onPhone: () => {},
        add: null,
      }),
    );
    expect(list).toContain('aria-label="Retry this Mac"');
    const note = drawn({}, createElement(AddedNote, { home: off[1], name: "This Mac" }));
    expect(note).toContain("This Mac was added, but it's offline now.");
    expect(note).toContain('aria-label="Retry this Mac"');
    const live = beside({ phoneCodes: true });
    expect(pageOf(live, homes())).toContain("Makes a setup code for this Mac.");
    expect(
      drawn({}, createElement(OtherPhone, { other: { name: "Den" }, ask: 0, onAsked: () => {} })),
    ).toContain("Makes a setup code for Den.");
  });

  it("#5207: once its session ended, this Mac's card says the app lost its bots, over Paste a setup code", () => {
    const title = "This app is no longer connected to your bots on ";
    const line =
      "It was removed there, or went unused for 30 days. To use them again, paste a new setup code.";
    const cover = (connection: ConnectionState, botHomes: BotHome[]) =>
      drawn(
        { connection, botHomes },
        createElement(OtherComputerCover, { state: { ...initialState, connection } }),
      );
    const gone = { connected: false, ended: true as const };
    for (const html of [cover(ENDED, homes(gone)), pageOf(ENDED, homes(gone))]) {
      expect(html).toContain(`${title}this Mac<`);
      expect(html).toContain(line);
      expect(html).toContain(">Paste a setup code</button>");
      expect(html).not.toContain("no longer connected to this Mac");
    }
    // Its page while the app's own bots are shown.
    const { otherComputer } = beside();
    const idle = beside({ otherComputer: { ...otherComputer!, current: false } });
    const away = pageOf(idle, homes(gone, false));
    expect(away).toContain(line);
    expect(away).toContain(">Paste a setup code</button>");
    // By the name a person gave it.
    const desk = { ...ENDED, computer: "Desk" };
    const named = { ...desk, otherComputer: { ...otherComputer!, name: "Desk" } };
    expect(cover(named, homes({ ...gone, name: "Desk", called: "Desk" }))).toContain(
      `${title}Desk<`,
    );
    // Removed there by an Owner: that says why, and what lets the person back in.
    const removed = { ...ENDED, error: { ...ENDED.error!, removed: true } };
    expect(cover(removed, homes(gone))).toContain("You no longer have access to this Mac<");
    // Any other computer keeps its words.
    const studio = homes({ ...gone, name: "studio", ownName: "studio" });
    delete studio[1]!.thisMac;
    const other = { ...otherComputer!, name: "studio", host: "studio.example.net" };
    const html = cover({ ...ENDED, computer: "studio", otherComputer: other }, studio);
    expect(html).toContain("This Mac is no longer connected to studio");
    expect(html).toContain("To use it again, paste a new setup code.");
  });

  it("#5207: another computer that is called This Mac keeps its name", () => {
    const other = { name: "This Mac", host: "studio.example.net", current: true, here: "this PC" };
    const named = away({ computer: "This Mac", otherComputer: other });
    expect(unreachedWords(named)?.title).toBe("Couldn't connect to This Mac.");
  });
});
