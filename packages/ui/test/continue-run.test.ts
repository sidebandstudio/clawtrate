// Continue on a run that a restart cut off (#9527): who sees it and when, and what a press sends.
import {
  emptyActivity,
  initialState,
  newRun,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { continueId } from "../src/continue-id.ts";
import { RunEnding } from "../src/LiveTurn.tsx";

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

const NOW = 1_795_000_000_000;
const KEY = "task-1";
const OTTO = { id: "otto", name: "Otto" };
let runs = 0;

/** A run that `over` says more of; by default one that a restart cut off part way. */
const ended = (over: Partial<Run> = {}): Run => ({
  ...newRun(`run-${++runs}`, { state: "running", origin: "gateway", bound: true }, NOW),
  state: "stopped",
  outcomeKnown: true,
  anchorItemId: "m1",
  startedAt: NOW,
  endedAt: NOW + 60_000,
  restarted: true,
  recovery: { outcome: "unknown" } as NonNullable<Run["recovery"]>,
  ...over,
});

const chat = (...list: Run[]) =>
  ({
    ...emptyActivity,
    ...{ sessionKey: KEY, status: "ready", loadedAt: NOW, error: null, hasMore: false },
    items: [{ id: "m1", role: "user", text: "Tidy the notes" }],
    ...{ runs: list, outbox: [] },
  }) as unknown as Transcript;

const sentRow = (status: string) => [{ id: "out", text: "Hi", status }] as never;

/** The ending of `run` as one device draws it; `answer` is what the engine says to each send. */
async function device(
  run: Run,
  answer: () => Promise<unknown> = async () => ({ messageId: "m2" }),
) {
  const sent: Extract<BridgeCommand, { type: "sendMessage" }>[] = [];
  const listeners = new Set<() => void>();
  let state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, connectedAt: NOW, canOperate: true },
    },
    bots: [OTTO],
    tasksByBot: { [OTTO.id]: [{ key: KEY, title: "Notes" }] },
    transcripts: { [KEY]: chat(run) },
  } as unknown as ClawtrateState;
  const bridge = {
    info: { kind: "desktop", version: "test", engine: true },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: async () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "sendMessage") sent.push(command);
      return answer();
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(RunEnding, {
        ...{ run, bot: OTTO as never, taskKey: KEY },
        transcript: state.transcripts[KEY]!,
      }),
    });
  let renderer!: Renderer;
  await act(() => {
    renderer = create(view());
  });
  onTestFinished(() => act(() => renderer.unmount()));
  const set = (change: Partial<ClawtrateState>) =>
    act(() => {
      state = { ...state, ...change };
      for (const listener of listeners) listener();
      renderer.update(view());
    });
  return {
    sent,
    /** The button, when it is there. */
    button: () =>
      renderer.root.findAllByType("button").find((each) => each.props.children === "Continue"),
    /** Presses it `times` in one frame. */
    async press(times = 1) {
      const { onClick } = this.button()!.props as { onClick: () => void };
      await act(async () => {
        for (let n = 0; n < times; n += 1) onClick();
      });
    },
    error: () =>
      renderer.root
        .findAllByProps({ "data-testid": "continue-error" })
        .map((each) => (each.props.children as unknown[]).join("")),
    shows: (over: Partial<Transcript>) =>
      set({ transcripts: { [KEY]: { ...state.transcripts[KEY]!, ...over } } }),
    connection: (over: object) =>
      set({ connection: { ...state.connection, ...over } as ClawtrateState["connection"] }),
  };
}

it("#9527: a run cut off by a restart offers Continue, which sends nothing until it is pressed and then asks to go on", async () => {
  const run = ended();
  const mac = await device(run);
  expect(mac.button()!.props.disabled).toBe(false);
  expect(mac.sent).toEqual([]);
  await mac.press();
  expect(mac.sent).toEqual([
    {
      type: "sendMessage",
      key: KEY,
      text: "Go on where you left off. Check what is already done first.",
      mode: "auto",
      attachmentIds: [],
      sendId: continueId(run.id, 1),
    },
  ]);
});

