// A draft that links a task no longer there says which link to take off, and goes once it is. The
// real composer, on a stand-in for the host that refuses a link as the engine's client does.
import {
  initialState,
  THREAD_DRAG_TYPE,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type SendLimits,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer, type Notice } from "../src/Composer.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
});

const none = () => {};
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
const GONE = "That thread is no longer there.";
const NOT_READ = "Its linked chats couldn't be read. Send it again.";
const NOTE = "Remove the unavailable link to send. To link another chat, type @.";
const NAMED = "Remove the unavailable link “Order” to send. To link another chat, type @.";
const WORDS = "Check this count";
const gone = (taskId: string) => Object.assign(new Error(GONE), { taskId, linkState: "gone" });

/** `botId`: another bot's; Ada's without. */
type Row = { key: string; title: string; botId?: string };
const PLAN: Row = { key: "t1", title: "Dispatch" };
const BEDS: Row = { key: "t9", title: "Beds" };
const ORDER: Row = { key: "old", title: "Order" };
/** Another task with the lost one's name, which is never read, named or linked for it. */
const NAMESAKE: Row = { key: "new", title: "Order" };

/** The chat `t1`, its draft linking the tasks `links`, on an engine whose list holds `tasks`. */
async function box(links: string[], tasks: Row[], limits: SendLimits | null = null) {
  const engine = crypto.randomUUID();
  kept.set(`clawtrate.draft.engine:${engine}|t1`, WORDS);
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(links));
  const now = { gatewayId: engine, target: 0, connectedAt: 1 };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  let state = {
    ...initialState,
    connection: { ...initialState.connection, ...may, ...now },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: now },
    tasksByBot: { ada: tasks },
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const host = {
    asked: [] as string[],
    sent: [] as Extract<BridgeCommand, { type: "sendMessage" }>[],
    said: [] as Omit<Notice, "id">[],
    answer: async (): Promise<unknown> => ({ messageId: "m2" }),
  };
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    if (command.type === "linkTasks") {
      host.asked.push(...command.keys);
      if (state.discovery.tasksRead?.connectedAt !== state.connection.connectedAt)
        throw new Error(NOT_READ);
      const listed = state.tasksByBot.ada!;
      return command.keys.map((key) => {
        const task = listed.find((each) => each.key === key);
        if (!task) throw gone(key);
        return { link: { gateway: engine, key }, title: task.title };
      });
    }
    if (command.type !== "sendMessage") return {};
    host.sent.push(command);
    return host.answer();
  };
  const bridge = {
    ...{ getState: () => state, info: { kind: "desktop" }, invoke, send: invoke },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ClawtrateBridge;
  const transcript = { items: [], runs: [], outbox: [], questions: [], pendingCards: [] };
  const Chat = () =>
    createElement(ThreadLinksContext, {
      value: {
        ...{ engine: true, gatewayId: engine, bot: none },
        tasks: useClawtrateState().tasksByBot.ada!.map((task) => ({
          ...task,
          botId: task.botId ?? "ada",
        })),
      } as never,
      children: createElement(Composer, {
        ...{ bot: { id: "ada", name: "Ada" }, gateway: `engine:${engine}`, gatewayId: engine },
        ...{ taskKey: "t1", transcript, connected: true, canAnswer: true, newTasks: true },
        ...{ notesHost: {}, quoteWrap: {}, notices: [], limits },
        ...{ focusRef: { current: null }, onAnnounce: none, onReview: none },
        ...{ onNotice: (notice: Omit<Notice, "id">) => void host.said.push(notice) },
        ...{ onDismissNotice: none, onClearNotices: none },
      } as unknown as ComponentProps<typeof Composer>),
    });
  let tree!: ReturnType<typeof create>;
  const page = createElement(BridgeProvider, { bridge, children: createElement(Chat) });
  await act(() => void (tree = create(page)));
  await settled();
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
      value: string;
      onKeyDown(event: unknown): void;
    };
  const chips = () =>
    tree.root.findAll(({ type, props }) => type === "li" && props["data-testid"] === "thread-chip");
  /** A chip's title and what became of its task. */
  const face = (chip: Instance) =>
    chip
      .findAll(({ type }) => type === "b" || type === "span")
      .map(textOf)
      .join(": ");
  return {
    ...{ engine, host, words: () => field().value },
    chips: () => chips().map(face),
    marked: () =>
      chips()
        .filter(({ props }) => props["data-tone"] === "danger")
        .map(face),
    notes: () => tree.root.findAllByProps({ role: "status" }).map(textOf),
    /** Every line under the draft, the one about its links included. */
    lines: () => tree.root.findAllByProps({ className: "attachments-note" }).map(textOf),
    async change(next: (state: ClawtrateState) => ClawtrateState) {
      state = next(state);
      await act(() => listeners.forEach((listener) => listener()));
      await settled();
    },
    list(rows: Row[]) {
      return this.change((was) => ({ ...was, tasksByBot: { ada: rows as never } }));
    },
    async press() {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
      await settled();
    },
    async takeOff(name: string) {
      const [button] = tree.root.findAllByProps({ "aria-label": `Remove ${name}` });
      await act(() => (button!.props.onClick as () => void)());
      await settled();
    },
    /** Another task's row dropped on the box, as the person chooses one instead. */
    async add({ key, title }: Row) {
      const [target] = tree.root.findAll(({ type, props }) => type === "div" && !!props.onDrop);
      const data = `[${title}](clawtrate://thread/${engine}/${key})`;
      const dataTransfer = { types: [THREAD_DRAG_TYPE], getData: () => data };
      const drop = target!.props.onDrop as (event: unknown) => void;
      await act(async () => drop({ dataTransfer, preventDefault: none }));
      await settled();
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#6482: a draft whose linked task was already gone says which link to remove, and then goes once", async () => {
  const at = await box(["old", "t9"], [PLAN, NAMESAKE, BEDS]);
  expect(at.notes()).toEqual([NOTE]);
  expect(at.marked()).toEqual(["Task: No longer available"]);
  await at.press();
  await at.press();
  expect(at.host.sent).toEqual([]);
  expect(at.host.said).toEqual([]);
  expect(at.notes()).toEqual([NOTE]);
  expect(at.words()).toBe(WORDS);
  expect(at.chips()).toHaveLength(2);
  await at.takeOff("Task");
  expect(at.notes()).toEqual([]);
  expect(at.marked()).toEqual([]);
  expect(at.words()).toBe(WORDS);
  // Taking it off sends nothing by itself.
  expect(at.host.sent).toEqual([]);
  await at.press();
  await at.press();
  expect(at.host.sent).toMatchObject([
    { text: `${WORDS}\n\n[Beds](clawtrate://thread/${at.engine}/t9)`, linkKeys: ["t9"] },
  ]);
  expect(at.host.asked).not.toContain("new");
  await at.close();
});

