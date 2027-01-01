// This Mac's engine with nothing loaded yet: "Starting Clawtrate on this Mac…" for as long as the
// strip waits for it, then that it stopped responding, with Restart engine, the strip's own, which
// starts it again at once and a new wait. Mounted through the real screen and the real wait, on the
// window's own clock, with a stand-in bridge.
import {
  GIVE_UP_MS,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineConnect } from "../src/ConnectScreen.tsx";
import { WaitPressProvider } from "../src/OtherComputer.tsx";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const sent: BridgeCommand[] = [];
let state: ClawtrateState = initialState;
const bridge = {
  info: { kind: "desktop", version: "1.0.0", engine: true },
  getState: () => state,
  subscribe: () => () => {},
  send: async (command: BridgeCommand) => {
    sent.push(command);
  },
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

/** This Mac's engine, not answered yet. */
const starting: ConnectionState = {
  ...initialState.connection,
  status: "connecting",
  computer: "this Mac",
};

const screen = (connection: ConnectionState) =>
  createElement(BridgeProvider, {
    bridge,
    children: createElement(WaitPressProvider, {
      children: createElement(EngineConnect, { connection, mismatch: null }),
    }),
  });

const shown = (renderer: Renderer) =>
  renderer.root.findAllByProps({ "data-testid": "engine-stopped" }).length > 0
    ? "stopped"
    : renderer.root.findAllByProps({ "data-testid": "engine-starting" }).length > 0
      ? "starting"
      : "other";

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  state = initialState;
});
afterEach(() => void vi.useRealTimers());

describe("this Mac's engine starting with nothing loaded", () => {
  it("F-730: waits for the retry to fail, scrubs its reason and forgets it after a connection", async () => {
    const failed: ConnectionState = { ...starting, status: "disconnected" };
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(failed))));
    const details = () => renderer.root.findAllByType("details");
    const retry = renderer.root.findAllByType("button")[0]!;
    await act(() => (retry.props.onClick as () => void)());
    expect(sent).toEqual([{ type: "retry" }]);
    expect(details()).toHaveLength(0);

    // The host can finish the attempt before the window draws "connecting".
    const next = { ...failed, target: failed.target + 1 };
    const home = ["", "Users", "example"].join("/");
    const error = { code: "STOPPED", message: `Could not open ${home}/data.`, hint: null };
    await act(() => renderer.update(screen({ ...next, error })));
    expect(details()[0]!.findAllByType("p")[0]!.props.children).toBe("Could not open ~/data.");
    await act(() => renderer.update(screen(next)));
    expect(details()[0]!.findAllByType("p")[0]!.props.children).toBe("No reason was reported.");
    await act(() => renderer.update(screen({ ...next, status: "connected" })));
    await act(() => renderer.update(screen(failed)));
    expect(details()).toHaveLength(0);
    await act(() => renderer.unmount());
  });

  it("says it is starting for five minutes, then that it stopped responding, with Restart engine", async () => {
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(starting))));
    expect(shown(renderer)).toBe("starting");
    await advance(GIVE_UP_MS - 1_000);
    expect(shown(renderer)).toBe("starting");
    // Between its tries the host goes on starting it: still one wait.
    await act(() => renderer.update(screen({ ...starting, status: "reconnecting" })));
    await advance(1_000);
    expect(shown(renderer)).toBe("stopped");
    const buttons = renderer.root.findAllByType("button");
    expect(buttons.map((button) => button.props.children)).toEqual(["Restart engine"]);
    const title = renderer.root.findAllByType("h2")[0]!;
    expect(title.props.role).toBe("status");
    await act(() => renderer.unmount());
  });

  it("Restart engine restarts it at once and starts a new wait, back to starting", async () => {
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(starting))));
    await advance(GIVE_UP_MS);
    expect(shown(renderer)).toBe("stopped");
    const restart = renderer.root.findAllByType("button")[0]!;
    await act(() => (restart.props.onClick as () => void)());
    expect(sent).toEqual([{ type: "retry" }]);
    expect(shown(renderer)).toBe("starting");
    // A whole new wait: five minutes again before it says so.
    await advance(GIVE_UP_MS - 1);
    expect(shown(renderer)).toBe("starting");
    await advance(1);
    expect(shown(renderer)).toBe("stopped");
    await act(() => renderer.unmount());
  });

  it("#8836: a full disk is said at once with Try again, which tries at once, and is gone once it is back", async () => {
    const full: ConnectionState = { ...starting, status: "reconnecting", diskFull: true };
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(full))));
    const panel = () => renderer.root.findAllByProps({ "data-testid": "engine-disk-full" });
    const text = (type: string) => panel()[0]!.findAllByType(type)[0]!.props.children;
    expect(text("h2")).toBe("The disk is full");
    expect(text("p")).toBe("Make some room and your bots come back by themselves.");
    expect(text("button")).toBe("Try again");
    await act(() => (panel()[0]!.findAllByType("button")[0]!.props.onClick as () => void)());
    expect(sent).toEqual([{ type: "retry" }]);
    // The host says it tries, and then that the disk is still full.
    await act(() => renderer.update(screen({ ...starting, status: "reconnecting" })));
    expect(panel()).toHaveLength(0);
    expect(shown(renderer)).toBe("starting");
    await act(() => renderer.update(screen(full)));
    expect(panel()).toHaveLength(1);
    await act(() => renderer.unmount());
  });

  it("#5984: is not said while the engine restarts on its update, however long, and is once that wait is over", async () => {
    state = { ...initialState, engineUpdate: { phase: "restarting" } };
    const away: ConnectionState = { ...starting, status: "reconnecting" };
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(away))));
    await advance(GIVE_UP_MS);
    expect(shown(renderer)).toBe("starting");
    state = { ...initialState, engineUpdate: { phase: "restarting", long: true } };
    await act(() => renderer.update(screen({ ...away })));
    await advance(GIVE_UP_MS);
    expect(shown(renderer)).toBe("starting");
    state = {
      ...initialState,
      engineUpdate: { phase: "failed", reason: "not-running", asked: true },
    };
    await act(() => renderer.update(screen({ ...away })));
    expect(shown(renderer)).toBe("stopped");
    await act(() => renderer.unmount());
  });

  it("is never said once the engine answers", async () => {
    let renderer!: Renderer;
    await act(() => void (renderer = create(screen(starting))));
    await advance(GIVE_UP_MS - 1);
    await act(() => renderer.update(screen({ ...starting, status: "connected" })));
    await advance(GIVE_UP_MS);
    expect(shown(renderer)).not.toBe("stopped");
    await act(() => renderer.unmount());
  });
});
