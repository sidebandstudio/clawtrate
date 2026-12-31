// The chat's row while its bot uses the Mac (#7267): when it is there, its one word, what takes it
// away, and what a screen reader hears. How it looks and moves is in visual/.
import {
  initialState,
  type Bot,
  type ConnectionState,
  type MacView,
  type Run,
  type Step,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computerSession,
  computerWord,
  LIVE_COMPUTER_WORDS as W,
  STOPPED_MS,
  type ComputerSession,
} from "../src/work/live-computer.ts";
import { LiveComputer, OTHER_WORK_MS } from "../src/work/LiveComputer.tsx";
import { macTarget, macViewer } from "../src/work/mac-watch.ts";
import { viewWords } from "../src/work/MacViewing.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(): unknown }): Renderer;
  act(work: () => void): void;
};

const otto = { id: "otto", name: "Otto", canUseMac: true } as Bot;
const step = (id: string, engineTool?: string): Step =>
  ({ id, kind: "tool", toolCallId: id, ...(engineTool && { engineTool }) }) as Step;
const running = (steps: Step[] = [step("c1", "computer")], state: Run["state"] = "running") =>
  ({ id: "run-1", state, steps }) as Run;
const USES: Partial<Task> = { usesMac: true, sawMac: true };
const LIVE = { state: "working" } as const;
const session = (task: Partial<Task> = USES, run = running(), status: object = LIVE) =>
  computerSession(task, run, status as never, true);
const frame = (more: Partial<MacView> = {}) =>
  ({
    status: "frame",
    jpeg: "picture",
    turnId: "run-1",
    working: true,
    control: false,
    ...more,
  }) as MacView;
const none = (status: "locked" | "display" | "recording" | "failed") =>
  ({ status, working: true, control: false }) as MacView;

describe("#7267: the bot's session on the Mac in its chat", () => {
  it("#7267: is shown only once the bot itself was given a picture, and never on a lost connection", () => {
    expect(session()).toEqual({ word: null, needsYou: false, other: null });
    expect(session({ usesMac: true })).toBeNull();
    expect(session({ sawMac: true })).toBeNull();
    expect(session({})).toBeNull();
    expect(computerSession(USES, running(), LIVE as never, false)).toBeNull();
  });

  it("#7267: only an active run can show a picture, even before the task catches up", () => {
    expect(session(USES, running(undefined, "waiting"))).not.toBeNull();
    for (const state of [
      "queued",
      "stopping",
      "stopped",
      "completed",
      "failed",
      "cancelled",
    ] as const)
      expect(session(USES, running(undefined, state))).toBeNull();
  });

  it("#7267: Waiting is for a question or approval, and Mac in use needs no answer", () => {
    expect(session(USES, running(), { state: "waiting" })).toMatchObject({
      word: "Waiting",
      needsYou: true,
    });
    expect(session({ ...USES, macNeeds: "recording" })).toMatchObject({
      word: "Needs Screen Recording",
      needsYou: true,
    });
    expect(session({ ...USES, macNeeds: "accessibility" })?.word).toBe("Needs Accessibility");
    expect(session({ ...USES, personAtMac: true })).toMatchObject({
      word: "Mac in use",
      needsYou: false,
    });
    // Another person's to answer.
    expect(session(USES, running(), { state: "thinking", waitsForAnother: true })).toMatchObject({
      word: "Waiting",
      needsYou: false,
    });
    expect(session({ ...USES, macPaused: true })).toMatchObject({ word: "Paused" });
  });

  it("#7267: names the first call of other work after the Mac, and a question is none", () => {
    const calls = [step("c1", "computer"), step("w1"), step("w2")];
    expect(session(USES, running(calls))?.other).toBe("w1");
    expect(session(USES, running([...calls, step("c2", "computer")]))?.other).toBeNull();
    expect(
      session(USES, running([step("c1", "computer"), step("q1", "ask_question")]))?.other,
    ).toBeNull();
  });

  it("#7267: says Looking or Working as the engine does, and Working where it doesn't say which", () => {
    const free: ComputerSession = { word: null, needsYou: false, other: null };
    const word = (view: MacView, held = free) => computerWord(held, view);
    expect(word(frame({ looks: true })).word).toBe("Looking");
    expect(word(frame()).word).toBe("Working");
    expect(word(frame({ control: true, looks: true })).word).toBe("Paused");
    expect(word(none("display"))).toEqual({ word: "No display", needsYou: true });
    expect(word(none("recording"))).toEqual({ word: "Needs Screen Recording", needsYou: true });
    const busy = session({ ...USES, personAtMac: true })!;
    expect(word(frame(), busy)).toEqual({ word: "Mac in use", needsYou: false });
    expect(word(none("locked"), busy)).toEqual({ word: "Mac is locked", needsYou: true });
  });
});