it("#6482: a task removed while its message is sent is named on the link to replace, and never swapped for its namesake", async () => {
  const at = await box(["old", "t9"], [PLAN, ORDER, NAMESAKE, BEDS]);
  expect(at.notes()).toEqual([]);
  const answer = Promise.withResolvers<unknown>();
  at.host.answer = () => answer.promise;
  await at.press();
  expect(at.host.sent.map(({ linkKeys }) => linkKeys)).toEqual([["old", "t9"]]);
  // The engine's refusal is here before the list without that task.
  await act(async () => answer.reject(gone("old")));
  await settled();
  expect(at.notes()).toEqual([NAMED]);
  await at.list([PLAN, NAMESAKE, BEDS]);
  expect(at.notes()).toEqual([NAMED]);
  expect(at.marked()).toEqual(["Order: No longer there"]);
  expect(at.words()).toBe(WORDS);
  expect(at.chips()).toHaveLength(2);
  await at.press();
  expect(at.host.sent).toHaveLength(1);
  at.host.answer = async () => ({ messageId: "m2" });
  await at.takeOff("Order");
  await at.add({ key: "count", title: "Not listed" });
  expect(at.chips()).toHaveLength(1);
  await at.list([PLAN, NAMESAKE, BEDS, { key: "count", title: "Count" }]);
  await at.add({ key: "count", title: "Count" });
  expect(at.host.sent).toHaveLength(1);
  await at.press();
  await at.press();
  expect(at.host.sent.slice(1).map(({ linkKeys }) => linkKeys)).toEqual([["t9", "count"]]);
  expect(at.host.asked).not.toContain("new");
  await at.close();
});

