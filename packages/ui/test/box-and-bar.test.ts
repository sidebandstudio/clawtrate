// The message box and the bar in its place, drawn in turn as they are in a chat whose bot starts and
// stops taking this person's messages (#3617): nothing they were writing is lost, and ⌘. and Escape
// stop the run there as in the box. The real composer on a real engine.
import type { BridgeCommand, BridgeResultFor, ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { focusChat } from "../src/chat-focus.ts";
import { ClosedChat, type StopThere } from "../src/ClosedChat.tsx";
import { Composer } from "../src/Composer.tsx";
import { shelfMessages } from "../src/live.ts";
import { takeBackBeforeSettling } from "../src/settle-waiting.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { TAKEN_BACK_WORDS } from "../src/whose.ts";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => void vi.unstubAllGlobals());

type TakeBack = Extract<BridgeCommand, { type: "takeBackMessage" }>;
const ON_ENGINE = { gatewayId: null, tasks: [], open() {}, bot: () => null, engine: true };
const FILE = { id: "engine-file", fileName: "beds.txt", mimeType: "text/plain", sizeBytes: 4 };

/** Ada's chat, her run waiting on an answer, one message queued behind it. */
async function chat() {
  const waits = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" } as const;
  const { address } = await engine([[waits]]);
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, mode: "queue", attachmentIds: [], text });
  await send("Water the beds.");
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "waiting");
  await send("Then the pots.");
  await until(me.client, (state) => shelfMessages(state.transcripts[key]).length === 1);

  // What Edit answers waits for `answer`, and carries a file, as a message with one does.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      const result = await real.invoke(command);
      if (command.type !== "takeBackMessage") return result;
      await answered;
      return { ...(result as BridgeResultFor<TakeBack>), attachments: [FILE] };
    },
  } as ClawtrateBridge;
  const scope = `engine:${me.client.state.connection.gatewayId}`;
  const Here = ({ closed }: { closed: boolean }) => {
    const state = useClawtrateState();
    const transcript = state.transcripts[key];
    const { gatewayId } = state.connection;
    const drawn = closed
      ? createElement(ClosedChat, {
          bot: "Ada",
          stop: null,
          waiting: {
            messages: shelfMessages(transcript),
            scope,
            place: { gatewayId, taskKey: key, sessionId: transcript?.sessionId || undefined },
            offline: false,
            takesBack: true,
          },
          onAnnounce: () => {},
        })
      : createElement(Composer, {
          bot: state.bots.find((each) => each.id === ada)!,
          gateway: scope,
          gatewayId,
          taskKey: key,
          transcript,
          connected: true,
          notesHost: {} as HTMLElement,
          notices: [],
          needsYou: null,
          onReview: () => {},
          onNotice: () => {},
          onDismissNotice: () => {},
          onClearNotices: () => {},
          onAnnounce: () => {},
          focusRef: { current: null },
          limits: null,
          canAnswer: true,
        } satisfies ComponentProps<typeof Composer>);
    return createElement(ThreadLinksContext.Provider, { value: ON_ENGINE }, drawn);
  };
  const at = (closed: boolean) =>
    createElement(BridgeProvider, { bridge, children: createElement(Here, { closed }) });
  let tree!: Renderer;
  await act(() => {
    tree = create(at(false));
  });
  const field = () => tree.root.findAllByProps({ "data-testid": "composer-input" })[0];
  return {
    me,
    key,
    real,
    send,
    answer: () => act(async () => answer()),
    draw: (now: "box" | "bar") => act(() => tree.update(at(now === "bar"))),
    text: () => field()?.props.value,
    all: () => tree.root.findAll((node) => typeof node.type === "string").map(textOf),
    type: (value: string) =>
      act(() =>
        (field()!.props.onChange as (event: unknown) => void)({
          target: { value, selectionStart: value.length },
        }),
      ),
    attach: (file: File) =>
      act(() => {
        const input = tree.root.findAll((node) => node.type === "input" && !!node.props.multiple);
        (input[0]!.props.onChange as (event: unknown) => void)({
          target: { files: [file], value: "" },
        });
      }),
    edit: () =>
      act(async () => {
        const [edit] = tree.root.findAll(
          (node) => node.type === "button" && node.props.children === "Edit",
        );
        (edit!.props.onClick as () => void)();
      }),
    waiting: () => shelfMessages(me.client.state.transcripts[key]).length,
  };
}

it("#3617: when a bot stops taking a person's messages as they write, their draft, its waiting file and the message they are editing are all there when the box is back", async () => {
  const here = await chat();
  await here.type("Half a thought");
  await here.attach(new File(["soil"], "soil.txt", { type: "text/plain" }));
  await here.edit();
  await waitUntil(() => here.waiting() === 0, "the message taken back");
  // The box goes before the words are back in it.
  await here.draw("bar");
  expect(here.text()).toBeUndefined();
  await here.answer();
  await here.draw("box");
  expect(here.text()).toBe("Then the pots.\n\nHalf a thought");
  for (const name of ["soil.txt", "beds.txt"])
    expect(here.all().some((each) => each.includes(name))).toBe(true);
});