it("#7267: only a device that may see the Mac has its picture to ask for", () => {
  const task = { key: "t1" } as Task;
  const at = (more: Partial<ConnectionState>) =>
    macTarget(
      {
        ...initialState.connection,
        ...{ status: "connected", engine: true, gatewayId: "e1", computer: "Studio Mac" },
        ...more,
      } as ConnectionState,
      otto,
      task,
    );
  expect(at({ scopes: ["read", "operate", "manage", "owner"] })).toMatchObject({
    mode: "local",
    name: "this Mac",
  });
  const paired = { scopes: ["read", "operate", "manage"], macComputer: true as const };
  expect(at(paired)).toMatchObject({ mode: "paired", name: "Studio Mac" });
  // An engine that offers this person no Mac, a device that may only read, and a lost connection.
  expect(at({ scopes: ["read", "operate", "manage"] })).toBeNull();
  expect(at({ ...paired, scopes: ["read", "operate"] })).toBeNull();
  expect(at({ ...paired, status: "reconnecting" })).toBeNull();
});

it("#7267: what the view says of its picture claims no more than the app can know", () => {
  const words = viewWords({ name: "Studio Mac", mode: "paired", botName: "Otto" });
  expect(words).toContain("This is everything on Studio Mac’s main display.");
  expect(words).toContain("Clawtrate doesn’t save this picture.");
  expect(words).toContain("Otto’s own screenshots go to its agent program, which may keep them.");
  expect(viewWords({ name: "this Mac", mode: "local", botName: "Otto" })).toContain(
    "without Clawtrate’s own windows",
  );
});

