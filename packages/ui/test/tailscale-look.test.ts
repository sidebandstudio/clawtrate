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

let sent: BridgeCommand[];
let reply: () => Promise<unknown>;
vi.mock("../src/bridge.tsx", () => {
  const bridge = {
    info: { kind: "desktop", version: "test" },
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
  ThisMacPhoneSheet,
  ThisMacSharing,
} = await import("../src/ThisMacPhone.tsx");

const ENGINE = "engine-1";
const off: TunnelState = { looking: false, working: false, available: true, on: false };
const on: TunnelState = { ...off, on: true, ours: true };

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
const OFF_LINE = "Your phone connects from anywhere when it uses Tailscale too.";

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
      expect(lookLine()).toBe(TAILSCALE_LOOK_WORDS.failed);
      expect(TAILSCALE_LOOK_WORDS.failed.split(". ")).toHaveLength(1);

      await act(() => tree?.unmount());
      tree = undefined;
      const late = held();
      await show(screen, pc());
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
        expect(all()).toContain("It's on, so your phone can connect from anywhere with Tailscale.");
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
