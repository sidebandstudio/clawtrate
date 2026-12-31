// The Sharing card and the phone's sheet on this computer's own engine, mounted on a stand-in
// bridge: each makes the engine look at Tailscale as it opens, says so only while the look runs
// long, says when it failed or took too long, and shows what the engine saw. The host's answer and
// the engine's state are the test's own; every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ConnectionState,
  type TailscaleLook,
  type TunnelState,
} from "@clawtrate/core";
import { TUNNEL_COMMAND_MS } from "@clawtrate/engine";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByType(type: string): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const openApp = vi.hoisted(() => vi.fn(async () => true));
const openCertificates = vi.hoisted(() => vi.fn(async () => true));
let sent: BridgeCommand[];
let reply: () => Promise<unknown>;
vi.mock("../src/bridge.tsx", () => {
  const bridge = {
    info: { kind: "desktop", version: "test" },
    openTailscaleCertificates: openCertificates,
    openTailscaleApp: openApp,
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return reply();
    },
  };
  return { useBridge: () => bridge };
});
// A plain stand-in for the modal: what it holds.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ onClose, children }: { onClose: () => void; children: React.ReactNode }) =>
      react.createElement("dialog", { onClose }, children),
  };
});
const {
  TAILSCALE_LOOK_QUIET_MS,
  TAILSCALE_LOOK_SLOW_MS,
  TAILSCALE_LOOK_WORDS,
  TAILSCALE_WORDS,
  ThisMacPhoneSheet,
  ThisMacSharing,
} = await import("../src/ThisMacPhone.tsx");

const ENGINE = "engine-1";
const off: TunnelState = { looking: false, working: false, available: true, on: false };
const on: TunnelState = { ...off, on: true, ours: true };
/** The engine's last look couldn't read Tailscale. */
const unread: TunnelState = { ...off, available: false, reason: "failed" };
/** The engine is looking. */
const looking = (tunnel: TunnelState): TunnelState => ({ ...tunnel, looking: true });

/** This PC's own engine, as its owner sees it, with `tunnel` and `extra` over it. */
const pc = (tunnel: TunnelState | null = off, extra: Partial<ConnectionState> = {}) =>
  ({
    ...initialState.connection,
    status: "connected",
    engine: true,
    gatewayId: ENGINE,
    computer: "this PC",
    gatewayName: "desk-pc",
    scopes: ["read", "operate", "manage", "owner"],
    canManage: true,
    ...(tunnel && { tunnel }),
    ...extra,
  }) as ConnectionState;