it("#6479 #6482: beside a link that is gone, only one the message can go with is said to be shared", async () => {
  const shares =
    "Sending this link may let Ada read another bot's chat, including later messages. You can unlink it.";
  const two = await box(["old", "t9"], [PLAN, { ...BEDS, botId: "otto" }]);
  expect(two.notes()).toEqual([shares, NOTE]);
  await two.takeOff("Task");
  expect(two.notes()).toEqual([shares]);
  await two.close();
  // Refused while the list still holds it.
  const one = await box(["old"], [PLAN, { ...ORDER, botId: "otto" }]);
  expect(one.notes()).toEqual([shares]);
  one.host.answer = () => Promise.reject(gone("old"));
  await one.press();
  expect(one.notes()).toEqual([NAMED]);
  await one.close();
});

it("#6482: while the list is still arriving no link is called gone, and the same send works after it", async () => {
  const at = await box(["t9"], [PLAN]);
  expect(at.notes()).toEqual([NOTE]);
  // Connected again: the list shown is the one from before.
  await at.change((was) => ({ ...was, connection: { ...was.connection, connectedAt: 2 } }));
  expect(at.notes()).toEqual([]);
  expect(at.marked()).toEqual([]);
  await at.press();
  expect(at.host.said).toMatchObject([{ reason: NOT_READ }]);
  expect(at.marked()).toEqual([]);
  expect(at.words()).toBe(WORDS);
  await at.change((was) => ({
    ...was,
    discovery: { ...was.discovery, tasksRead: { ...was.discovery.tasksRead!, connectedAt: 2 } },
    tasksByBot: { ada: [PLAN, BEDS] as never },
  }));
  expect(at.notes()).toEqual([]);
  await at.press();
  expect(at.host.sent.map(({ linkKeys }) => linkKeys)).toEqual([["t9"]]);
  await at.close();
});

it("#6482: with the connection lost a missing link says nothing, and several gone share one line", async () => {
  const at = await box(["old", "older", "t9"], [PLAN, BEDS]);
  expect(at.notes()).toEqual([
    "Remove the unavailable links to send. To link other chats, type @.",
  ]);
  expect(at.marked()).toHaveLength(2);
  const as = (status: "reconnecting" | "connected") =>
    at.change((was) => ({ ...was, connection: { ...was.connection, status } }));
  await as("reconnecting");
  expect(at.notes()).toEqual([]);
  expect(at.marked()).toEqual([]);
  await as("connected");
  expect(at.marked()).toHaveLength(2);
  await at.close();
});

it("#6482: a draft with a missing link that is also too large says both, each once", async () => {
  const small = { imageBytes: 1000, fileBytes: 1000, payloadBytes: 40, files: 4 };
  const at = await box(["old"], [PLAN], small);
  expect(at.lines()).toEqual([
    NOTE,
    expect.stringMatching(/ to send with its files\. A message can carry up to 40 bytes\.$/),
  ]);
  await at.press();
  expect(at.lines()).toHaveLength(2);
  expect(at.host.sent).toEqual([]);
  await at.close();
});
