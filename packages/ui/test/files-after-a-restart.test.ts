// A message's files stay on this device until the engine has them, also over an app that ended:
// with the message in its box, on its way, or waiting for its box. The real composer and the store
// the desktop app keeps them in, on a folder of the test's own; the engine's answers are a stand-in.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerWaitingFiles, WindowFiles } from "../../../apps/desktop/src/host/waiting-files.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import type { AttachFiles, Composer } from "../src/Composer.tsx";
import { act, create, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

setUpRailWorld();
/** The browser's storage: what outlives the app with the folder of files. */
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
let engines = 0;
/** An engine of the test's own, by its id. */
const engineId = () => `restart-${++engines}`;
const folder = () => join(tempDir("kept-files-"), "waiting-files");
const inFolder = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The browser's locks of one page: all are let go of as it ends. */
function locksOfAPage() {
  const held = new Set<string>();
  return {
    async request(name: string, ...rest: unknown[]) {
      const take = rest.at(-1) as (lock: object | null) => unknown;
      if (held.has(name)) return take(null);
      held.add(name);
      try {
        return await take({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

const items = [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }];
const QUIET = { items, runs: [], outbox: [], questions: [], pendingCards: [] } as object;
/** A chat whose bot asks something, a secret or not. */
function asking(secret: boolean): object {
  const event = (sequence: number, kind: string, payload: object) =>
    ({
      ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
      ...{ kind, payload, occurredAt: sequence },
    }) as never;
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
    task: { id: "t1", botId: "ada", title: "Garden", status: "waiting", waitingFor: "question" },
    ...{ messages: [], turns: [], items: [], requests: [] },
  } as never);
  const asked = applyEvents(empty, [
    event(1, "message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
    }),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
    event(3, "request.changed", {
      ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which key?" },
      ...{ options: [], status: "open", ...(secret && { secret }) },
    }),
  ]);
  return transcriptOf("t1", asked, 50);
}

/** The app as it starts on `dir`, null for a disk that takes no file, with the storage as it is. */
async function start(engine: string, dir: string | null) {
  vi.resetModules();
  const { platform, userAgent, language, languages } = globalThis.navigator;
  const locks = locksOfAPage();
  vi.stubGlobal("navigator", { platform, userAgent, language, languages, locks });
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Composer: Box } = await import("../src/Composer.tsx");
  const { forgetBot, forgetComputer } = await import("../src/bots/forget-typed.ts");
  const { forgetWords, readDraft } = await import("../src/kept-drafts.ts");
  const { followHeldFiles } = await import("../src/kept-files.ts");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  const { useUnsentHere } = await import("../src/unsent-here.ts");
  const files = new WindowFiles();
  if (dir !== null) files.keepIn(dir);
  const asked: BridgeCommand[] = [];
  /** Each message that went, with its files as the engine got them. */
  const sent: { text: string; files: string[] }[] = [];
  const app = {
    files,
    asked,
    sent,
    /** What the engine makes of a message. */
    answer: async (): Promise<unknown> => ({ messageId: "m2" }),
    /** What it says became of one that an app which ended had on its way. */
    found: "not-sent",
    forget: {
      chat: () => forgetWords(engine, "t1"),
      bot: () => forgetBot(engine, "ada", ["t1"]),
      computer: () => forgetComputer(engine),
    },
    chat,
    quit,
  };
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    asked.push(command);
    const waiting = answerWaitingFiles(command, files, () => false);
    if (waiting) return waiting.answer;
    switch (command.type) {
      case "listArchived":
        return { tasks: [], more: false };
      case "readComposerMenu":
        return [];
      case "findSent":
        return { found: app.found };
      case "releaseAttachments":
        return files.release(command.attachmentIds);
      case "sendMessage": {
        const ids = command.attachmentIds ?? [];
        files.bring(ids, 1);
        const bytes = files.get(ids).map(({ content }) => Buffer.from(content, "base64"));
        sent.push({ text: command.text, files: bytes.map(String) });
        const made = await app.answer();
        files.release(ids);
        return made;
      }
      default:
        return {};
    }
  };
  const attach = async (file: { name: string; type: string; data: ArrayBuffer }) => {
    const meta = { fileName: file.name, mimeType: file.type };
    const encode = () => Buffer.from(file.data).toString("base64");
    return files.add(meta, file.data.byteLength, encode, undefined, 1);
  };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: engine, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke, send: invoke, attach },
  } as unknown as ClawtrateBridge;
  const stop = followHeldFiles(bridge);
  const open = new Set<ReturnType<typeof create>>();

  /** The box of the chat `key`, and what a restart would say it discards. */
  async function chat(key = "t1", transcript = QUIET) {
    const attachFiles: { current: AttachFiles | null } = { current: null };
    const Lost = () => createElement("output", {}, `${useUnsentHere().files}`);
    const draw = (now: object) =>
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ThreadLinksContext, {
          value: { engine: true, gatewayId: engine, tasks: [], bot: none } as never,
          children: [
            createElement(Lost, { key: "lost" }),
            createElement(Box, {
              key: "box",
              ...{ bot: { id: "ada", name: "Ada" }, gateway: `engine:${engine}` },
              ...{ gatewayId: engine, taskKey: key, transcript: now, connected: true },
              ...{ canAnswer: true, newTasks: true, notesHost: {}, quoteWrap: {}, notices: [] },
              ...{ limits: null, focusRef: { current: null }, attachFiles, onAnnounce: none },
              ...{ onReview: none, onNotice: none, onDismissNotice: none, onClearNotices: none },
            } as unknown as ComponentProps<typeof Composer>),
          ],
        }),
      });
    let tree!: ReturnType<typeof create>;
    await act(() => void (tree = create(draw(transcript))));
    open.add(tree);
    await settled();
    type Field = { onChange(event: unknown): void; onKeyDown(event: unknown): void };
    const field = () =>
      tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
    const chips = () =>
      tree.root
        .findAll(({ type, props }) => type === "li" && props.className === "chip")
        .map(textOf);
    /** How many files a restart would discard. */
    const loses = () => Number(textOf(tree.root.findAll(({ type }) => type === "output")[0]!));
    return {
      chips,
      words: () => readDraft(`engine:${engine}|${key}`),
      has: (words: string) =>
        JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()).includes(words),
      ask: async (now: object) => {
        await act(() => tree.update(draw(now)));
        await settled();
      },
      loses,
      /** Adds a file as a drop on the chat or a paste does, and waits for it to be on the disk. */
      async add(name: string, words = "Beds first.", type = "text/plain", written = dir !== null) {
        const [shown, there] = [chips().length, dir === null ? 0 : inFolder(dir).length];
        const file = new File([words], name, { type });
        await act(() => attachFiles.current!([file] as unknown as FileList));
        await waitUntil(() => chips().length > shown, `${name} in the box`);
        if (written)
          await waitUntil(
            () => loses() === 0 && inFolder(dir!).length > there,
            `${name} on the disk`,
          );
        // Long enough for one to be there that shouldn't.
        else await new Promise((resolve) => setTimeout(resolve, 200));
        await settled();
      },
      async type(text: string) {
        const target = { value: text, selectionStart: text.length };
        await act(() => field().onChange({ target }));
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
      async close() {
        open.delete(tree);
        await act(() => tree.unmount());
      },
    };
  }
  /** The app is gone at once: its page says and writes nothing any more. */
  async function quit() {
    const was = [...kept];
    stop();
    for (const tree of open) await act(() => tree.unmount());
    open.clear();
    await settled();
    kept.clear();
    for (const [name, value] of was) kept.set(name, value);
  }
  return app;
}