it("#3617: a waiting message edited on the bar is kept as the draft, ahead of what it held, with both files", async () => {
  const here = await chat();
  await here.type("Half a thought");
  await here.attach(new File(["soil"], "soil.txt", { type: "text/plain" }));
  await here.draw("bar");
  expect(here.waiting()).toBe(1);
  await here.edit();
  await here.answer();
  await waitUntil(() => here.all().includes(TAKEN_BACK_WORDS), "what became of it");
  await here.draw("box");
  expect(here.text()).toBe("Then the pots.\n\nHalf a thought");
  for (const name of ["soil.txt", "beds.txt"])
    expect(here.all().some((each) => each.includes(name))).toBe(true);
});

it("#3617: the keyboard goes to the bar where it would have gone to the box", () => {
  const taken: string[] = [];
  const page = (there: readonly string[]) => {
    const at = (name: string) => ({
      isConnected: true,
      closest: () => null,
      getClientRects: () => [{}],
      focus: () => taken.push(name),
    });
    const querySelector = (name: string) => (there.includes(name) ? at(name) : null);
    vi.stubGlobal("document", { activeElement: null, body: {}, querySelector });
    focusChat();
  };
  const [box, bar, others, title] = [
    ".composer-input",
    '[data-testid="closed-chat"]',
    '[data-testid="others-chat"]',
    ".conversation h1",
  ] as const;
  page([title, bar]);
  page([title, others]);
  page([title, box]);
  expect(taken).toEqual([bar, others, box]);
});

it("#3617: ⌘. and Escape stop the run from the bar, and nothing while none runs", async () => {
  const pressed = new Set<(event: unknown) => void>();
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      type === "keydown" && pressed.add(listener),
    removeEventListener: (_type: string, listener: (event: unknown) => void) =>
      pressed.delete(listener),
  });
  const body = {};
  const page = { ...document, body, querySelector: () => null, querySelectorAll: () => [] };
  vi.stubGlobal("document", page);
  const sent: BridgeCommand[] = [];
  const bridge = {
    getState: () => ({}),
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => void sent.push(command),
  } as unknown as ClawtrateBridge;
  const stop: StopThere = {
    name: "Stop Ada",
    command: { type: "stopRun", key: "task-1", runId: "run-1" },
  };
  const at = (now: StopThere | null) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ClosedChat, {
        bot: "Ada",
        stop: now,
        waiting: {
          messages: [],
          scope: null,
          place: { gatewayId: null, taskKey: "task-1", sessionId: undefined },
          offline: false,
          takesBack: true,
        },
        onAnnounce: () => {},
      }),
    });
  const inside = {};
  const bar = {
    isConnected: true,
    closest: () => null,
    checkVisibility: () => true,
    focus: () => {},
    contains: (node: unknown) => node === inside,
  };
  let tree!: Renderer & { root: Instance };
  await act(() => {
    tree = create(at(stop), { createNodeMock: () => bar });
  });
  const press = async (key: string, target: unknown, more = {}) => {
    const event = { key, target, preventDefault() {}, repeat: false, keyCode: 0, ...more };
    await act(async () => [...pressed].forEach((listener) => listener(event)));
    return sent.splice(0).length;
  };
  const command = { metaKey: true, ctrlKey: true };
  const elsewhere = {};
  expect(await press(".", elsewhere, command)).toBe(1);
  expect(await press(".", elsewhere)).toBe(0);
  expect(await press("Escape", body)).toBe(1);
  expect(await press("Escape", inside)).toBe(1);
  // With the keyboard in another field Escape is that field's, and a held key stops nothing.
  expect(await press("Escape", elsewhere)).toBe(0);
  expect(await press("Escape", body, { repeat: true })).toBe(0);
  await act(() => tree.update(at(null)));
  expect(await press(".", elsewhere, command)).toBe(0);
  await act(() => tree.unmount());
  expect(pressed.size).toBe(0);
});

it("#5883: an open box shows two returned messages ahead of the draft and keeps them on Reopen", async () => {
  const here = await chat();
  const { real, me, key } = here;
  await here.type("Half a thought");
  const at = stamp(me.client);
  await act(async () => {
    await here.send("Then the path.");
    await until(me.client, () => here.waiting() === 2);
    const waiting = await real.invoke({ type: "waitingToSettle", key, stamp: at });
    expect(waiting.count).toBe(2);
    await takeBackBeforeSettling(real, key, at, waiting);
  });
  const words = "Then the pots.\n\nThen the path.\n\nHalf a thought";
  expect(here.text()).toBe(words);
  await act(async () => {
    await real.invoke({ type: "archiveTask", key, stop: true, stamp: at });
  });
  await here.draw("bar");
  expect(here.text()).toBeUndefined();
  await act(async () => {
    await real.invoke({ type: "restoreTask", key, stamp: at });
  });
  await here.draw("box");
  expect(here.text()).toBe(words);
  expect(here.waiting()).toBe(0);
});
