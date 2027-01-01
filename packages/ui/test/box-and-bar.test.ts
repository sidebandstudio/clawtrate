// The message box and the bar in its place, drawn in turn as they are in a chat whose bot starts and
// stops taking this person's messages (#3617): nothing they were writing is lost, and ⌘. and Escape
// stop the run there as in the box. The real composer on a real engine.
import {
  HostReplyLost,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { focusChat } from "../src/chat-focus.ts";
import { ClosedChat, type StopThere } from "../src/ClosedChat.tsx";
import { Composer, EDIT_WORDS } from "../src/Composer.tsx";
import { isKeptSend } from "../src/kept-sends.ts";
import { shelfMessages } from "../src/live.ts";
import { NO_ROOM_TO_SETTLE, takeBackBeforeSettling } from "../src/settle-waiting.ts";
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
      if (!command.look) await answered;
      return { ...(result as BridgeResultFor<TakeBack>), attachments: [FILE] };
    },
  } as ClawtrateBridge;
  const scope = `engine:${me.client.state.connection.gatewayId}`;
  let ended = false;
  const Here = ({ closed }: { closed: boolean }) => {
    const state = useClawtrateState();
    const transcript = state.transcripts[key];
    const { gatewayId } = state.connection;
    const run = ended ? undefined : transcript?.runs.find((each) => each.state === "waiting");
    const drawn = closed
      ? createElement(ClosedChat, {
          bot: "Ada",
          stop: run ? { name: "Stop Ada", command: { type: "stopRun", key, runId: run.id } } : null,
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
    loading: () => tree.root.findAll((node) => node.props["aria-busy"] === true).length > 0,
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
    /** Her question is skipped, as its card does it. */
    skip: () =>
      act(async () => {
        const asked = () => me.client.state.transcripts[key]!.questions[0]!;
        await me.apply({ type: "dismissQuestion", key, questionId: asked().id });
        await until(me.client, () => asked().status !== "pending");
      }),
    /** Her run has ended, as the bar is drawn next. */
    end: () => void (ended = true),
    cancel: (detail = 1) =>
      act(async () => {
        const [line] = tree.root.findAllByProps({ "data-testid": "editing-waiting" });
        const [cancel] = line!.findAll((node) => node.type === "button");
        (cancel!.props.onClick as (event: object) => void)({ detail });
      }),
    waiting: () => shelfMessages(me.client.state.transcripts[key]).length,
  };
}

it("#3617: when a bot stops taking a person's messages as they write, their draft, its waiting file and the message they are editing are all there when the box is back", async () => {
  const here = await chat();
  await here.type("Half a thought");
  await here.attach(new File(["soil"], "soil.txt", { type: "text/plain" }));
  const has = (name: string) => here.all().some((each) => each.includes(name));
  await waitUntil(() => has("soil.txt") && !here.loading(), "its file");
  await here.edit();
  await waitUntil(() => here.waiting() === 0, "the message taken back");
  // The box goes before the message is in it.
  await here.draw("bar");
  expect(here.text()).toBeUndefined();
  await here.answer();
  // With no box, the bar says that it is edited (#6500).
  await waitUntil(() => has(EDIT_WORDS.line), "the line");
  await here.draw("box");
  expect([here.text(), has("beds.txt"), has("soil.txt")]).toEqual(["Then the pots.", true, false]);
  await here.cancel();
  expect([here.text(), has("beds.txt"), has("soil.txt")]).toEqual(["Half a thought", false, true]);
});

/** The browser's storage, whose names can be read. */
const storage = () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
  return kept;
};

it("#3617: a waiting message edited on the bar is kept with its file, beside the draft and never in it", async () => {
  const kept = storage();
  const here = await chat();
  await here.type("Half a thought");
  await here.draw("bar");
  expect(here.waiting()).toBe(1);
  await here.edit();
  await here.answer();
  await waitUntil(() => here.all().includes(TAKEN_BACK_WORDS), "what became of it");
  expect(here.waiting()).toBe(0);
  await here.draw("box");
  expect(here.text()).toBe("Half a thought");
  expect([...kept.keys()].filter(isKeptSend)).toHaveLength(1);
  // While a question is open the empty box is for its answer. After that the message goes in.
  await here.type("");
  expect(here.text()).toBe("");
  expect([...kept.keys()].filter(isKeptSend)).toHaveLength(1);
  await here.skip();
  await waitUntil(() => here.text() === "Then the pots.", "the message in the box");
  expect(here.all().some((each) => each.includes("beds.txt"))).toBe(true);
  expect([...kept.keys()].filter(isKeptSend)).toEqual([]);
});

it("#6500: canceled with no box, a message the engine won't take again waits beside the draft, once", async () => {
  const kept = storage();
  const here = await chat();
  await here.type("Half a thought");
  await here.edit();
  await here.answer();
  await waitUntil(() => here.text() === "Then the pots.", "the message in the box");
  await here.draw("bar");
  // The engine never had the file this one is given back with.
  await here.cancel();
  const waiting = () =>
    [...kept].flatMap(([name, value]) => (isKeptSend(name) ? [JSON.parse(value)] : []));
  await waitUntil(() => waiting()[0]?.said !== undefined, "why it is back");
  expect(waiting()).toMatchObject([
    { text: "Then the pots.", said: { title: "Couldn't send this message." } },
  ]);
  expect(here.waiting()).toBe(0);
  await here.draw("box");
  expect(here.text()).toBe("Half a thought");
});

