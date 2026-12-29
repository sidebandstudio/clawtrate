// A file added to a message stays in its box until it is sent, taken off or goes with its chat, and
// one that was lost says so before Send. The real composer, on a stand-in for the host whose files
// wait in the app's own store, by a clock the test moves.
import {
  AttachmentStore,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ENGINE_ATTACHMENTS } from "../../engine-client/src/index.ts";
import { forgetBot, forgetComputer } from "../src/bots/forget-typed.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer, type AttachFiles } from "../src/Composer.tsx";
import { forgetWords } from "../src/kept-drafts.ts";
import { followHeldFiles } from "../src/kept-files.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { botRestored, taskDeleted } from "../src/unsent-here.ts";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
beforeEach(() => {
  // The store's and the page's own clock, and the page's look each minute.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  kept.clear();
});

const none = () => {};
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
/** Waits for what the page does by itself, by no clock the test moves. */
async function until(check: () => boolean, what: string) {
  for (let look = 0; look < 200; look += 1) {
    if (check()) return;
    await settled();
  }
  throw new Error(`never came: ${what}`);
}
/** Lets `count` minutes pass, the page looking after its files in each. */
async function minutes(count: number) {
  for (let minute = 0; minute < count; minute += 1) {
    await act(async () => void vi.advanceTimersByTime(60_000));
    await settled();
  }
}

let ids = 0;
let engines = 0;
/** An engine of the test's own, so none sees another's drafts. */
const engineId = () => `files-${++engines}`;

/** The host: what it holds, with the time limit a browser's page has, and what it was asked. */
function hostOf(write?: Promise<void>) {
  const store = new AttachmentStore({ newId: () => `file-${++ids}`, ...ENGINE_ATTACHMENTS });
  const held: string[] = [];
  const sent: BridgeCommand[] = [];
  const host = {
    store,
    sent,
    /** How often a file was handed over. */
    handed: 0,
    /** The computer in front, and each file by the one it was handed over on, as the desktop keeps it. */
    front: "mac",
    keptOn: [] as [string, string][],
    /** What the host waits for before it takes a file. */
    wait: undefined as Promise<unknown> | undefined,
    /** What the engine waits for before it says which chats a message links. */
    linking: undefined as Promise<unknown> | undefined,
    /** What the engine makes of a message. */
    answer: async (): Promise<unknown> => ({ messageId: "m2" }),
    /** The files it still holds. */
    holds: () => held.filter((id) => store.missing([id]).length === 0),
    messages: () => sent.flatMap((each) => (each.type === "sendMessage" ? [each] : [])),
  };
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    if (command.type === "linkTasks") {
      await host.linking;
      return command.keys.map((key) => ({ link: { gateway: "", key }, title: "Beds" }));
    }
    sent.push(command);
    if (command.type === "keepAttachments") return store.renew(command.attachmentIds);
    if (command.type === "storeAttachments") {
      if (!write) return null;
      await write;
      const there = command.attachmentIds.filter((id) => host.holds().includes(id));
      return { there, full: [] };
    }
    if (command.type === "releaseAttachments") return store.release(command.attachmentIds);
    return command.type === "sendMessage" ? host.answer() : {};
  };
  const attach = async (file: { name: string; type: string; data: ArrayBuffer }) => {
    host.handed += 1;
    await host.wait;
    const meta = { fileName: file.name, mimeType: file.type };
    const encode = () => Buffer.from(file.data).toString("base64");
    const info = store.add(meta, file.data.byteLength, encode);
    host.keptOn.push([file.name, host.front]);
    held.push(info.id);
    return info;
  };
  return Object.assign(host, { invoke, attach });
}

