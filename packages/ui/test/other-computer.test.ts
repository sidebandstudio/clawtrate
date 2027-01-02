// Bots on another computer, as drawn: the sheet says where a link leads before Connect; Settings ›
// Machines lists it, and the window says its bots are loading, or it was let go, in the design's
// words; a gateway is drawn as before.
import {
  initialAccountsState,
  initialState,
  longRestartLine,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type FoundMachine,
  type HostInfo,
  type OtherComputerRead,
  type WaitGaveUp,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  AddedNote,
  addedNote,
  connectProblem,
  ConnectOtherBody,
  footWords,
  isTailscaleHost,
  addedInUse,
  lineText,
  loadingWord,
  machineView,
  onSavedMachine,
  OTHER_WORDS,
  OtherComputerCover,
  OtherComputerSheetProvider,
  SshChoices,
  SavedWait,
  unreachedWords,
  WaitCard,
  waitStage,
  WayInRow,
} from "../src/OtherComputer.tsx";
import { Settings } from "../src/Settings.tsx";
import { stopWords } from "../src/setup/machine-words.ts";
import { namesNone } from "../src/setup/WhereBotsLive.tsx";
import { StatusStrip, stripFor } from "../src/StatusStrip.tsx";

type Drawn = {
  type: unknown;
  children: unknown[];
  props: { onClick(): void };
  findAllByType(type: string): Drawn[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Drawn; unmount(): void };
  act(work: () => void): void;
};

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
  canOperate: true,
  canManage: true,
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