describe("#7267: the row", () => {
  let tree: Renderer | null = null;
  const said: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    const body = {};
    vi.stubGlobal("document", { body, activeElement: body, documentElement: { dataset: {} } });
    said.length = 0;
  });
  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
    macViewer.put({ view: null, open: false, kept: false });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const OF = "this chat on this connection";
  let chats = 0;
  type Now = { session?: ComputerSession | null; state?: Run["state"]; keepsLine?: boolean };
  function row(first: Now = {}, chat = `chat-${++chats}`) {
    const element = ({ session: held = session(), state = "running", keepsLine = false }: Now) =>
      createElement(LiveComputer, {
        ...{ bot: otto, mac: "this Mac", chat, of: OF, keepsLine },
        run: { id: "run-1", state },
        current: true,
        session: held,
        line: createElement("p", null, "The running line"),
        announce: (text) => void said.push(text),
      });
    act(
      () =>
        void (tree = create(element(first), {
          createNodeMock: () => ({ querySelector: () => null }),
        })),
    );
    const find = (test: (node: Instance) => boolean) =>
      tree!.root.findAll((node) => typeof node.type === "string" && test(node));
    return {
      now: (next: Now) => act(() => tree!.update(element(next))),
      /** A picture asked for now, unless `more` says for what or when. */
      sees: (view: MacView | null, more: { of?: string; asked?: number } = {}) =>
        act(() =>
          macViewer.put({ view: view && { ...view, of: OF, asked: performance.now(), ...more } }),
        ),
      passes: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
      pictures: () => find((node) => node.type === "img").length,
      /** The row's word, or null where it isn't there. */
      word: () =>
        (find((node) => node.props.className === "live-mac-state")[0]?.children[0] as Instance)
          ?.children[0] ?? null,
      line: () => find((node) => node.type === "p").length === 1,
      names: () => find((node) => node.type === "button").map((node) => node.props["aria-label"]),
      press: (name: string) =>
        act(() =>
          (
            find((node) => node.props["aria-label"] === name)[0]!.props.onClick as (
              event: object,
            ) => void
          )({ currentTarget: {} }),
        ),
    };
  }

  it("#7267: stands in the running line's place once there is a picture, and there is no frame before", () => {
    const r = row();
    expect([r.pictures(), r.word(), r.line()]).toEqual([0, null, true]);
    expect(macViewer.now().chat).toBe(1);
    r.sees(frame({ looks: true }));
    expect([r.pictures(), r.word(), r.line()]).toEqual([1, "Looking", false]);
    expect(r.names()).toEqual([W.row("Otto", "this Mac", "Looking"), W.hide]);
    expect(said).toEqual([W.using("Otto", "this Mac")]);
    // One that failed to come leaves no empty frame.
    r.sees(none("failed"));
    expect([r.pictures(), r.word(), r.line()]).toEqual([0, null, true]);
  });

  it("#7267: never shows a picture of another chat, another connection or the run before as its own", () => {
    const r = row({ session: null });
    // The Computer tab is open and holds the last picture of the run before.
    r.sees(frame());
    r.passes(300);
    r.now({ session: session() });
    expect([r.pictures(), r.line()]).toEqual([0, true]);
    // Asked for before this session, and answered in it.
    r.sees(frame(), { asked: performance.now() - 1 });
    expect(r.pictures()).toBe(0);
    r.sees(frame(), { of: "another" });
    expect(r.pictures()).toBe(0);
    r.sees(frame());
    expect(r.pictures()).toBe(1);
  });

  it("#7267: while the task update is late the chat rejects an older engine and the tab’s next run", () => {
    const r = row();
    r.sees(frame());
    expect(r.pictures()).toBe(1);
    r.sees({ status: "frame", jpeg: "old engine", working: true, control: false });
    expect([r.pictures(), r.line()]).toEqual([0, true]);
    r.sees(frame({ turnId: "run-2" }));
    expect(r.pictures()).toBe(0);
    r.sees(frame({ working: false }));
    expect(r.pictures()).toBe(0);
  });

  it("#7267: Hide survives reopening and follows another window without replacing other chats or older preferences", () => {
    const stored = new Map([["clawtrate.hiddenMac", JSON.stringify(["older"])]]);
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    const r = row({}, "first");
    r.sees(frame());
    r.press(W.hide);
    expect(stored.get("clawtrate.hiddenMac")).toBe(JSON.stringify(["older"]));
    const key = "clawtrate.hiddenMac.first";
    expect(stored.has(key)).toBe(true);
    act(() => tree!.unmount());
    const other = row({}, "older");
    expect(other.names()).toEqual([W.show]);
    other.press(W.show);
    expect(stored.has(key)).toBe(true);
    act(() => tree!.unmount());
    const reopened = row({}, "first");
    expect(reopened.names()).toEqual([W.show]);
    const elsewhere = (hide: boolean) =>
      act(() => {
        if (hide) stored.set(key, "1");
        else stored.delete(key);
        events.dispatchEvent(Object.assign(new Event("storage"), { key }));
      });
    elsewhere(false);
    reopened.sees(frame());
    expect(reopened.pictures()).toBe(1);
    elsewhere(true);
    expect([reopened.pictures(), macViewer.now().chat]).toEqual([0, 0]);
    reopened.press(W.show);
    expect(stored.has(key)).toBe(false);
  });

  it("#7267: keeps the running line under it where that line says or opens to more", () => {
    const r = row({ keepsLine: true });
    r.sees(frame());
    expect([r.pictures(), r.line()]).toEqual([1, true]);
  });

  it("#7267: a word stands for a second, and Waiting is said at once", () => {
    const r = row();
    r.sees(frame({ looks: true }));
    r.passes(100);
    r.sees(frame());
    r.passes(500);
    expect(r.word()).toBe("Looking");
    r.passes(500);
    expect(r.word()).toBe("Working");
    r.now({ session: { word: "Waiting", needsYou: true, other: null } });
    expect(r.word()).toBe("Waiting");
  });

  it("#7267: a lock removes the picture and announces the reason", () => {
    const r = row();
    r.sees(frame());
    r.sees(none("locked"));
    expect([r.pictures(), r.word(), r.line()]).toEqual([0, "Mac is locked", false]);
    expect(said.at(-1)).toContain("Mac is locked");
  });

  it("#7267: hidden in this chat it asks for no picture, and one press brings it back", () => {
    const r = row();
    r.sees(frame());
    r.press(W.hide);
    expect([r.pictures(), r.line(), macViewer.now().chat]).toEqual([0, true, 0]);
    expect(r.names()).toEqual([W.show]);
    r.press(W.show);
    expect([r.pictures(), macViewer.now().chat]).toEqual([1, 1]);
  });

  it("#7267: leaves after ten seconds of other work and is back with the next look", () => {
    const r = row();
    r.sees(frame());
    const other = { word: null, needsYou: false, other: "w1" };
    r.now({ session: other });
    r.passes(OTHER_WORK_MS - 1);
    expect(r.pictures()).toBe(1);
    r.passes(1);
    expect([r.pictures(), r.line(), macViewer.now().chat]).toEqual([0, true, 0]);
    r.now({ session: session() });
    expect(r.pictures()).toBe(1);
  });

  it("#7267: a chat opened while the bot is at other work shows no picture, and asks for none", () => {
    const r = row({ session: { word: null, needsYou: false, other: "w1" } });
    r.sees(frame());
    expect([r.pictures(), macViewer.now().chat]).toEqual([0, 0]);
  });

  it("#7267: Stop takes the picture at once; Stopped stands for a second, then nothing", () => {
    const r = row();
    r.sees(frame());
    r.now({ session: null, state: "stopping" });
    expect([r.pictures(), r.line(), macViewer.now().chat]).toEqual([0, true, 0]);
    r.now({ session: null, state: "stopped" });
    expect([r.pictures(), r.word(), r.line()]).toEqual([0, "Stopped", false]);
    r.passes(STOPPED_MS);
    expect([r.pictures(), r.word(), r.line()]).toEqual([0, null, false]);
    // How it ended is the run's own to say.
    expect(said).toEqual([W.using("Otto", "this Mac")]);
  });

  it("#7267: the last picture goes at once when the run ends", () => {
    const r = row();
    r.sees(frame());
    r.now({ session: null, state: "completed" });
    expect([r.pictures(), r.line(), macViewer.now().chat]).toEqual([0, false, 0]);
  });

  it("#7267: scrolling away stops asking for pictures even if the tab still has one", () => {
    let show!: (yes: boolean) => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
          show = (isIntersecting) => notify([{ isIntersecting }]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const r = row();
    expect(macViewer.now().chat).toBe(0);
    act(() => show(true));
    expect(macViewer.now().chat).toBe(1);
    r.sees(frame());
    expect(r.pictures()).toBe(1);
    act(() => show(false));
    expect([macViewer.now().chat, r.pictures()]).toEqual([0, 0]);
    r.passes(9000);
    r.sees(frame());
    expect([macViewer.now().chat, r.pictures()]).toEqual([0, 0]);
    act(() => show(true));
    expect(macViewer.now().chat).toBe(1);
    act(() => tree!.unmount());
    tree = null;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("#7267: says who has control, and when the bot has it again", () => {
    const r = row();
    r.sees(frame());
    r.sees(frame({ control: true }));
    expect(r.word()).toBe("Paused");
    r.sees(frame());
    r.sees(frame({ control: true, occupied: true }));
    expect(said).toEqual([
      W.using("Otto", "this Mac"),
      W.yours,
      W.back("Otto"),
      W.others("Otto", "this Mac"),
    ]);
  });
});