/** The other chat a message may link. */
const TASKS = [{ key: "t9", title: "Beds" }];
/** The real composer of the chat `t1` of `engine`, on `host`. */
async function box(engine: string, host: ReturnType<typeof hostOf>) {
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: engine, ...may };
  const states = new Map<string, ClawtrateState>();
  /** What the app knows with that computer in front: the same object each time. */
  const stateNow = () => {
    const known = states.get(host.front);
    if (known) return known;
    const state = { ...initialState, connection, botHomeId: host.front } as ClawtrateState;
    states.set(host.front, state);
    return state;
  };
  const bridge = {
    ...{ getState: stateNow, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke: host.invoke, send: host.invoke, attach: host.attach },
  } as unknown as ClawtrateBridge;
  const attachFiles: { current: AttachFiles | null } = { current: null };
  const items = [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }];
  const transcript = { items, runs: [], outbox: [], questions: [], pendingCards: [] };
  let tree!: ReturnType<typeof create>;
  const said: string[] = [];
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { engine: true, gatewayId: engine, tasks: TASKS, bot: none } as never,
            children: createElement(Composer, {
              ...{ bot: { id: "ada", name: "Ada" }, gateway: `engine:${engine}` },
              ...{ gatewayId: engine, taskKey: "t1", transcript, connected: true, canAnswer: true },
              ...{ newTasks: true, notesHost: {}, quoteWrap: {}, notices: [], limits: null },
              ...{ focusRef: { current: null }, onReview: none, attachFiles },
              onAnnounce: (text: string) => void said.push(text),
              ...{ onNotice: none, onDismissNotice: none, onClearNotices: none },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  await settled();
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
      onKeyDown(event: unknown): void;
    };
  const chips = () =>
    tree.root.findAll(({ type, props }) => type === "li" && props.className === "chip").map(textOf);
  return {
    bridge,
    chips,
    /** What was announced. */
    said,
    /** Adds a file as a drop on the chat does, without waiting for the host to take it. */
    async drop(name: string, words = "Beds first.", type = "text/plain") {
      await this.give(new File([words], name, { type, lastModified: Date.now() }));
    },
    give: (file: File) => act(() => attachFiles.current!([file] as unknown as FileList)),
    async add(name: string, words?: string, type?: string) {
      const before = host.holds().length;
      await this.drop(name, words, type);
      await until(() => host.holds().length > before, `${name} held`);
      await settled();
    },
    async press() {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
      await settled();
    },
    async takeOff(name: string) {
      const [button] = tree.root.findAllByProps({ "aria-label": `Remove ${name}` });
      await act(() => (button!.props as unknown as { onClick(): void }).onClick());
      await settled();
    },
    close: () => act(() => tree.unmount()),
  };
}

const LOST = "Wasn't kept. Add it again.";

it.each([
  ["a picture pasted", "image.png", "image/png"],
  ["a file from the disk", "plan.txt", "text/plain"],
])(
  "#6052: %s waits for hours with something else on screen, and is sent as it was added",
  async (_, name, type) => {
    const [engine, host] = [engineId(), hostOf()];
    const at = await box(engine, host);
    const stop = followHeldFiles(at.bridge);
    await at.add(name, "Water the beds", type);
    // Settings, or another chat.
    await at.close();
    await minutes(150);
    const back = await box(engine, host);
    expect(back.chips()).toHaveLength(1);
    expect(back.chips()[0]).not.toContain(LOST);
    await back.press();
    const [message] = host.messages();
    const [file] = host.store.get(message!.attachmentIds);
    expect(file).toMatchObject({ fileName: name, mimeType: type });
    expect(Buffer.from(file!.content, "base64").toString()).toBe("Water the beds");
    stop();
    await back.close();
  },
);

it("#7110: a file still being read as another computer comes to the front stays with its chat, and goes with the next message there", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const at = await box(engine, host);
  const read = Promise.withResolvers<void>();
  const file = new File(["Water the beds"], "plan.txt", { type: "text/plain" });
  const bytes = file.arrayBuffer.bind(file);
  file.arrayBuffer = () => read.promise.then(bytes);
  await at.give(file);
  // A bot on another computer is opened, and the disk is done then.
  host.front = "studio";
  await at.close();
  await act(async () => read.resolve());
  await settled();
  expect(host.keptOn).toEqual([]);

  host.front = "mac";
  const back = await box(engine, host);
  await until(() => host.holds().length > 0, "the file held");
  await settled();
  expect(host.keptOn).toEqual([["plan.txt", "mac"]]);
  // One chip, with nothing wrong: this host never says that its copy is on disk.
  expect(back.chips()).toEqual(["plan.txtSaving…"]);
  await back.press();
  const [message] = host.messages();
  const [sent] = host.store.get(message!.attachmentIds);
  expect(Buffer.from(sent!.content, "base64").toString()).toBe("Water the beds");
  await back.close();
});