const LOST = "Wasn't kept. Add it again.";
const FILES = [
  ["a picture pasted", "image.png", "image/png"],
  ["a file from the disk", "plan.txt", "text/plain"],
] as const;

it.each(FILES)(
  "#6052: %s is in its box again after a restart, once, and goes as it was added",
  async (_, name, type) => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    const at = await first.chat();
    await at.type("Water the beds");
    await at.add(name, "Rows one to four", type);
    expect(inFolder(dir)).toHaveLength(1);
    await first.quit();

    const later = await start(engine, dir);
    const back = await later.chat();
    expect(back.words()).toBe("Water the beds");
    expect(back.chips()).toHaveLength(1);
    expect(back.chips()[0]).toContain(name);
    expect(back.chips()[0]).not.toContain(LOST);
    expect(back.has("wasn't kept")).toBe(false);
    expect(later.sent).toEqual([]);
    await back.press();
    expect(later.sent).toEqual([{ text: "Water the beds", files: ["Rows one to four"] }]);
    expect(back.chips()).toEqual([]);
    expect(inFolder(dir)).toEqual([]);
    await later.quit();

    const last = await start(engine, dir);
    expect((await last.chat()).chips()).toEqual([]);
    await last.quit();
  },
);

it.each(FILES)(
  "#6052: %s of a message on its way as the app ended is back with it, once, and goes with it",
  async (_, name, type) => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    first.answer = () => new Promise(none);
    const at = await first.chat();
    await at.add(name, "Rows one to four", type);
    await at.type("Water the beds");
    await at.press();
    expect(first.sent).toHaveLength(1);
    expect(at.chips()).toEqual([]);
    expect(inFolder(dir)).toHaveLength(1);
    await first.quit();

    const later = await start(engine, dir);
    const back = await later.chat();
    expect(back.words()).toBe("Water the beds");
    expect(back.chips()).toHaveLength(1);
    expect(back.chips()[0]).toContain(name);
    expect(back.chips()[0]).not.toContain(LOST);
    // It goes when the person sends it.
    expect(later.sent).toEqual([]);
    await later.quit();

    // Also after one more start: it is a draft from there on.
    const last = await start(engine, dir);
    const again = await last.chat();
    expect(again.chips()).toHaveLength(1);
    await again.press();
    expect(last.sent).toEqual([{ text: "Water the beds", files: ["Rows one to four"] }]);
    expect(inFolder(dir)).toEqual([]);
    await last.quit();
  },
);