function computerSection(
  connection: ConnectionState,
  kind: HostInfo["kind"] = "desktop",
  initialMachine: "here" | "ssh" | "code" | null = null,
) {
  const state: ClawtrateState = { ...initialState, connection };
  return unescape(
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state, kind),
        children: createElement(Settings, {
          connection,
          info: { kind, version: "1.0.0" } as HostInfo,
          accounts: { ...initialAccountsState, status: "ready" },
          bots: [],
          waitingMessages: "",
          initialSection: "gateway",
          initialMachine,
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

function sheet(
  read: OtherComputerRead | null,
  where = false,
  text = "",
  onSsh?: () => void,
  adds = false,
  here = "this Mac",
) {
  return unescape(
    renderToStaticMarkup(
      createElement(ConnectOtherBody, {
        here,
        text,
        read,
        problem: null,
        busy: false,
        where,
        adds,
        fieldId: "field",
        onText: () => {},
        onPaste: () => {},
        onConnect: () => {},
        onWhere: () => {},
        onSsh,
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
    // One a computer made for itself names no other address to say.
    const there = sheet(
      { kind: "read", host: "127.0.0.1:4790", here: false, there: true },
      false,
      link,
    );
    expect(there).toContain("It leads to the computer that made it.");
    expect(there).not.toContain("127.0.0.1");
    expect(connectButton(there)).not.toContain("aria-disabled");

    const invalid = sheet({ kind: "invalid" }, false, "ws://studio.example.net/ws");
    expect(invalid).toContain("That isn't a setup code Clawtrate can use.");
    expect(connectButton(invalid)).toContain('aria-disabled="true"');
  });

  it("#4364: a code for a newer Clawtrate says to update, where a code it can't read is said", () => {
    const newer = sheet({ kind: "newer" }, false, "clawtrate://enroll?v=9");
    expect(newer).toContain(
      '<p class="form-error">This code needs a newer Clawtrate. Update Clawtrate, then try again.</p>',
    );
    expect(newer).not.toContain("That isn't a setup code Clawtrate can use.");
    expect(connectButton(newer)).toContain('aria-disabled="true"');
  });

  it("calls where the bots live a computer", () => {
    const empty = sheet(null);
    expect(empty).toContain(">Connect to another computer</h2>");
    expect(empty).toContain(
      "<p>Paste the setup code or link from the computer your bots run on.</p>",
    );
    expect(empty).not.toMatch(/machine/i);
    const wayIn = unescape(
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: bridgeOf({ ...initialState, connection: thisMac }),
          children: createElement(WayInRow, { connection: thisMac }),
        }),
      ),
    );
    expect(wayIn).toContain("Bots on another computer?");
    expect(wayIn).toContain("Use this Mac to work with them.");
    expect(wayIn).not.toMatch(/machine/i);
  });

  it("#5452: unfolds Where do I get one? to the computer's own Clawtrate, then signing in over SSH, which needs no code, with the command closed", () => {
    expect(sheet(null)).toContain("Where do I get one?");
    const open = sheet(null, true, "", () => {});
    expect(open).not.toContain("Where do I get one?");
    const [there, ssh, ways] = [
      "Clawtrate is open on that computer",
      "You can sign in to it over SSH",
      '<details class="b-disclosure other-where-ways">',
    ].map((words) => open.indexOf(words));
    expect(there).toBeGreaterThan(-1);
    expect(ssh).toBeGreaterThan(there!);
    expect(ways).toBeGreaterThan(ssh!);
    expect(open).toContain("No code needed. Clawtrate connects for you.");
    expect(open).toContain(">Connect over SSH</button>");
    expect(open).toContain("Clawtrate is open on that computer");
    expect(open).toContain(
      "On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    );
    expect(open.slice(0, ways)).not.toContain("clawtrate-engine");
    expect(open.slice(ways)).toContain("Other ways</summary>");
    expect(open.slice(ways)).toContain(
      "In a terminal there, run <code>~/.local/bin/clawtrate-engine pair</code> and copy the link it prints.",
    );
  });

  it("#5715: Add a computer where nothing names another one says where to get the code, then SSH under Other ways, and no command", () => {
    const add = sheet(null, false, "", () => {}, true);
    const parts = [
      "Add a computer</h2>",
      "Where to get the code",
      "On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
      "No Clawtrate there yet? Get it at clawtrate.dev.",
      "Other ways</summary>",
      "Over SSH",
      "For a server, or a computer you already use with ssh.",
    ].map((words) => add.indexOf(words));
    expect(parts).not.toContain(-1);
    expect(parts).toEqual(parts.toSorted((a, b) => a - b));
    expect(add).not.toContain("Where do I get one?");
    expect(add).not.toContain("clawtrate-engine");
  });

  it("#5715: only a computer bots can run on counts as one this computer knows, and only once the look is over", () => {
    const found = (windows: boolean): FoundMachine => ({
      name: "attic",
      names: ["attic"],
      from: ["tailscale"],
      online: true,
      windows,
    });
    expect(namesNone(null)).toBe(false);
    expect(namesNone([])).toBe(true);
    expect(namesNone([found(true)])).toBe(true);
    expect(namesNone([found(true), found(false)])).toBe(false);
  });

  it("#8669: Add, reconnect and replacement codes on Windows name the tray and the team Owner’s way to make a code", () => {
    const line =
      "On that computer, click Clawtrate in the tray, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.";
    expect(sheet(null, false, "", undefined, true, "this PC")).toContain(line);
    expect(sheet(null, true, "", undefined, false, "this PC")).toContain(line);
    expect(connectProblem({ kind: "used" }, "this PC").line).toContain(line);
    expect(connectProblem({ kind: "expired" }, "this PC").line).toContain(line);
    expect(
      connectProblem({ kind: "key", found: "other", name: "studio" }, "this PC").reason,
    ).toContain(line);
    expect(connectProblem({ kind: "not-let-in", ended: "closed" }, "this PC").reason).toContain(
      line,
    );
  });

  it("#5452: offers no SSH beside a code that connects a computer again", () => {
    const again = sheet(null, true);
    expect(again).not.toContain("SSH");
    expect(again).toContain("Clawtrate is open on that computer");
    expect(again).toContain("Other ways</summary>");
  });

  it("says an expired code, a used code and an address that doesn't answer in the design's words", () => {
    expect(connectProblem({ kind: "expired" }, "this Mac").line).toBe(
      "This code has expired. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    );
    expect(connectProblem({ kind: "used" }, "this Mac").line).toBe(
      "This code couldn't be used. It may have expired or been used already. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    );
    expect(connectProblem({ kind: "unreachable", name: "studio" }, "this PC").line).toBe(
      "Can't reach studio from this PC.",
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

  it("#5423: a code for the same Wi-Fi says beforehand that the Mac may ask, and only where it does", () => {
    const link = "clawtrate://pair?host=studio.example.net&code=ABCDEFGHIJKLMNOPQRST";
    const read = { kind: "read", host: "studio.local:4791", here: false, lan: true } as const;
    const asks = "If this Mac asks to find devices on local networks, choose Allow.";
    expect(sheet({ ...read, asks: true }, false, link)).toContain(asks);
    expect(sheet(read, false, link)).toContain("It leads to studio on your Wi-Fi.");
    const address = [192, 168, 1, 20].join(".");
    expect(sheet({ ...read, host: `${address}:4791` }, false, link)).toContain(
      "It leads to a computer on your Wi-Fi.",
    );
    expect(sheet(read, false, link)).not.toContain("choose Allow");
  });

  it("#5423: a computer on the same Wi-Fi that didn't answer says what to check, and offers System Settings where macOS may be the cause", () => {
    const away = { kind: "unreachable", name: "studio", lan: true } as const;
    const check = "Check that it's awake with Clawtrate open, and on the same Wi-Fi as this Mac.";
    const line = "Can't reach studio from this Mac.";
    expect(connectProblem(away, "this Mac")).toEqual({ line, reason: check });
    // With the name of the button that is there.
    const off = (button: string) =>
      `macOS may be blocking Clawtrate on your local network. Allow access, then press ${button}.`;
    expect(connectProblem({ ...away, heldBack: true }, "this Mac")).toEqual({
      line,
      reason: off("Connect"),
      settings: true,
    });

    // The same later, on its page, over its chats and in place of them.
    const lost = (gaveUp: WaitGaveUp) =>
      studio({
        status: "reconnecting",
        wait: { since: 1, failed: 3, gaveUp },
        otherComputer: {
          name: "studio",
          host: "studio.local:4791",
          current: true,
          here: "this Mac",
          lan: true,
        },
      });
    const title = "Can't reach studio.";
    expect(unreachedWords(lost({ why: "unreachable" }))).toEqual({ title, line: [check] });
    expect(unreachedWords(lost({ why: "unreachable", heldBack: true }))).toEqual({
      title,
      line: [off("Try again")],
      settings: true,
    });
    const strip = (gaveUp: WaitGaveUp) =>
      stripFor({ ...initialState, connection: lost(gaveUp) }, "dropped", null, "unreached");
    const over = { text: "Can't reach studio", action: "tryAgain", whole: true };
    expect(strip({ why: "unreachable" })).toMatchObject({ ...over, more: check });
    expect(strip({ why: "unreachable" })).not.toHaveProperty("settings");
    expect(strip({ why: "unreachable", heldBack: true })).toMatchObject({
      ...over,
      settings: true,
    });
  });

  it("#4551: a code that wasn't sent, as another key or none was shown, says so and what to do", () => {
    const said = (found: "other" | "none") =>
      connectProblem({ kind: "key", name: "studio", found }, "this Mac");
    expect(said("other")).toEqual({
      line: "studio shows another key than the one in this code.",
      reason:
        "The code wasn't sent. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    });
    expect(said("none")).toEqual({
      line: "studio has no key to show.",
      reason:
        "The code wasn't sent. Update and restart Clawtrate there first. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    });
  });

  it("#4401: a computer added whose bots aren't here yet is said to be added and still loading, never a failure", () => {
    const answer = { kind: "added", name: "studio", homeId: "home-studio" } as const;
    expect(connectProblem(answer, "this Mac")).toEqual({
      line: "studio was added. Its bots are still loading.",
      added: { homeId: "home-studio", name: "studio" },
    });
  });

  it("#4401: once it is added, its line follows the computer: loading, offline with Retry, let go with a new code to paste, gone, and none once its bots are here", () => {
    const home = (now: Partial<BotHome>): BotHome => ({
      id: "home-studio",
      name: "studio",
      current: false,
      connected: false,
      bots: [],
      tasksByBot: {},
      ...now,
    });
    expect(addedNote(home({ connecting: true }), "studio")).toEqual({
      line: "studio was added. Its bots are still loading.",
    });
    expect(addedNote(home({}), "studio")).toEqual({
      line: "studio was added, but it's offline now.",
      press: "retry",
    });
    expect(addedNote(home({ ended: true }), "studio")).toEqual({
      line: "studio was added, but it's no longer connected. To use it again, paste a new setup code.",
      press: "paste",
    });
    expect(addedNote(home({ ended: true, kind: "ssh" }), "studio")).toEqual({
      line: "studio was added, but it's no longer connected.",
      press: "setup",
    });
    expect(addedNote(undefined, "studio")).toEqual({
      line: "studio isn't on this list anymore.",
    });
    expect(addedNote(home({ connected: true }), "studio")).toBeNull();
    // After a wait for a yes nothing was switched to: it says so once they are here.
    const said = (each: BotHome, waited?: true) =>
      renderToStaticMarkup(createElement(AddedNote, { home: each, name: "studio", waited }));
    expect(said(home({ connected: true }), true)).toContain("Those bots are now beside yours.");
    expect(said(home({ connected: true }))).not.toContain("beside");
    expect(said(home({ connecting: true }), true)).toContain("Its bots are still loading.");
  });

  it("#8543: a lost SSH session can repeat the add with its saved target unless removal is unfinished", () => {
    const home: BotHome = {
      id: "one",
      name: "Studio",
      kind: "ssh",
      connected: false,
      current: false,
      ended: true,
      bots: [],
      tasksByBot: {},
    };
    const entry = {
      id: home.id,
      name: home.name,
      target: "sam@box",
      current: false,
      revoked: true,
      removal: null,
    };
    for (const unfinished of [true, false]) {
      const machine = {
        kept: entry,
        run: {
          name: entry.target,
          status: "done" as const,
          step: "connect",
          results: {},
          opened: false as const,
        },
        list: [unfinished ? { ...entry, unfinished: true as const } : entry],
      };
      const state = { ...initialState, connection: { ...thisMac, machine }, botHomes: [home] };
      const invoke = vi.fn(() => new Promise<never>(() => {}));
      let drawn!: ReturnType<typeof create>;
      act(() => {
        drawn = create(
          createElement(BridgeProvider, {
            bridge: { ...bridgeOf(state), invoke },
            children: createElement(AddedNote, { home, name: home.name }),
          }),
        );
      });
      const buttons = drawn.root.findAllByType("button");
      if (unfinished) expect(buttons).toHaveLength(0);
      else {
        expect(buttons[0]!.children).toEqual(["Set up again"]);
        act(() => buttons[0]!.props.onClick());
        expect(invoke).toHaveBeenCalledExactlyOnceWith({
          type: "machineAdd",
          name: "sam@box",
          by: expect.any(String),
        });
      }
      act(() => drawn.unmount());
    }
  });

  it("#4082: says why a code pasted on a computer's page changed nothing: another change runs, or that computer isn't listed", () => {
    const studio = { homeId: "home-studio", name: "studio", listed: "studio" };
    expect(connectProblem({ kind: "busy" }, "this Mac", studio)).toEqual({
      line: "A computer is being added or removed. Try again when that's done.",
    });
    const elsewhere = "A computer is being set up in another window.";
    expect(connectProblem({ kind: "busy" }, "this Mac", studio, elsewhere)).toEqual({
      line: elsewhere,
    });
    expect(connectProblem({ kind: "gone" }, "this Mac", studio)).toEqual({
      line: "studio isn't on this list anymore.",
    });
  });
});

describe("an engine at this computer's own address", () => {
  const away = (host: string, change: Partial<ConnectionState> = {}, here = "this Mac") =>
    unreachedWords(
      studio({
        status: "reconnecting",
        wait: { since: 1, failed: 3, gaveUp: { why: "unreachable" } },
        otherComputer: { name: "studio", host, current: true, here },
        ...change,
      }),
    );

  it("says to check that its engine is running on this Mac, or to connect with a new setup code; a computer elsewhere is still to be online", () => {
    for (const host of ["127.0.0.1:4790", "localhost:4790", "[::1]:4790", "LOCALHOST:4790"])
      expect(away(host)).toEqual({
        title: "Can't reach studio.",
        line: [
          "Check that its engine is running on this Mac. If you set it up again, connect with a new setup code.",
        ],
      });
    expect(lineText(away("localhost:4790", {}, "this PC")!.line)).toContain("running on this PC.");
    for (const host of ["studio.example.net", "studio.example.net:4790", "localhost.example.net"])
      expect(away(host)?.line).toEqual([
        "Check that studio is awake with Clawtrate open, and online.",
      ]);
    // Over SSH the address is `ssh`'s own name for a machine, and its words stay.
    const machine = { kept: { name: "localhost", current: true } } as NonNullable<
      ConnectionState["machine"]
    >;
    expect(away("localhost", { machine })?.line).toEqual(["Check that the computer is online."]);
  });

  it("says it couldn't confirm an engine at this Mac's address for a setup code that leads there; one elsewhere still says it couldn't be reached", () => {
    const line = (name: string, here = "this Mac") =>
      connectProblem({ kind: "unreachable", name }, here);
    for (const address of ["127.0.0.1", "localhost", "[::1]"])
      expect(line(address)).toEqual({
        line: `Clawtrate couldn't confirm an engine at ${address} on this Mac. Check that it's running. If it's on another computer, use that computer's address or SSH.`,
      });
    expect(line("localhost", "this PC").line).toContain("at localhost on this PC.");
    expect(line("studio.example.net")).toEqual({
      line: "Can't reach studio.example.net from this Mac.",
    });
  });
});

describe("Settings › Machines", () => {
  it("lists a computer added with a setup code, with Switch on its page, and where the bots live with its state", () => {
    const added: ConnectionState = {
      ...thisMac,
      otherComputer: {
        name: "studio",
        host: "studio.example.net",
        current: false,
        here: "this Mac",
      },
    };
    const remembered = computerSection(added);
    expect(remembered).toContain("With a setup code");
    expect(remembered).not.toContain(">Switch<");
    expect(computerSection(added, "desktop", "code")).toContain(">Switch<");
    const there = computerSection(studio({}));
    expect(there).toContain('studio<span class="mh-tag">Your bots</span>');
    expect(there).toContain(">Connected<");
    expect(there).toContain("Bots here work while Clawtrate is open and this Mac is awake.");
    // Its row says the wait's stage, as the rail's foot does.
    expect(computerSection(studio({ status: "connecting" }))).toContain(">Connecting…<");
    const long = { since: Date.now() - 3 * 60_000, failed: 2 };
    expect(computerSection(studio({ status: "reconnecting", wait: long }))).toContain(
      ">Connecting…<",
    );
    const gaveUp = { ...long, gaveUp: { why: "unreachable" as const } };
    expect(computerSection(studio({ status: "reconnecting", wait: gaveUp }))).toContain(
      ">Not connected<",
    );
  });

  it("#5442: says a computer that shows another key may not be it, once, with Try again and Other ways", () => {
    const result = { state: "ssh-failed", hostKey: true, forget: "ssh-keygen -R studio" };
    const wait = { since: 1, failed: 1, gaveUp: { why: "other-key" as const, result } };
    const kept = { name: "studio", current: true, revoked: false, removal: null };
    const drawn = (failed?: object) => {
      const each = { ...kept, id: "home-studio", target: "studio", ...(failed && { failed }) };
      const connection = studio({
        ...{ status: "reconnecting" as const, wait },
        machine: { kept, list: [each as never], run: null },
      });
      expect(stripFor({ ...initialState, connection }, "dropped", null, "unreached")).toMatchObject(
        { text: "This may not be studio", more: null, action: "computer" },
      );
      return unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(OtherComputerCover, {
              state: { connection, discovery: initialState.discovery },
            }),
          }),
        ),
      );
    };
    // Found by a try of its own, or by Try again: the same card.
    for (const card of [drawn(), drawn(result)]) {
      expect(card.split("This may not be studio.")).toHaveLength(2);
      expect(card.split("It shows a different key than the one this Mac knows")).toHaveLength(2);
      expect(card).toContain("<details");
      expect(card).toContain(">-R</span>");
      expect(card).not.toMatch(/Check name and user|Connect with a code/);
      expect(card).toContain(">Try again<");
    }
    // An inconclusive retry leaves the changed-key warning in force.
    const unclear = drawn({ state: "ssh-failed" });
    expect(unclear).toContain("It shows a different key than the one this Mac knows");
    expect(unclear).not.toMatch(/Check name and user|Connect with a code/);
    // Try again found it off: said under the card's own title.
    const off = drawn({ state: "unreachable" });
    expect(off).toContain("This may not be studio.");
    expect(off).toContain("Can't reach studio.");
  });

  const cover = (connection: ConnectionState) =>
    unescape(
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: bridgeOf({ ...initialState, connection }),
          children: createElement(OtherComputerSheetProvider, {
            here: "this Mac",
            onSsh: () => {},
            children: createElement(OtherComputerCover, {
              state: { connection, discovery: initialState.discovery },
            }),
          }),
        }),
      ),
    );

  it("#7174: checking the saved SSH name opens it with the user and sends nothing", () => {
    const onSsh = vi.fn();
    const bridge = { ...bridgeOf(initialState), invoke: vi.fn(), send: vi.fn() };
    let drawn!: ReturnType<typeof create>;
    act(() => {
      drawn = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(OtherComputerSheetProvider, {
            here: "this Mac",
            onSsh,
            children: createElement(SshChoices, { target: "sam@homelab" }),
          }),
        }),
      );
    });
    const check = drawn.root
      .findAllByType("button")
      .find((each) => each.children[0] === "Check name and user");
    act(() => check!.props.onClick());
    expect(onSsh).toHaveBeenCalledExactlyOnceWith("sam@homelab");
    expect(bridge.invoke).not.toHaveBeenCalled();
    expect(bridge.send).not.toHaveBeenCalled();
    act(() => drawn.unmount());
  });

  it("#6053 #7863: the window gives the add's words for a locked SSH key and an open chat points to them", () => {
    const refused = (here: string, gaveUp: WaitGaveUp) =>
      studio({
        status: "reconnecting",
        otherComputer: { name: "studio", host: "box", current: true, here },
        machine: {
          kept: { name: "studio", current: true, revoked: false, removal: null },
          run: null,
        },
        wait: { since: 1, failed: 1, gaveUp },
      });
    const result = { state: "sign-in-failed", why: "passphrase" };
    const strip = (connection: ConnectionState) =>
      stripFor({ ...initialState, connection }, "dropped", null, "unreached");
    for (const here of ["this Mac", "this PC"]) {
      const connection = refused(here, { why: "sign-in-failed", passphrase: true });
      const add = stopWords(
        { name: "studio", step: "connected", status: "stopped", results: {} },
        { call: "reach", result },
        here,
        false,
      );
      const [main, ways] = cover(connection).split("<details");
      const text = main!.replace(/<[^>]+>/g, "");
      expect(text).toContain(add.title);
      expect(text).toContain(lineText(add.line!));
      expect(text).toMatch(/Connect with a code\s*Check again/);
      expect(main).not.toContain("Try again");
      expect(main).not.toContain("Copy command");
      // Windows alone has commands, and only there.
      if (here === "this Mac") expect(ways).toBeUndefined();
      else expect(ways!.replace(/<[^>]+>/g, "")).toContain(add.others!.code);
      expect(strip(connection)).toMatchObject({
        text: "Your SSH key for studio is locked",
        more: null,
        action: "computer",
      });
    }
    for (const here of ["this Mac", "this computer", "this PC"]) {
      const unknown = refused(here, { why: "sign-in-failed" });
      const [main, ways] = cover(unknown).split("<details");
      expect(main).toContain("studio refused the sign-in.");
      expect(main).toContain("Check name and user");
      expect(main).toContain("Connect with a code");
      expect(main).not.toContain("Terminal");
      expect(ways?.replace(/<[^>]+>/g, "")).toContain("ssh box");
      expect(strip(unknown)).toMatchObject({ more: null, action: "computer" });
    }
  });

  it("covers the window while its bots load, and with no way back to an empty Mac", () => {
    const opening = cover(studio({ status: "connecting", wait: { since: Date.now(), failed: 0 } }));
    expect(opening).toContain(">Loading your bots<");
    expect(opening).toContain("Connecting to studio…");
    expect(opening).toContain('role="status"');
    expect(opening).not.toContain("<button");
    const long = { since: Date.now() - 3 * 60_000, failed: 5 };
    // However long, while the host still tries: the wait, and nothing to press.
    const trying = cover(studio({ status: "reconnecting", wait: long }));
    expect(trying).toContain(">Loading your bots<");
    expect(trying).toContain("Still connecting to studio…");
    expect(trying).not.toContain("<button");
    expect(trying).not.toContain("Can't reach");
    // Once it gave up: what to check, and Try again.
    const gaveUp = { ...long, gaveUp: { why: "unreachable" as const } };
    const unreached = cover(studio({ status: "reconnecting", wait: gaveUp }));
    expect(unreached).toContain(">Can't reach studio.<");
    expect(unreached).toContain("Check that studio is awake with Clawtrate open, and online.");
    expect(unreached).toContain(">Try again<");
    expect(unreached).not.toContain("Use this Mac instead");
    const tailnet = cover(
      studio({
        status: "reconnecting",
        wait: gaveUp,
        otherComputer: {
          name: "studio",
          host: "studio.example-tailnet.ts.net",
          current: true,
          here: "this Mac",
        },
      }),
    );
    expect(tailnet).toContain(
      "Check that studio is awake with Clawtrate open, and connected to Tailscale.",
    );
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

  it("#3617: tells someone an Owner removed that they have no access any more, and what would bring them back", () => {
    const error = { code: "DEVICE_SESSION_ENDED", message: "", hint: null };
    const cover = (removed: boolean) => {
      const connection = studio({
        status: "error",
        error: { ...error, ...(removed && { removed }) },
      });
      return unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(OtherComputerCover, {
              state: { connection, discovery: initialState.discovery },
            }),
          }),
        ),
      );
    };
    expect(cover(true)).toContain(">You no longer have access to studio<");
    expect(cover(true)).toContain(
      ">An Owner removed you. If they invite you again, paste the new code.<",
    );
    expect(cover(true)).toContain(">Paste a setup code<");
    expect(cover(false)).not.toContain("no longer have access");
  });

  it("#5984: a computer's own page says below its title that a long restart may take a while, and only then", () => {
    const page = (props: { restarting?: boolean; long?: boolean }) => {
      const wait = { since: Date.now(), failed: 0 };
      const connection = studio({ status: "reconnecting", wait });
      return unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(WaitCard, { connection, ...props }),
          }),
        ),
      );
    };
    const long = page({ restarting: true, long: true });
    expect(long).toContain(">Restarting Clawtrate on studio…<");
    expect(long).toContain(`<small>${longRestartLine()}</small>`);
    expect(long).not.toContain("<button");
    expect(page({ restarting: true })).toContain(">Restarting Clawtrate on studio…<");
    expect(page({ restarting: true })).not.toContain("<small>");
    expect(page({})).not.toContain("Restarting");
  });

  it("F-716: says Tailscale's check on the cover and the machine's card, with Verify, and Try again once it ended", () => {
    const machine = (check: "waiting" | "ended") => ({
      kept: { name: "studio", current: true, revoked: false, removal: null },
      run: null,
      check: { state: check, name: "studio", key: 1 },
    });
    const drawn = (connection: ConnectionState) =>
      [
        createElement(OtherComputerCover, {
          state: { connection, discovery: initialState.discovery },
        }),
        createElement(WaitCard, { connection }),
      ].map((children) =>
        unescape(
          renderToStaticMarkup(
            createElement(BridgeProvider, {
              bridge: bridgeOf({ ...initialState, connection }),
              children,
            }),
          ),
        ),
      );
    const wait = { since: Date.now(), failed: 0 };
    for (const html of drawn(studio({ status: "connecting", wait, machine: machine("waiting") }))) {
      expect(html).toContain("Tailscale needs you to verify access to studio.");
      expect(html).toContain(">Verify<");
      expect(html).not.toContain("login.tailscale.com");
    }
    // Connect again on a machine that let this one go: the ended card says the check, with Verify.
    const revoked = drawn(
      studio({
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
        machine: machine("waiting"),
      }),
    )[0]!;
    expect(revoked).toContain("Tailscale needs you to verify access to studio.");
    expect(revoked).toContain(">Verify<");
    expect(revoked).not.toContain(">Connect again<");
    for (const html of drawn(studio({ status: "connecting", wait, machine: machine("ended") }))) {
      expect(html).toContain("Tailscale's check for studio ended");
      expect(html).toContain(">Try again<");
    }
  });

  describe("loading its bots", () => {
    const at = 1_000_000;
    const read = (change: Partial<ClawtrateState["discovery"]["botsRead"] & object> = {}) => ({
      gatewayId: "gw",
      target: 1,
      connectedAt: 9,
      ...change,
    });
    const view = (
      change: Partial<ConnectionState>,
      waited: number,
      failed = 0,
      botsRead: ClawtrateState["discovery"]["botsRead"] = null,
      trying = false,
    ) =>
      machineView(
        {
          connection: studio({ status: "reconnecting", wait: { since: at, failed }, ...change }),
          discovery: { status: "loading", botsRead },
        },
        at + waited,
        trying,
      );

    it("F-003 F-150: opens, is slow at 15 seconds through every try, and never unreached by the clock alone", () => {
      expect(view({ status: "connecting" }, 0)).toBe("opening");
      expect(view({}, 14_999, 1)).toBe("opening");
      expect(view({}, 15_000)).toBe("slow");
      // One wait across tries: between them it is connecting again, and still slow.
      expect(view({ status: "connecting" }, 16_000, 1)).toBe("slow");
      expect(view({ status: "reconnecting" }, 17_000, 2)).toBe("slow");
      // A first try still pending, or tries failing, long past the host's limit: still slow.
      expect(view({ status: "connecting" }, 10 * 60_000, 0)).toBe("slow");
      expect(view({}, 10 * 60_000, 9)).toBe("slow");
      // Try now, pressed: trying again until that try ends.
      expect(view({}, 3 * 60_000, 2, null, true)).toBe("trying");
    });

    it("is unreached once the host gave up, by why, and at once; Try now's new wait opens again", () => {
      for (const gaveUp of [
        { why: "unreachable" },
        { why: "host-unknown" },
        { why: "key-not-kept" },
        { why: "other-key", result: { state: "ssh-failed" } },
        { why: "sign-in-failed" },
        { why: "key", found: "other" },
        { why: "key", found: "none" },
      ] as const) {
        expect(view({ wait: { since: at, failed: 1, gaveUp } }, 1_000, 1)).toBe("unreached");
        expect(view({ status: "disconnected", wait: { since: at, failed: 3, gaveUp } }, 0)).toBe(
          "unreached",
        );
        // Never shown as trying, pressed or not.
        expect(view({ wait: { since: at, failed: 1, gaveUp } }, 0, 1, null, true)).toBe(
          "unreached",
        );
      }
      // Try now after it gave up: a new wait from the press.
      expect(view({ status: "connecting", wait: { since: at + 90_000, failed: 0 } }, 90_000)).toBe(
        "opening",
      );
      // Its bots, once read, stay through it.
      const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
      const gaveUp = { why: "unreachable" } as const;
      expect(view({ wait: { since: at, failed: 3, gaveUp } }, 90_000, 3, read)).toBe("bots");
    });

    it("says why the host stopped, and the one thing that fixes it", () => {
      const words = (gaveUp: WaitGaveUp) =>
        unreachedWords(
          studio({
            status: "reconnecting",
            wait: { since: at, failed: 1, gaveUp },
            otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
          }),
        );
      expect(words({ why: "unreachable" })).toEqual({
        title: "Can't reach studio.",
        line: ["Check that studio is awake with Clawtrate open, and online."],
      });
      // Connect again asks about its key.
      expect(words({ why: "host-unknown" })).toEqual({
        title: "studio is waiting for your OK.",
        line: ["Press Connect to check that it's still the same computer."],
        key: true,
        button: "Connect",
      });
      expect(words({ why: "key-not-kept" })?.title).toBe("Can't check studio's key");
      expect(lineText(words({ why: "sign-in-failed" })!.line)).toBe(
        "Clawtrate tried studio over SSH.",
      );
      const key = { why: "key", found: "none" } as const;
      expect(words(key)).toMatchObject({
        title: "studio has no key to show",
        others: { code: "~/.local/bin/clawtrate-engine pair --new-key" },
        key: true,
      });
      // A connection that stopped on an error of its own.
      const malformed = { code: "MALFORMED", message: "", hint: null };
      expect(unreachedWords(studio({ status: "error", error: malformed }))).toEqual({
        title: "Couldn't connect to studio.",
        line: ["Press Try again."],
      });
      // Not while it tries, nor for an ended session or another version, nor this Mac's engine.
      expect(
        unreachedWords(studio({ status: "reconnecting", wait: { since: at, failed: 4 } })),
      ).toBeNull();
      const ended = { code: "DEVICE_SESSION_ENDED", message: "", hint: null };
      expect(unreachedWords(studio({ status: "error", error: ended }))).toBeNull();
      const mismatch = { code: "PROTOCOL_MISMATCH", message: "", hint: null };
      expect(unreachedWords(studio({ status: "error", error: mismatch }))).toBeNull();
      expect(unreachedWords({ ...thisMac, status: "error", error: malformed })).toBeNull();
    });

    it.each([
      ["other", "studio shows a new key"],
      ["none", "studio has no key to show"],
    ] as const)(
      "#4551: over a chat, a computer that showed %s in place of its key says so in one short line, whose button opens its page",
      (found, text) => {
        const connection = studio({
          status: "reconnecting",
          wait: { since: at, failed: 1, gaveUp: { why: "key", found } },
        });
        const strip = stripFor({ ...initialState, connection }, "dropped", null, "unreached")!;
        expect(strip).toMatchObject({ text, more: null });
        const onOpenComputer = vi.fn();
        const onRetry = vi.fn();
        let drawn!: ReturnType<typeof create>;
        act(() => {
          drawn = create(
            createElement(StatusStrip, {
              strip,
              retryAt: null,
              onRetry,
              onReload: () => {},
              onOpenComputer,
            }),
          );
        });
        const [button, ...others] = drawn.root.findAllByType("button");
        expect(others).toEqual([]);
        expect(button!.children).toEqual(["Open computer settings"]);
        button!.props.onClick();
        expect(onOpenComputer).toHaveBeenCalledOnce();
        expect(onRetry).not.toHaveBeenCalled();
        act(() => drawn.unmount());
      },
    );

    it("#4178: under a name of the person's own, a command and the SSH settings still go by the SSH name", () => {
      const words = (gaveUp: WaitGaveUp) =>
        unreachedWords(
          studio({
            status: "reconnecting",
            wait: { since: at, failed: 1, gaveUp },
            otherComputer: { name: "Den", host: "homelab", current: true, here: "this Mac" },
          }),
        )!;
      expect(words({ why: "unreachable" }).title).toBe("Can't reach Den.");
      expect(words({ why: "sign-in-failed" }).title).toContain("Den");
      expect(lineText(words({ why: "sign-in-failed" }).line)).toBe(
        "Clawtrate tried homelab over SSH.",
      );
      expect(words({ why: "sign-in-failed" })).toMatchObject({
        checkSsh: "homelab",
        others: { code: "ssh homelab" },
      });
      expect(words({ why: "host-unknown" }).title).toBe("Den is waiting for your OK.");
      const kept = words({ why: "key-not-kept" });
      expect(kept.title).toBe("Can't check Den's key");
      expect(kept.byCode).toBe(true);
      expect(lineText(kept.line)).toContain("homelab");
      expect(lineText(kept.line)).not.toContain("Den");
    });

    it("#4178: a finished setup is still the computer's in use under a name of the person's own", () => {
      const kept = { name: "Den", current: true, revoked: false, removal: null };
      const run = { name: "homelab", step: "connect", status: "done" as const, results: {} };
      const machine = { kept, list: [{ ...kept, id: "home-homelab", target: "homelab" }], run };
      expect(addedInUse(studio({ machine }))).toBe(run);
      expect(addedInUse(studio({ machine: { ...machine, run: { ...run, name: "mini" } } }))).toBe(
        null,
      );
    });

    it("#4178: a machine over SSH called what this Mac is called is told apart from it by id", () => {
      const kept = { name: "this Mac", current: true, revoked: false, removal: null };
      const list = [{ ...kept, id: "home-homelab", target: "homelab" }];
      const connection = { ...thisMac, machine: { kept, list, run: null } };
      // Its client isn't up yet: the window shows this Mac's engine.
      expect(onSavedMachine({ botHomeId: "home-here", connection })).toBe(false);
      expect(onSavedMachine({ botHomeId: "home-homelab", connection })).toBe(true);
      // An earlier host lists no ids.
      const named = { ...connection, machine: { kept, run: null } };
      expect(onSavedMachine({ botHomeId: "home-homelab", connection: named })).toBe(true);
      expect(
        onSavedMachine({ botHomeId: "home-homelab", connection: { ...named, computer: "mini" } }),
      ).toBe(false);
    });

    it("this computer's own engine: slow, then unreached, once the window has seen it away for 15 seconds and for five minutes", () => {
      const away = { ...thisMac, status: "reconnecting" as const };
      const slow = { slow: true, long: false };
      const long = { slow: true, long: true };
      expect(waitStage(away, at)).toBe("opening");
      expect(waitStage({ ...away, status: "connecting" }, at, false, slow)).toBe("slow");
      expect(waitStage(away, at, false, long)).toBe("unreached");
      expect(waitStage({ ...away, status: "connecting" }, at, false, long)).toBe("unreached");
      expect(waitStage({ ...away, status: "error" }, at, false, slow)).toBe("unreached");
      // Another machine goes by its host's wait, never the window's clock.
      const host = studio({ status: "reconnecting", wait: { since: at, failed: 9 } });
      expect(waitStage(host, at, false, long)).toBe("opening");
    });

    it("#5506: under the computer's name the rail's foot says the wait without the name again", () => {
      expect(footWords(studio({ status: "reconnecting" }), "opening")).toBe("Connecting…");
      expect(footWords(studio({ status: "connecting" }), "slow")).toBe("Connecting…");
      expect(footWords(studio({ status: "reconnecting" }), "trying")).toBe("Reconnecting…");
      expect(footWords({ ...thisMac, status: "reconnecting" }, "slow")).toBe("Connecting…");
      expect(footWords({ ...thisMac, status: "reconnecting" }, "unreached")).toBe("Not responding");
      // Its own words otherwise: connected, another machine that stopped, a gateway.
      expect(footWords(thisMac, "opening")).toBeNull();
      const gaveUp = { since: at, failed: 3, gaveUp: { why: "unreachable" as const } };
      expect(footWords(studio({ status: "reconnecting", wait: gaveUp }), "unreached")).toBeNull();
      expect(footWords({ ...base, status: "reconnecting" }, "opening")).toBeNull();
    });

    it("F-003: is connected until this target's read of this engine's bots, and opens them, none included", () => {
      expect(view({ status: "connected" }, 0)).toBe("connected");
      // A connected machine preparing its list never says what to check.
      expect(view({ status: "connected" }, 10 * 60_000, 5)).toBe("connected");
      expect(view({ status: "connected" }, 0, 0, read())).toBe("bots");
      expect(view({ status: "connected" }, 0, 0, read({ target: 2 }))).toBe("connected");
      expect(view({ status: "connected" }, 0, 0, read({ gatewayId: "other" }))).toBe("connected");
      expect(view({ status: "connected" }, 0, 0, read({ gatewayId: null }))).toBe("connected");
    });

    it("F-150 F-263: shows an ended session and another version at once, during a wait", () => {
      const ended = { code: "DEVICE_SESSION_ENDED", message: "", hint: null };
      expect(view({ status: "error", error: ended }, 0)).toBe("ended");
      const mismatch = { code: "PROTOCOL_MISMATCH", message: "", hint: null };
      expect(view({ status: "error", error: mismatch }, 0)).toBe("mismatch");
    });

    it("F-150: keeps an open list and chat through a later drop on the same machine", () => {
      expect(view({ status: "reconnecting" }, 10 * 60_000, 4, read())).toBe("bots");
      expect(view({ status: "connecting", connectedAt: 12 }, 0, 0, read())).toBe("bots");
    });

    it("F-150: is unreached at once when the connection stopped on an error, and never trying", () => {
      const malformed = { code: "MALFORMED", message: "", hint: null };
      expect(view({ status: "error", error: malformed, retryAt: null }, 0, 0)).toBe("unreached");
      expect(view({ status: "error", error: malformed, retryAt: null }, 0, 0, null, true)).toBe(
        "unreached",
      );
    });

    it("F-150: says what to do instead when Try now cannot start a fresh connection", () => {
      const malformed = { code: "MALFORMED", message: "", hint: null };
      const stopped = {
        status: "error" as const,
        error: malformed,
        retryAt: null,
        wait: { since: at, failed: 0, stopped: true as const },
      };
      expect(view(stopped, 0, 0)).toBe("stopped");
      expect(view(stopped, 0, 0, null, true)).toBe("stopped");
      expect(loadingWord("stopped")).toBe("Not connected");

      const connection = studio(stopped);
      const cover = unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(OtherComputerCover, {
              state: { connection, discovery: initialState.discovery },
            }),
          }),
        ),
      );
      expect(cover).toContain(">Couldn't connect to studio.<");
      expect(cover).toContain("Remove it and add it again with a new setup code.");
      expect(cover).toContain(">Open computer settings<");
      expect(cover).not.toContain(">Try now<");

      const machinePage = computerSection(connection, "desktop", "code");
      expect(machinePage).toContain('data-testid="machine-page"');
      expect(machinePage).toContain(">Remove studio from this Mac…<");
      expect(machinePage).toContain("Remove it and add it again with a new setup code.");

      // Over a kept view, the strip says it; the line above the composer is Tailscale's check's.
      const savedWait = unescape(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: bridgeOf({ ...initialState, connection }),
            children: createElement(SavedWait, { connection }),
          }),
        ),
      );
      expect(savedWait).toBe("");

      const list = computerSection(connection);
      expect(list).toContain(">Not connected<");
    });

    it("gives the rail's foot the wait's word: connecting, reconnecting on Try now, not connected once nothing tries", () => {
      expect(loadingWord("opening")).toBe("Connecting…");
      expect(loadingWord("slow")).toBe("Connecting…");
      expect(loadingWord("trying")).toBe("Reconnecting…");
      expect(loadingWord("unreached")).toBe("Not connected");
      expect(loadingWord("connected")).toBe("Connected");
      for (const view of ["bots", "ended", "mismatch"] as const)
        expect(loadingWord(view)).toBeNull();
    });

    it("#9543: a computer that can't be reached may only have Clawtrate closed, and its card says to open it; over SSH, where it runs with no window, it doesn't", () => {
      const line = (host: string, over: Partial<ConnectionState> = {}) =>
        unreachedWords(
          studio({
            status: "reconnecting",
            wait: { since: at, failed: 1, gaveUp: { why: "unreachable" } },
            otherComputer: { name: "studio", host, current: true, here: "this Mac" },
            ...over,
          }),
        )?.line;
      // Built from its parts: no tracked file carries a private-range address.
      const tailnet = [100, 64, 0, 1].join(".");
      expect(line(tailnet)).toEqual([
        "Check that studio is awake with Clawtrate open, and connected to Tailscale.",
      ]);
      expect(line("studio.example.net")).toEqual([
        "Check that studio is awake with Clawtrate open, and online.",
      ]);
      const machine = { kept: { name: "studio", current: true } } as NonNullable<
        ConnectionState["machine"]
      >;
      expect(line(tailnet, { machine })).toEqual(["Check that studio is connected to Tailscale."]);
      expect(line("studio", { machine })).toEqual(["Check that the computer is online."]);
    });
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
    for (const words of [
      "Bots on another computer?",
      "Bots on another computer?",
      "Your bots",
      "Loading your bots",
    ])
      expect(html).not.toContain(words);
  });
});