it("#9527: two presses send one message, and two devices send theirs under one id", async () => {
  const run = ended();
  const [mac, other] = [await device(run), await device(run)];
  // Both were drawn before either heard of the other's press.
  await mac.press(2);
  expect(mac.button()!.props.disabled).toBe(true);
  expect(mac.sent).toHaveLength(1);
  expect(mac.sent[0]!.sendId).toMatch(/^message-send:[0-9a-f]{12}4[0-9a-f]{3}8[0-9a-f]{15}$/);
  expect(continueId(run.id, 1)).toBe(mac.sent[0]!.sendId);
  expect(continueId("another-run", 1)).not.toBe(mac.sent[0]!.sendId);
  await other.shows({ runs: [run] });
  expect(other.button()!.props.disabled).toBe(false);
});

it("#9527: Continue goes away once anything is sent or the bot works again, and isn't on an earlier run", async () => {
  const run = ended();
  const mac = await device(run);
  for (const status of ["sending", "queued"]) {
    await mac.shows({ outbox: sentRow(status) });
    expect(mac.button(), status).toBeUndefined();
  }
  // One that wasn't sent leaves the chat as it was.
  await mac.shows({ outbox: sentRow("failed") });
  expect(mac.button()).toBeDefined();
  await mac.shows({ outbox: [], runs: [run, ended({ state: "running" })] });
  expect(mac.button()).toBeUndefined();
  await mac.shows({ runs: [run, ended()] });
  expect(mac.button()).toBeUndefined();
});

it("#9527: a run the person stopped in the chat has no Continue", async () => {
  const mac = await device(ended({ restarted: undefined, recovery: undefined } as never));
  expect(mac.button()).toBeUndefined();
});

it("#9527: a send that failed says why and brings Continue back, and the next press is a new message", async () => {
  const run = ended();
  let refuse = true;
  const mac = await device(run, async () => {
    if (refuse) throw new Error("Otto is at its limit.");
    return { messageId: "m2" };
  });
  await mac.press();
  expect(mac.error()).toEqual(["Couldn't send it: Otto is at its limit."]);
  expect(mac.button()!.props.disabled).toBe(false);
  refuse = false;
  await mac.press();
  expect(mac.error()).toEqual([]);
  // The engine keeps its no to the first id for good.
  expect(mac.sent.map(({ sendId }) => sendId)).toEqual([1, 2].map((n) => continueId(run.id, n)));
});

it("#9527: a send that may have arrived goes under the same id again, so it can't be there twice", async () => {
  const run = ended();
  const mac = await device(run, async () => {
    throw Object.assign(new Error("It may have been sent."), { kind: "send-unsure" });
  });
  await mac.press();
  await mac.press();
  expect(mac.sent.map(({ sendId }) => sendId)).toEqual([1, 1].map((n) => continueId(run.id, n)));
});

it("#9527: a message taken back before the bot had it can be sent again with Continue", async () => {
  const run = ended();
  const mac = await device(run);
  await mac.press();
  await mac.shows({ outbox: sentRow("queued") });
  await mac.shows({ outbox: [] });
  expect(mac.button()!.props.disabled).toBe(false);
  await mac.press();
  expect(mac.sent.map(({ sendId }) => sendId)).toEqual([1, 2].map((n) => continueId(run.id, n)));
});

it("#9527: of two windows that press together, the one that gets no answer still loses its button, and has it again if the message is taken back", async () => {
  const mac = await device(ended(), () => new Promise(() => {}));
  await mac.press();
  expect(mac.button()!.props.disabled).toBe(true);
  await mac.shows({ outbox: sentRow("queued") });
  expect(mac.button()).toBeUndefined();
  await mac.shows({ outbox: [] });
  expect(mac.button()!.props.disabled).toBe(false);
});

it("#9527: Continue waits while the connection is away", async () => {
  const mac = await device(ended());
  await mac.connection({ status: "reconnecting" });
  // Who may send is known again with the connection: until then it is off or not there.
  expect(mac.button()?.props.disabled ?? true).toBe(true);
  await mac.connection({ status: "connected" });
  expect(mac.button()!.props.disabled).toBe(false);
});