it("#6052: a file is let go once the engine says it has the message of the app that ended", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  first.answer = () => new Promise(none);
  const at = await first.chat();
  await at.add("plan.txt");
  await at.type("Water the beds");
  await at.press();
  await first.quit();
  expect(inFolder(dir)).toHaveLength(1);

  const later = await start(engine, dir);
  later.found = "sent";
  const back = await later.chat();
  expect([back.words(), back.chips()]).toEqual(["", []]);
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

it("#6052: two files with one name, one in a box and one on its way, are each with their message", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  first.answer = () => new Promise(none);
  const [beds, ferns] = [await first.chat("t1"), await first.chat("t2")];
  await beds.add("plan.txt", "Rows one to four");
  await beds.type("Water the beds");
  await beds.press();
  await ferns.type("Mist the ferns");
  await ferns.add("plan.txt", "By the window");
  await first.quit();

  const later = await start(engine, dir);
  for (const key of ["t2", "t1"]) await (await later.chat(key)).press();
  expect(later.sent).toEqual([
    { text: "Mist the ferns", files: ["By the window"] },
    { text: "Water the beds", files: ["Rows one to four"] },
  ]);
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

it("#6052: a file taken off its message leaves the disk, also after a restart", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.type("Water the beds");
  await at.add("plan.txt");
  await at.add("ferns.txt");
  expect(inFolder(dir)).toHaveLength(2);
  await at.takeOff("plan.txt");
  expect(inFolder(dir)).toHaveLength(1);
  await first.quit();

  const later = await start(engine, dir);
  const back = await later.chat();
  expect(back.chips()).toHaveLength(1);
  await back.takeOff("ferns.txt");
  expect(back.chips()).toEqual([]);
  expect(back.words()).toBe("Water the beds");
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

for (const what of ["chat", "bot", "computer"] as const)
  it.each([
    ["in its box", false],
    ["on its way", true],
  ])(`#6052: a file %s leaves the disk with its ${what}, though not drawn`, async (_, goes) => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    first.answer = () => new Promise(none);
    const at = await first.chat();
    await at.add("plan.txt");
    await at.type("Water the beds");
    if (goes) await at.press();
    await first.quit();

    const later = await start(engine, dir);
    expect(inFolder(dir)).toHaveLength(1);
    later.forget[what]();
    await settled();
    expect(inFolder(dir)).toEqual([]);
    await later.quit();
  });

it("#6052: a message that waits for its box keeps its file, which is back with it once the box is free", async () => {
  const [engine, dir] = [engineId(), folder()];
  // It goes to another bot, so its words never stand in one box with those for this one.
  const juniper = { botId: "juniper", name: "Juniper", insert: "@Juniper" };
  kept.set(`clawtrate.draft-hand-to.engine:${engine}|t1`, JSON.stringify(juniper));
  const first = await start(engine, dir);
  const answer = Promise.withResolvers<unknown>();
  first.answer = () => answer.promise;
  const at = await first.chat();
  await at.add("plan.txt", "Rows one to four");
  await at.type("Water the beds");
  await at.press();
  await at.type("And the ferns");
  await act(async () => answer.reject(new Error("Not now.")));
  await settled();
  expect([at.words(), at.chips()]).toEqual(["And the ferns", []]);
  expect(inFolder(dir)).toHaveLength(1);
  await first.quit();

  const later = await start(engine, dir);
  const back = await later.chat();
  expect([back.words(), back.chips()]).toEqual(["And the ferns", []]);
  await back.type("");
  await waitUntil(() => back.chips().length > 0, "the message in its box");
  expect(back.chips()[0]).not.toContain(LOST);
  await back.press();
  expect(later.sent).toEqual([{ text: "Water the beds", files: ["Rows one to four"] }]);
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

it.each([
  ["a secret", true, 0],
  ["anything else", false, 1],
])(
  "#6052: while a bot asks for %s, a file added then is on the disk or isn't",
  async (_, secret, written) => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    const at = await first.chat("t1", asking(secret));
    await at.add("key.txt", "made-up-gate-key", "text/plain", !secret);
    expect(inFolder(dir)).toHaveLength(written);
    expect(JSON.stringify([...kept]).includes("clawtrate.draft-held-files.")).toBe(written > 0);
    // Nor once the question is gone, or its message goes.
    await at.ask(QUIET);
    await at.type("Water the beds");
    first.answer = () => new Promise(none);
    await at.press();
    expect(first.sent).toHaveLength(1);
    expect(inFolder(dir)).toHaveLength(written);
    await first.quit();
  },
);

it("#6052: a file added before a secret was asked for is still there after a restart", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.type("Water the beds");
  await at.add("plan.txt");
  await at.ask(asking(true));
  await first.quit();
  const later = await start(engine, dir);
  const back = await later.chat();
  expect(back.chips()).toHaveLength(1);
  expect(back.chips()[0]).not.toContain(LOST);
  await later.quit();
});

it("#6052: with no room on the disk the words are there after a restart, and the box names the file", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  await at.type("Water the beds");
  await at.add("plan.txt");
  // As before, a restart says that it is lost.
  expect(at.loses()).toBe(1);
  expect(at.chips()[0]).not.toContain(LOST);
  await first.quit();

  const later = await start(engine, null);
  const back = await later.chat();
  expect([back.words(), back.chips()]).toEqual(["Water the beds", []]);
  expect(back.has("plan.txt wasn't kept. Add it again, or send without it.")).toBe(true);
  await later.quit();
});

it("#6052: a file that is gone from the disk says so on its chip, and its words are there", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.type("Water the beds");
  await at.add("plan.txt");
  await first.quit();
  rmSync(dir, { recursive: true });

  const later = await start(engine, dir);
  const back = await later.chat();
  await waitUntil(() => back.chips()[0]?.includes(LOST) === true, "what became of the file");
  expect(back.words()).toBe("Water the beds");
  expect(later.sent).toEqual([]);
  await later.quit();
});

it("#6052: at a start only a file that nothing names goes, and none when what names them is lost", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.type("Water the beds");
  await at.add("plan.txt");
  await first.quit();
  const was = [...kept];

  // Its storage lost, or not to be read: nothing says that the file isn't needed.
  kept.clear();
  await (await start(engine, dir)).quit();
  kept.set("clawtrate.draft-held-files.engine:other|t1", "{");
  await (await start(engine, dir)).quit();
  expect(inFolder(dir)).toHaveLength(1);

  kept.clear();
  for (const [name, value] of was) kept.set(name, value);
  await (await start(engine, dir)).quit();
  expect(inFolder(dir)).toHaveLength(1);

  // Now nothing names it.
  kept.clear();
  kept.set("clawtrate.draft.engine:other|t1", "And the ferns");
  await (await start(engine, dir)).quit();
  expect(inFolder(dir)).toEqual([]);
});