let tree: Renderer | undefined;
beforeEach(() => {
  tree = undefined;
  sent = [];
  reply = async () => ({ kind: "looked" }) satisfies TailscaleLook;
  vi.useFakeTimers();
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("document", {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
  });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
});
afterEach(async () => {
  await act(() => tree?.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Screen = "sharing" | "sheet";
const element = (screen: Screen, connection: ConnectionState) =>
  screen === "sharing"
    ? createElement(ThisMacSharing, { connection })
    : createElement(ThisMacPhoneSheet, {
        connection,
        initial: { kind: "offer" },
        onClose() {},
      });
/** The screen open on `connection`, or the same one drawn again with it. */
async function show(screen: Screen, connection: ConnectionState) {
  await act(() => {
    if (tree) tree.update(element(screen, connection));
    else tree = create(element(screen, connection));
  });
}
const text = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(text).join("");
const all = () => (tree === undefined ? "" : text(tree.root));
/** What the screen says of Tailscale: its line on the card, or its line under the sheet's card. */
const lookLine = () => {
  const [found] = tree!.root.findAllByProps({ "data-testid": "tailscale-look" });
  if (found === undefined) return null;
  const [said] = found.props.role === "status" ? [found] : found.findAllByProps({ role: "status" });
  return text(said!);
};
const passes = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
/** A look whose answer comes when the test says. */
const held = () => {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  reply = () => promise;
  return (answer: TailscaleLook) => act(() => resolve(answer));
};
const looks = () => sent.filter((command) => command.type === "phoneTailscaleLook");
const SCREENS: Screen[] = ["sharing", "sheet"];
const OFF_LINE = TAILSCALE_WORDS.rowLine;
const SHEET_FAILED = "Clawtrate couldn't reach Tailscale. Press Try again.";
/** The sheet's alert under its card, if any. */
const alertLine = () => {
  const [found] = tree!.root.findAllByProps({ "data-testid": "tailscale-problem" });
  return found === undefined ? null : text(found);
};
/** What the screen says of a failed look: Sharing's line, or the sheet's alert. */
const failedLine = (screen: Screen) => (screen === "sharing" ? lookLine() : alertLine());

describe("#5138: Sharing and the phone's sheet look at Tailscale as they open", () => {
  it.each(SCREENS)(
    "#5138: opening the %s screen makes the engine look at Tailscale, once, on the engine it shows",
    async (screen) => {
      await show(screen, pc());
      expect(looks()).toEqual([{ type: "phoneTailscaleLook", engineId: ENGINE }]);
      // Drawn again with a new state, and long after: never again by itself.
      await show(screen, pc({ ...off, looking: true }));
      await show(screen, pc());
      await passes(10 * 60_000);
      expect(looks()).toHaveLength(1);
      // An engine without a tunnel, or with no id, is asked nothing.
      await act(() => tree?.unmount());
      tree = undefined;
      sent = [];
      await show(screen, pc(null));
      await act(() => tree?.unmount());
      tree = undefined;
      await show(screen, pc(off, { gatewayId: null }));
      expect(looks()).toEqual([]);
    },
  );

  it.each(SCREENS)(
    "#5138: while the look runs, the %s screen never says off as if it were just checked, and a quick look shows nothing",
    async (screen) => {
      const answer = held();
      await show(screen, pc());
      await passes(TAILSCALE_LOOK_QUIET_MS - 1);
      expect(lookLine()).toBeNull();
      // A quick look: answered before it says anything, and nothing showed.
      await answer({ kind: "looked" });
      await passes(TAILSCALE_LOOK_QUIET_MS);
      expect(lookLine()).toBeNull();

      await act(() => tree?.unmount());
      tree = undefined;
      const slow = held();
      await show(screen, pc());
      await passes(TAILSCALE_LOOK_QUIET_MS);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
      // Not on, so the card is drawn for it, with no Turn off for Tailscale; the sheet keeps its way.
      if (screen === "sharing") {
        expect(all()).toContain("With Tailscale");
        expect(all()).not.toContain("Turn off Tailscale…");
      } else expect(all()).toContain(OFF_LINE);
      await slow({ kind: "looked" });
      expect(lookLine()).toBeNull();
      if (screen === "sheet") expect(all()).toContain(OFF_LINE);
      else expect(all()).toBe("");
    },
  );

  it.each(SCREENS)(
    "#5138: while the engine's own look runs long, the %s screen says it is checking too",
    async (screen) => {
      await show(screen, pc({ ...off, looking: true, available: false }));
      await passes(TAILSCALE_LOOK_QUIET_MS);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
      await show(screen, pc());
      expect(lookLine()).toBeNull();
    },
  );

  it.each(SCREENS)(
    "#5138: when the look fails or takes too long, the %s screen says so in one sentence",
    async (screen) => {
      reply = async () => ({ kind: "failed", reason: "failed" }) satisfies TailscaleLook;
      await show(screen, pc());
      // The answer comes first, then the state the engine recorded of it.
      await show(screen, pc(unread));
      expect(failedLine(screen)).toBe(
        screen === "sharing" ? TAILSCALE_LOOK_WORDS.failed : SHEET_FAILED,
      );
      // One failure, one sentence: the sheet's alert starts with Sharing's line, and says it once.
      expect(SHEET_FAILED.startsWith(TAILSCALE_LOOK_WORDS.failed)).toBe(true);
      if (screen === "sheet") expect(lookLine()).toBeNull();

      await act(() => tree?.unmount());
      tree = undefined;
      const late = held();
      await show(screen, pc(looking(off)));
      await passes(TAILSCALE_LOOK_SLOW_MS - 1);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
      await passes(1);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.slow);
      expect(TAILSCALE_LOOK_WORDS.slow.split(". ")).toHaveLength(1);
      // It ends after all: the screen shows what the engine saw, and says nothing more.
      await show(screen, pc(on));
      await late({ kind: "looked" });
      expect(lookLine()).toBeNull();
    },
  );

  it.each(SCREENS)(
    "#5138: a failed or slow line leaves the %s screen once a newer look lands",
    async (screen) => {
      // Failed, then Try again turned Tailscale on, as the sheet's own press does.
      reply = async () => ({ kind: "failed", reason: "failed" }) satisfies TailscaleLook;
      await show(screen, pc());
      await show(screen, pc(unread));
      expect(failedLine(screen)).not.toBeNull();
      await show(screen, pc(on));
      expect(lookLine()).toBeNull();
      expect(alertLine()).toBeNull();
      expect(all()).toContain(
        screen === "sharing" ? TAILSCALE_WORDS.reachableLine : TAILSCALE_WORDS.rowOn,
      );

      // Failed, then a later look of the engine's own that ends with Tailscale off.
      await act(() => tree?.unmount());
      tree = undefined;
      await show(screen, pc());
      await show(screen, pc(unread));
      await show(screen, pc(looking(unread)));
      await show(screen, pc(off));
      expect(lookLine()).toBeNull();
      expect(alertLine()).toBeNull();
      if (screen === "sheet") expect(all()).toContain(OFF_LINE);
      else expect(all()).toBe("");

      // Too slow, then the engine's look ends with Tailscale on, its answer still on the way.
      await act(() => tree?.unmount());
      tree = undefined;
      held();
      await show(screen, pc(looking(off)));
      await passes(TAILSCALE_LOOK_SLOW_MS);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.slow);
      await show(screen, pc(on));
      expect(lookLine()).toBeNull();
      expect(all()).not.toContain("answer in time");
    },
  );

  it.each(SCREENS)(
    "#5138: one Tailscale command that hangs shows one sentence on the %s screen, not two",
    async (screen) => {
      expect(TAILSCALE_LOOK_SLOW_MS).toBeGreaterThanOrEqual(TUNNEL_COMMAND_MS + 1_000);
      const answer = held();
      await show(screen, pc(looking(off)));
      // The engine cuts the command at its limit and answers a moment later: still only checking.
      await passes(TUNNEL_COMMAND_MS + 50);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
      await answer({ kind: "failed", reason: "failed" });
      await show(screen, pc(unread));
      expect(failedLine(screen)).toBe(
        screen === "sharing" ? TAILSCALE_LOOK_WORDS.failed : SHEET_FAILED,
      );
      await passes(TAILSCALE_LOOK_SLOW_MS);
      expect(all()).not.toContain(TAILSCALE_LOOK_WORDS.slow);
    },
  );

  it.each(SCREENS)(
    "#5138: where Tailscale was on, a look too slow on the %s screen says it can't tell whether it's still on, under no title that says it is",
    async (screen) => {
      held();
      await show(screen, pc(looking(on)));
      await passes(TAILSCALE_LOOK_QUIET_MS);
      // The line on Sharing's on row is announced.
      const status = () => tree!.root.findAllByProps({ role: "status" }).map(text);
      expect(status()).toContain(TAILSCALE_LOOK_WORDS.checking);
      await passes(TAILSCALE_LOOK_SLOW_MS);
      expect(status()).toContain(TAILSCALE_LOOK_WORDS.slowOn);
      expect(all()).not.toContain(TAILSCALE_LOOK_WORDS.slow);
      if (screen === "sharing") {
        expect(all()).not.toContain(TAILSCALE_WORDS.reachable);
        expect(all()).toContain(`${TAILSCALE_WORDS.row}${TAILSCALE_LOOK_WORDS.slowOn}`);
        expect(all()).toContain("Turn off Tailscale…");
      } else {
        expect(all()).not.toContain(TAILSCALE_WORDS.rowOn);
        expect(all()).toContain(OFF_LINE);
        // Make a code is under way: the look still hasn't said it's on.
        const [row] = tree!.root.findAllByProps({ "data-testid": "tailscale-row" });
        const [press] = row!.findAllByType("button").filter((each) => text(each) === "Make a code");
        await act(() => (press!.props.onClick as () => void)());
        expect(all()).toContain(TAILSCALE_WORDS.making);
        expect(all()).not.toContain(TAILSCALE_WORDS.rowOn);
      }
    },
  );

  it.each(SCREENS)(
    "#5138: a quick look that finds the same reason leaves the %s screen's line where it is throughout",
    async (screen) => {
      const answer = held();
      await show(screen, pc(unread));
      const before = all();
      expect(failedLine(screen)).toBe(
        screen === "sharing" ? TAILSCALE_LOOK_WORDS.failed : SHEET_FAILED,
      );
      await show(screen, pc(looking(unread)));
      expect(all()).toBe(before);
      await passes(TAILSCALE_LOOK_QUIET_MS - 1);
      expect(all()).toBe(before);
      await show(screen, pc(unread));
      await answer({ kind: "failed", reason: "failed" });
      expect(all()).toBe(before);
      if (screen === "sheet") expect(before).toContain("Try again");
      // One that runs longer says it is checking instead.
      await show(screen, pc(looking(unread)));
      await passes(TAILSCALE_LOOK_QUIET_MS);
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
      expect(alertLine()).toBeNull();
    },
  );

  it("#5138: Sharing says a look couldn't read Tailscale when another screen's look recorded it", async () => {
    await show("sharing", pc(on));
    expect(lookLine()).toBeNull();
    // The sheet's own look, or one after a reconnect: only the state comes here.
    await show("sharing", pc(looking(on)));
    await show("sharing", pc(unread));
    expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.failed);
  });

  it.each(SCREENS)(
    "#2112: while Turn off waits on an add, the %s screen keeps that line through a look that is slow or fails, and never says it's on or off",
    async (screen) => {
      const pending: TunnelState = { ...off, offPending: true };
      const count = (words: string) => all().split(words).length - 1;
      const answer = held();
      await show(screen, pc(looking(pending)));
      await passes(TAILSCALE_LOOK_SLOW_MS);
      expect(count(TAILSCALE_WORDS.offPendingLine)).toBe(1);
      expect(all()).not.toContain(TAILSCALE_LOOK_WORDS.slowOn);
      // Sharing has the one row for it; the sheet's own line on its look stays under the card.
      expect(lookLine()).toBe(screen === "sharing" ? null : TAILSCALE_LOOK_WORDS.slow);
      await show(screen, pc({ ...unread, offPending: true }));
      await answer({ kind: "failed", reason: "failed" });
      expect(count(TAILSCALE_WORDS.offPendingLine)).toBe(1);
      expect(all()).not.toContain(TAILSCALE_WORDS.reachable);
      expect(all()).not.toContain(OFF_LINE);
      expect(lookLine()).toBeNull();
      // The wait is over: the failed look is said again.
      await show(screen, pc(unread));
      expect(all()).not.toContain(TAILSCALE_WORDS.offPendingLine);
      expect(failedLine(screen)).toBe(
        screen === "sharing" ? TAILSCALE_LOOK_WORDS.failed : SHEET_FAILED,
      );
    },
  );

  it("#5138: the sheet opened on an old reason shows its own look while it runs, then what the look found", async () => {
    const notRunning: TunnelState = { ...off, available: false, reason: "not-running" };
    const answer = held();
    await show("sheet", pc(notRunning));
    // The engine marks its look, then it runs long: checking, and no old alert or Try again.
    await show("sheet", pc(looking(notRunning)));
    await passes(TAILSCALE_LOOK_QUIET_MS);
    expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
    expect(alertLine()).toBeNull();
    expect(all()).not.toContain("Try again");
    // It found the address: on, with Make a code, and nothing of the old reason.
    await show("sheet", pc(on));
    await answer({ kind: "looked" });
    expect(lookLine()).toBeNull();
    expect(alertLine()).toBeNull();
    expect(all()).toContain(TAILSCALE_WORDS.rowOn);
    expect(all()).toContain("Make a code");
    expect(all()).not.toContain("Try again");

    // Its own look running long counts even before the engine's mark comes.
    await act(() => tree?.unmount());
    tree = undefined;
    held();
    await show("sheet", pc(notRunning));
    await passes(TAILSCALE_LOOK_QUIET_MS);
    expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.checking);
    expect(alertLine()).toBeNull();
    // A look that finds the same reason shows it again, just checked.
    await act(() => tree?.unmount());
    tree = undefined;
    await show("sheet", pc(notRunning));
    expect(alertLine()).toContain("isn't running");
  });

  it.each(SCREENS)(
    "#5138: an address that appeared late shows as on on the %s screen once it has opened",
    async (screen) => {
      const answer = held();
      await show(screen, pc());
      // The engine's look found the address: its state comes, then the answer.
      await show(screen, pc(on));
      await answer({ kind: "looked" });
      if (screen === "sharing") {
        expect(all()).toContain("Reachable with Tailscale");
        expect(all()).toContain("Turn off Tailscale…");
      } else {
        expect(all()).toContain(TAILSCALE_WORDS.rowOn);
        expect(all()).toContain("Make a code");
      }
      // Opening it turned nothing on or off.
      expect(sent.map(({ type }) => type)).toEqual(["phoneTailscaleLook"]);
    },
  );

  it.each(SCREENS)(
    "#5138: a host or an older engine that can't look leaves the %s screen as it was",
    async (screen) => {
      for (const answer of [
        async () => ({ kind: "failed", reason: "refused" }) satisfies TailscaleLook,
        async () => Promise.reject(new Error("unknown command")),
      ]) {
        reply = answer;
        await show(screen, pc());
        await passes(TAILSCALE_LOOK_QUIET_MS);
        expect(lookLine()).toBeNull();
        await passes(TAILSCALE_LOOK_SLOW_MS);
        expect(lookLine()).toBeNull();
        if (screen === "sheet") expect(all()).toContain(OFF_LINE);
        else expect(all()).toBe("");
        await act(() => tree?.unmount());
        tree = undefined;
      }
    },
  );
});