it("#6500: canceled with no box and nothing before it, the message stays beside the draft, and a second click does nothing", async () => {
  const kept = storage();
  const here = await chat();
  await here.type("Half a thought");
  await here.edit();
  await here.answer();
  await waitUntil(() => here.text() === "Then the pots.", "the message in the box");
  here.end();
  await here.draw("bar");
  await here.cancel(2);
  expect(here.all().some((each) => each.includes(EDIT_WORDS.line))).toBe(true);
  await here.cancel();
  expect(
    [...kept].flatMap(([name, value]) => (isKeptSend(name) ? [JSON.parse(value)] : [])),
  ).toEqual([
    expect.objectContaining({
      ...{ text: "Then the pots.", canceled: true },
      said: { title: "Message taken back.", reason: null },
    }),
  ]);
  expect(here.waiting()).toBe(0);
  await here.draw("box");
  expect(here.text()).toBe("Half a thought");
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

it("with a bot that runs for nobody yet, the bar says why and whom to ask in place of who can use it", () => {
  const bridge = { getState: () => ({}), subscribe: () => () => {} } as unknown as ClawtrateBridge;
  const drawn = (why?: string) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ClosedChat, {
          ...{ bot: "Ada", stop: null, why, onAnnounce: () => {} },
          waiting: {
            ...{ messages: [], scope: null, offline: false, takesBack: true },
            place: { gatewayId: null, taskKey: "task-1", sessionId: undefined },
          },
        }),
      }),
    );
  const others = "only Managers and the owner can use it.";
  expect(drawn()).toContain(others);
  const why = "A Manager or the owner can choose another agent for Ada.";
  expect(drawn(why)).toContain(why);
  expect(drawn(why)).not.toContain(others);
});

it("#7144: with no room for a copy, Edit on the bar explains why the message still waits on the engine", async () => {
  const here = await chat();
  await here.type("Half a thought");
  await here.draw("bar");
  const store = globalThis.localStorage;
  vi.stubGlobal("localStorage", {
    ...store,
    setItem(name: string, value: string) {
      if (isKeptSend(name)) throw new Error("QuotaExceededError");
      store.setItem(name, value);
    },
  });
  await here.edit();
  await here.answer();
  await waitUntil(
    () => here.waiting() === 0 || here.all().some((line) => line.includes(NO_ROOM_TO_SETTLE)),
    "the answer to Edit",
  );
  expect(here.waiting()).toBe(1);
  expect(here.all().some((line) => line.includes(NO_ROOM_TO_SETTLE))).toBe(true);
  await here.draw("box");
  expect(here.text()).toBe("Half a thought");
});

it("#5884: a device with room for it only once has the words and the file of a message edited on the bar in the draft", async () => {
  const kept = new Map<string, string>();
  const names = (of: (name: string) => boolean) => [...kept.keys()].filter(of);
  const isDraft = (name: string) => name.startsWith("clawtrate.draft-entry.");
  const isFiles = (name: string) => name.startsWith("clawtrate.draft-engine-files.");
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if ((isDraft(name) || isFiles(name)) && names(isKeptSend).length > 0)
        throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => void kept.delete(name),
  });
  const here = await chat();
  await here.draw("bar");
  await here.edit();
  expect(names(isKeptSend)).toHaveLength(1);
  await here.answer();
  await waitUntil(() => names(isKeptSend).length === 0, "its copy let go");
  expect(names(isDraft).map((name) => kept.get(name))).toEqual(["null\nThen the pots."]);
  expect(names(isFiles).map((name) => JSON.parse(kept.get(name)!))).toEqual([[FILE]]);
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

it("#6649: with an answer to Stop and settle lost, the real engine's chat has both messages once, in order, on Reopen", async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
  const copies = () => [...kept.keys()].filter(isKeptSend);
  const here = await chat();
  const { real, me, key } = here;
  await here.type("Half a thought");
  const at = stamp(me.client);
  await act(async () => {
    await here.send("Then the path.");
    await until(me.client, () => here.waiting() === 2);
  });
  await here.draw("bar");
  // The engine takes the newest out, and its answer never comes.
  let lost = false;
  const losing = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      const answer = await real.invoke(command);
      if (command.type !== "takeBackMessage" || command.look || lost) return answer;
      lost = true;
      throw new HostReplyLost();
    },
  } as ClawtrateBridge;
  const settle = async () => {
    const waiting = await real.invoke({ type: "waitingToSettle", key, stamp: at });
    await takeBackBeforeSettling(losing, key, at, waiting);
  };
  await act(async () => {
    await expect(settle()).rejects.toThrow(new HostReplyLost().message);
    await settle();
    await real.invoke({ type: "archiveTask", key, stop: true, stamp: at });
  });
  expect(copies()).toHaveLength(2);
  await act(async () => {
    await real.invoke({ type: "restoreTask", key, stamp: at });
  });
  await here.draw("box");
  await waitUntil(() => copies().length === 0, "both back in the box");
  expect(here.text()).toBe("Then the pots.\n\nThen the path.\n\nHalf a thought");
  expect(here.waiting()).toBe(0);
});