it("#6052: a file the host lost says so on its chip, with no press of Send", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const at = await box(engine, host);
  const stop = followHeldFiles(at.bridge);
  await at.add("plan.txt");
  await at.add("beds.txt");
  host.store.release([host.holds()[0]!]);
  await minutes(1);
  expect(at.chips()[0]).toContain(LOST);
  expect(at.chips()[1]).not.toContain(LOST);
  expect(host.messages()).toEqual([]);
  // Also in a chat that isn't on screen as it is lost.
  await at.close();
  host.store.release(host.holds());
  await minutes(1);
  const back = await box(engine, host);
  expect(back.chips().map((chip) => chip.includes(LOST))).toEqual([true, true]);
  stop();
  await back.close();
});

it("#6052: with no answer from the host, a file's chip stays as it is", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const at = await box(engine, host);
  const invoke = () => Promise.reject(new Error("Not connected."));
  const stop = followHeldFiles({ ...at.bridge, invoke } as ClawtrateBridge);
  await at.add("plan.txt");
  await minutes(3);
  expect(at.chips()[0]).not.toContain(LOST);
  stop();
  await at.close();
});

it("#6052: a file taken off its message is let go at once", async () => {
  const host = hostOf();
  const at = await box(engineId(), host);
  await at.add("plan.txt");
  await at.takeOff("plan.txt");
  expect(at.chips()).toEqual([]);
  expect(host.holds()).toEqual([]);
  await at.close();
});

it.each([
  ["first", 0, "map.txt, 1 of 2", "West gate shut."],
  ["second", 1, "map.txt, 2 of 2", "East gate open."],
])(
  "#6484: of two files with one name and size, the %s is taken off, and Send carries the other after a look at another chat",
  async (_, at, name, left) => {
    vi.setSystemTime(new Date(2026, 11, 20, 9, 14));
    const write = Promise.withResolvers<void>();
    const [engine, host] = [engineId(), hostOf(write.promise)];
    const before = await box(engine, host);
    // The shell normally follows the draft across both chats.
    onTestFinished(followHeldFiles(before.bridge));
    await before.add("map.txt", "East gate open.");
    await before.add("map.txt", "West gate shut.");
    await before.add("empty.txt", "");
    const [east, west, empty] = host.holds();
    // The host has all three files, but hasn't confirmed their copies on disk yet.
    expect(before.chips()).toEqual([
      "map.txt1 of 2Saving…",
      "map.txt2 of 2Saving…",
      "empty.txtSaving…",
    ]);
    await act(async () => write.resolve());
    expect(before.chips()).toEqual(["map.txt1 of 215 B", "map.txt2 of 215 B", "empty.txt0 B"]);
    // Another chat, and back.
    await before.close();
    const back = await box(engine, host);
    expect(back.chips()).toEqual(["map.txt1 of 215 B", "map.txt2 of 215 B", "empty.txt0 B"]);
    await back.takeOff(name);
    expect(back.said).toEqual([`Removed ${name}`]);
    expect(host.holds()).toEqual([at === 0 ? west : east, empty]);
    // Alone, it is a name and a size again.
    expect(back.chips()).toEqual(["map.txt15 B", "empty.txt0 B"]);
    await back.press();
    const [message] = host.messages();
    expect(message!.attachmentIds).toEqual([at === 0 ? west : east, empty]);
    const [file] = host.store.get(message!.attachmentIds);
    expect(Buffer.from(file!.content, "base64").toString()).toBe(left);
    await back.close();
  },
);