it("#8540: returning from Tailscale checks certificates without making a code", async () => {
  const browser = new EventTarget();
  vi.stubGlobal("window", browser);
  const blocked: TunnelState = { ...off, available: false, reason: "no-https" };
  await show("sheet", pc(blocked, { lan: { on: false, listening: false } }));
  const press = async (label: string) => {
    const button = tree!.root.findAllByType("button").find((each) => text(each) === label);
    await act(() => (button!.props.onClick as () => Promise<void>)());
  };
  expect(all()).toContain("Use Wi-Fi instead");
  expect(openCertificates).not.toHaveBeenCalled();
  openCertificates.mockRejectedValueOnce(new Error("No browser"));
  await press("Open Tailscale");
  expect(all()).toContain("couldn't open Tailscale");
  await press("Open Tailscale");
  expect(all()).not.toContain("couldn't open Tailscale");
  expect(openCertificates).toHaveBeenCalledTimes(2);
  await act(() => {
    browser.dispatchEvent(new Event("focus"));
  });
  expect(sent).toEqual(Array(2).fill({ type: "phoneTailscaleLook", engineId: ENGINE }));
  await show("sheet", pc(off));
  expect(all()).not.toContain("Open Tailscale");
  await act(() => {
    browser.dispatchEvent(new Event("focus"));
  });
  expect(sent).toHaveLength(2);
});

it.each(["not-running", "not-signed-in"] as const)(
  "#8792: when Tailscale is %s the phone sheet opens the app and returning only checks availability",
  async (reason) => {
    const browser = new EventTarget();
    vi.stubGlobal("window", browser);
    openApp.mockClear();
    const certificates = openCertificates.mock.calls.length;
    await show("sheet", pc({ ...off, available: false, reason }));
    const press = tree!.root
      .findAllByType("button")
      .find((each) => text(each) === "Open Tailscale");
    await act(() => (press!.props.onClick as () => Promise<void>)());
    expect(openApp).toHaveBeenCalledTimes(1);
    expect(openCertificates).toHaveBeenCalledTimes(certificates);
    await act(() => {
      browser.dispatchEvent(new Event("focus"));
    });
    await show("sheet", pc(off));
    expect(all()).not.toContain("Open Tailscale");
    await act(() => {
      browser.dispatchEvent(new Event("focus"));
    });
    expect(sent).toEqual(Array(2).fill({ type: "phoneTailscaleLook", engineId: ENGINE }));
  },
);