for (const [what, forget] of [
  ["chat", (engine: string) => forgetWords(engine, "t1")],
  ["bot", (engine: string) => forgetBot(engine, "ada", ["t1"])],
  ["computer", (engine: string) => forgetComputer(engine)],
] as const) {
  it.each([
    ["on screen", true],
    ["away", false],
  ])(`#6052: a message's file goes with its ${what}, the chat %s`, async (_, drawn) => {
    const [engine, host] = [engineId(), hostOf()];
    const at = await box(engine, host);
    const stop = followHeldFiles(at.bridge);
    await at.add("plan.txt");
    if (!drawn) await at.close();
    await act(() => forget(engine));
    await settled();
    expect(host.holds()).toEqual([]);
    if (drawn) {
      expect(at.chips()).toEqual([]);
      await at.close();
    }
    const again = await box(engine, host);
    expect(again.chips()).toEqual([]);
    stop();
    await again.close();
  });
}

it("#6052: a file stays while Undo brings its bot back, and is let go 15 minutes after the bot went", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const at = await box(engine, host);
  const stop = followHeldFiles(at.bridge);
  await at.add("plan.txt");
  await at.close();
  taskDeleted(engine, "t1", "ada");
  await minutes(14);
  expect(host.holds()).toHaveLength(1);
  botRestored(engine, "ada");
  await minutes(20);
  expect(host.holds()).toHaveLength(1);

  taskDeleted(engine, "t1", "ada");
  await minutes(17);
  expect(host.holds()).toEqual([]);
  // Brought back after all, the chat says what is missing.
  botRestored(engine, "ada");
  const back = await box(engine, host);
  expect(back.chips()[0]).toContain(LOST);
  stop();
  await back.close();
});

it.each([
  ["before the host has it", false],
  ["before the host has it, and its chat is opened again", true],
])("#6052: a file whose box goes %s is held once", async (_, reopened) => {
  const [engine, host] = [engineId(), hostOf()];
  const taking = Promise.withResolvers<void>();
  host.wait = taking.promise;
  const at = await box(engine, host);
  await at.drop("plan.txt");
  await until(() => host.handed === 1, "the file on its way");
  await at.close();
  const early = reopened ? await box(engine, host) : null;
  if (early) await until(() => host.handed === 2, "the file handed over again");
  await act(async () => taking.resolve());
  await settled();
  const back = early ?? (await box(engine, host));
  await settled();
  expect(host.holds()).toHaveLength(1);
  await back.press();
  expect(host.messages().map(({ attachmentIds }) => attachmentIds)).toEqual([host.holds()]);
  await back.close();
});

it("#6052: a message refused after its chat was deleted leaves no file behind", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const answer = Promise.withResolvers<unknown>();
  host.answer = () => answer.promise;
  const at = await box(engine, host);
  await at.add("plan.txt");
  await at.press();
  expect(host.messages()).toHaveLength(1);
  await act(() => forgetWords(engine, "t1"));
  await act(async () => answer.reject(new Error("That chat is gone.")));
  await settled();
  expect(host.holds()).toEqual([]);
  await at.close();
});

it("#6134: a file found lost while its message is made ready goes with it, and is back once", async () => {
  const [engine, host] = [engineId(), hostOf()];
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  host.linking = read.promise;
  const answer = Promise.withResolvers<unknown>();
  host.answer = () => answer.promise;
  const at = await box(engine, host);
  const stop = followHeldFiles(at.bridge);
  await at.add("plan.txt");
  await at.press();
  expect(host.messages()).toEqual([]);
  host.store.release(host.holds());
  await minutes(1);
  expect(at.chips().filter((chip) => chip.includes("plan.txt"))).toHaveLength(1);
  await act(async () => read.resolve());
  await settled();
  expect(host.messages()).toHaveLength(1);
  expect(at.chips().filter((chip) => chip.includes("plan.txt"))).toEqual([]);
  await act(async () => answer.reject(new Error("A file is no longer available; add it again.")));
  await settled();
  expect(at.chips().filter((chip) => chip.includes("plan.txt"))).toHaveLength(1);
  stop();
  await at.close();
});
