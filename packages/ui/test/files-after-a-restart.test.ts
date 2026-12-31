// A message's files stay on this device until the engine has them, also over an app that ended:
// with the message in its box, on its way, or waiting for its box. The real composer and the store
// the desktop app keeps them in, on a folder of the test's own; the engine's answers are a stand-in.
import {
  initialState,
  newRun,
  sendAgainId,
  type AttachmentInfo,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type DraftCopyState,
} from "@clawtrate/core";
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type * as Sync from "node:fs";
import type * as Files from "node:fs/promises";
import { join } from "node:path";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { answerWaitingFiles, WindowFiles } from "../../../apps/desktop/src/host/waiting-files.ts";
import {
  allDraftsOf,
  draftChangesOf,
  unsentWords,
} from "../../../apps/desktop/src/main/unsent-words.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import type { AttachFiles, Composer } from "../src/Composer.tsx";
import { act, create, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

/**
 * Told after each change to the folder of files or the storage (`wrote`): the app can end there. A
 * disk with no room (`full`) takes half of a file. A `blocked` folder can't be listed.
 */
const disk = vi.hoisted(() => ({ wrote: () => {}, full: false, blocked: false }));
const isKept = (path: unknown) => String(path).includes("waiting-files");
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Sync>();
  const told =
    <A extends unknown[], R>(change: (...given: A) => R) =>
    (...given: A): R => {
      const made = change(...given);
      if (isKept(given[0])) disk.wrote();
      return made;
    };
  const readdirSync = ((...given: unknown[]) => {
    if (disk.blocked && isKept(given[0]))
      throw Object.assign(new Error("EMFILE"), { code: "EMFILE" });
    return (real.readdirSync as (...given: unknown[]) => unknown)(...given);
  }) as typeof real.readdirSync;
  return { ...real, readdirSync, rmSync: told(real.rmSync), renameSync: told(real.renameSync) };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof Files>();
  const after = async <T>(done: Promise<T>) => {
    const made = await done;
    disk.wrote();
    return made;
  };
  return {
    ...real,
    rename: (...given: Parameters<typeof real.rename>) => after(real.rename(...given)),
    open: async (...given: Parameters<typeof real.open>) => {
      const file = await after(real.open(...given));
      const [write, sync, close] = [file.writeFile, file.sync, file.close].map((each) =>
        (each as (...given: unknown[]) => Promise<void>).bind(file),
      );
      file.writeFile = async (all) => {
        const data = all as string | Buffer;
        const half = data.length >> 1;
        await after(write!(data.slice(0, half)));
        if (disk.full && typeof data !== "string")
          throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
        await after(write!(data.slice(half)));
      };
      file.sync = () => after(sync!());
      file.close = () => after(close!());
      return file;
    },
  };
});

setUpRailWorld();
/** The browser's storage: what outlives the app with the folder of files. */
const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  openStorage();
});
/** That storage as one page has it: what follows its writes there (`followStorageWrites`) ends with it. */
function openStorage() {
  class PageStorage {
    get length() {
      return kept.size;
    }
    key(at: number) {
      return [...kept.keys()][at] ?? null;
    }
    getItem(name: string) {
      return kept.get(name) ?? null;
    }
    setItem(name: string, value: string) {
      kept.set(name, value);
      disk.wrote();
    }
    removeItem(name: string) {
      if (kept.delete(name)) disk.wrote();
    }
  }
  vi.stubGlobal("Storage", PageStorage);
  vi.stubGlobal("localStorage", new PageStorage());
}
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
  Object.assign(disk, { wrote: () => {}, full: false, blocked: false });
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
/** The same with a message that waits for the bot. */
const WAITS = {
  ...QUIET,
  outbox: [
    {
      ...{ id: "m2", text: "And west", mode: "queue", status: "queued", runId: "r2" },
      ...{ messageSeq: null, leftAt: 1, createdAt: 1, error: null, attachments: [] },
    },
  ],
} as object;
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

/**
 * The app's second copy of what isn't sent (#6853), in the folder `dir`, as a page that starts takes
 * it and follows it. What it gives back ends it: the app writes what is left, and hears no more.
 */
async function followCopy(dir: string): Promise<() => void> {
  openStorage();
  const { draftCopy } = await import("../src/draft-copy.ts");
  const { followStorageWrites } = await import("../src/storage-writes.ts");
  let ended = false;
  const listeners = new Set<(state: DraftCopyState) => void>();
  const words = unsentWords(dir, (state) => listeners.forEach((listener) => listener(state)));
  const page = draftCopy({
    draftCopy: async () => words.copy(),
    draftsAre: (all) => words.replace(allDraftsOf(all)!),
    draftsChanged: (all, atOnce) => {
      if (!ended) words.change(draftChangesOf(all)!, atOnce);
    },
    onDraftCopyState(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  followStorageWrites(none, page.changed);
  await page.start();
  return () => {
    words.now();
    ended = true;
  };
}

const { store: storeFiles } = WindowFiles.prototype;
/**
 * The app as it starts on `dir`, null for a disk that takes no file, with the storage as it is. What
 * it still writes as the test ends is waited for before the folder is removed: a file can be in the
 * folder under its first name, or not at all, long before its write is over (#6937).
 * `copy`: the folder of its second copy of what isn't sent, for a test of that.
 */
async function start(
  engine: string,
  dir: string | null,
  platform = globalThis.navigator.platform,
  copy: string | null = null,
) {
  vi.resetModules();
  const { userAgent, language, languages } = globalThis.navigator;
  const locks = locksOfAPage();
  vi.stubGlobal("navigator", { platform, userAgent, language, languages, locks });
  const endCopy = copy === null ? none : await followCopy(copy);
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Composer: Box } = await import("../src/Composer.tsx");
  const { ClosedChat } = await import("../src/ClosedChat.tsx");
  const { sayWhy, whyBack } = await import("../src/draft-why.ts");
  const { takeBackBeforeSettling } = await import("../src/settle-waiting.ts");
  const { beforeAgain } = await import("../src/edit-waiting.ts");
  const { forgetBot, forgetComputer } = await import("../src/bots/forget-typed.ts");
  const { forgetWords, readDraft } = await import("../src/kept-drafts.ts");
  const { followHeldFiles, keptFilesOf } = await import("../src/kept-files.ts");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  const { useUnsentHere } = await import("../src/unsent-here.ts");
  const files = new WindowFiles();
  if (dir !== null) files.keepIn(dir);
  onTestFinished(async () => void (await storeFiles.call(files, [])));
  /** Each message that went, with its files as the engine got them. */
  const sent: { text: string; files: string[] }[] = [];
  /** The bytes of each file that went. */
  const went: Buffer[] = [];
  const app = {
    sent,
    went,
    attached: [] as string[],
    released: [] as string[],
    /** What the engine makes of a message. */
    answer: async (): Promise<unknown> => ({ messageId: "m2" }),
    /** What it says became of one that an app which ended had on its way. */
    found: "not-sent",
    /** And of one that Edit was taking out of its chat. */
    edited: "sent",
    /** The files of the box, as this start has them. */
    files: () => keptFilesOf(`engine:${engine}`, "t1"),
    /** Whether the app is told what the disk has. */
    diskAnswers: true,
    forget: {
      chat: () => forgetWords(engine, "t1"),
      bot: () => forgetBot(engine, "ada", ["t1"]),
      computer: () => forgetComputer(engine),
    },
    /** What Edit gives back of the message that waits, and the id it was sent under. */
    back: { text: "", attachments: [] as AttachmentInfo[] } as {
      text: string;
      attachments: AttachmentInfo[];
      sendId?: string;
    },
    /** Whether the answer to Edit never comes. */
    loses: false,
    /** Every command the app was given, in order. */
    commands: [] as BridgeCommand[],
    /** Whether what is said of a message that came back is kept with its draft, as its chat does. */
    keepsWhy: false,
    why: (key = "t1") => whyBack(`engine:${engine}|${key}`),
    chat,
    editClosed,
    /** What Try again on the message `id` does before it sends it again. */
    beforeAgain: async (id: string): Promise<void> =>
      beforeAgain(bridge, `engine:${engine}|t1`, "t1", id),
    settle: (): Promise<void> =>
      takeBackBeforeSettling(bridge, "t1", { gatewayId: engine, target: 1 }, waitingNow()),
    quit,
    /** What the engine's list says of the chat, open or not. */
    lists: (more: object) => Object.assign(state.tasksByBot.ada![0]!, more),
  };
  const waitingNow = (): { count: number; last: string | null } =>
    app.edited === "taken-back" ? { count: 0, last: null } : { count: 1, last: "m2" };
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    app.commands.push(command);
    if (command.type === "storeAttachments" && !app.diskAnswers) return new Promise(none);
    const waiting = answerWaitingFiles(command, files, () => false);
    if (waiting) return waiting.answer;
    switch (command.type) {
      case "listArchived":
        return { tasks: [], more: false };
      case "readComposerMenu":
        return [];
      case "waitingToSettle":
        return waitingNow();
      case "takeBackMessage":
        if (!command.look) app.edited = "taken-back";
        if (!command.look && app.loses) return new Promise(none);
        return app.back;
      case "findSent":
        return { found: command.edit === undefined ? app.found : app.edited, reason: "" };
      case "releaseAttachments":
        app.released.push(...command.attachmentIds);
        return files.release(command.attachmentIds);
      case "sendMessage": {
        // The engine has those that Edit gave back.
        const given = app.back.attachments.map(({ id }) => id);
        const ids = (command.attachmentIds ?? []).filter((id) => !given.includes(id));
        files.bring(ids, 1);
        const bytes = files.get(ids).map(({ content }) => Buffer.from(content, "base64"));
        sent.push({ text: command.text, files: bytes.map(String) });
        went.push(...bytes);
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
    const info = files.add(meta, file.data.byteLength, encode, undefined, 1);
    app.attached.push(info.id);
    return info;
  };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: engine, ...may };
  const state = {
    ...{ ...initialState, connection },
    bots: [{ id: "ada", name: "Ada" }],
    tasksByBot: { ada: [{ key: "t1", botId: "ada", title: "Garden" }] as object[] },
  } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke, send: invoke, attach },
  } as unknown as ClawtrateBridge;
  const stop = followHeldFiles(bridge);
  const open = new Set<ReturnType<typeof create>>();

  /** The box of the chat `key`, and what a restart would say it discards. */
  async function chat(key = "t1", transcript = QUIET) {
    const attachFiles: { current: AttachFiles | null } = { current: null };
    // The page's file input: what listens on it stays there once the box is gone.
    const heard = new Set<(event: object) => void>();
    const fileInput = {
      addEventListener: (_: string, listener: (event: object) => void) => void heard.add(listener),
      click: none,
    };
    // So does each chip's own, which takes one file.
    const heardAgain = new Set<(event: object) => void>();
    let opened = 0;
    const againInput = {
      addEventListener: (_: string, listener: (event: object) => void) =>
        void heardAgain.add(listener),
      click: () => void (opened += 1),
    };
    const createNodeMock = ({ props }: { props: { type?: string; multiple?: boolean } }) =>
      props.type !== "file" ? null : props.multiple ? fileInput : againInput;
    /** What was said of files picked once this box was gone. */
    const said: string[] = [];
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
              onLateFiles: ({ text }: { text: string }) => void said.push(text),
              ...{ onReview: none, onDismissNotice: none, onClearNotices: none },
              onNotice: ({ back, ...notice }: Parameters<typeof sayWhy>[1] & { back?: true }) => {
                if (back && app.keepsWhy) sayWhy(`engine:${engine}|${key}`, notice);
              },
            } as unknown as ComponentProps<typeof Composer>),
          ],
        }),
      });
    let tree!: ReturnType<typeof create>;
    await act(() => void (tree = create(draw(transcript), { createNodeMock })));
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
      /** What each file's Remove is named. */
      removes: () =>
        tree.root
          .findAll(({ type, props }) => type === "button" && props.className === "chip-remove")
          .map(({ props }) => String(props["aria-label"])),
      said,
      /** Opens the system's picker from the box, for a file chosen later. */
      async openPicker() {
        const [button] = tree.root.findAll(
          ({ type, props }) => type === "button" && props["aria-label"] === "Attach files",
        );
        expect(button!.props.disabled).not.toBe(true);
        await act(() => (button!.props as unknown as { onClick(): void }).onClick());
      },
      /** How often that picker was opened. */
      opened: () => opened,
      /** That picker closed with nothing chosen, as a browser says it: a change to an empty list. */
      async cancelAgain() {
        const [input] = tree.root.findAll(
          ({ type, props }) => type === "input" && props.type === "file" && !props.multiple,
        );
        const { onChange } = input!.props as unknown as Pick<Field, "onChange">;
        await act(() => onChange({ target: { files: [], value: "" } }));
        await settled();
      },
      /** Opens the picker of the one chip that offers Choose again. */
      async openAgain() {
        const [button] = tree.root.findAll(
          ({ type, props }) =>
            type === "button" && String(props["aria-label"]).startsWith("Choose again for "),
        );
        await act(() => (button!.props as unknown as { onClick(): void }).onClick());
      },
      /** The choice in that picker, made once this box is gone. */
      async pickAgain(name: string, words: BlobPart) {
        const currentTarget = { files: [new File([words], name)], value: "" };
        await act(() => heardAgain.forEach((listener) => listener({ currentTarget })));
        await new Promise((resolve) => setTimeout(resolve, 200));
        await settled();
      },
      /** The choice in that picker, made while the box is still there. */
      async pickHere(name: string, words: string) {
        const [input] = tree.root.findAll(({ props }) => props.type === "file");
        const target = { files: [new File([words], name, { type: "text/plain" })], value: "" };
        const { onChange } = input!.props as unknown as { onChange(event: object): void };
        await act(() => onChange({ target }));
        await new Promise((resolve) => setTimeout(resolve, 200));
        await settled();
      },
      /** The choice in that picker, made once this box is gone. */
      async pick(name: string, words: BlobPart) {
        const currentTarget = {
          files: [new File([words], name, { type: "text/plain" })],
          value: "",
        };
        await act(() => heard.forEach((listener) => listener({ currentTarget })));
        // Long enough for one to be there that shouldn't.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await settled();
      },
      busy: () =>
        tree.root.findAll(
          ({ type, props }) =>
            type === "li" && props.className === "chip" && props["aria-busy"] === true,
        ).length,
      words: () => readDraft(`engine:${engine}|${key}`),
      has: (words: string) =>
        JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()).includes(words),
      ask: async (now: object) => {
        await act(() => tree.update(draw(now)));
        await settled();
      },
      loses,
      /** Adds a file as a drop on the chat or a paste does, and waits for it to be on the disk. */
      async add(
        name: string,
        words = "Beds first.",
        type = "text/plain",
        written = dir !== null,
        lastModified = Date.now(),
      ) {
        const [shown, there] = [chips().length, dir === null ? 0 : inFolder(dir).length];
        const file = new File([words], name, { type, lastModified });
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
      async drop(file: File) {
        await act(() => attachFiles.current!([file] as unknown as FileList));
        await settled();
      },
      /** Keep the handler the person opened, even if the task changes before the choice. */
      chooseAgain(name: string) {
        const label = { "aria-label": `Choose again for ${name}` };
        const [chip] = tree.root.findAll(
          (node) => node.type === "li" && node.findAllByProps(label).length > 0,
        );
        const [input] = chip!.findAll(({ type }) => type === "input");
        const { onChange } = input!.props as unknown as Pick<Field, "onChange">;
        return async (file: File) => {
          await act(() => onChange({ target: { files: [file], value: "" } }));
          await settled();
        };
      },
      async type(text: string) {
        const target = { value: text, selectionStart: text.length };
        await act(() => field().onChange({ target }));
        await settled();
      },
      async press(key = "Enter") {
        const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
        const at = { preventDefault: none, stopPropagation: none, currentTarget };
        await act(async () => field().onKeyDown({ ...at, key, nativeEvent: {} }));
        await settled();
      },
      /** Takes the message that waits out of its chat, into the box. */
      async edit() {
        const [button] = tree.root.findAll(
          (each) => each.type === "button" && textOf(each) === "Edit",
        );
        await act(async () => (button!.props as unknown as { onClick(): void }).onClick());
        await settled();
      },
      async takeOff(name: string) {
        const label = `Remove ${name}`;
        // When it was changed can follow its place.
        const [button] = tree.root.findAll(({ type, props }) => {
          const says = String(props["aria-label"]);
          return type === "button" && (says === label || says.startsWith(`${label} · `));
        });
        await act(() => (button!.props as unknown as { onClick(): void }).onClick());
        await settled();
      },
      /** Adds `file`, and waits for nothing but its chip. */
      async addHeld(file: File) {
        await act(() => attachFiles.current!([file] as unknown as FileList));
        await settled();
      },
      async close() {
        open.delete(tree);
        await act(() => tree.unmount());
      },
    };
  }
  /** Edit on the message that waits in a chat whose bot takes none of this person's messages now. */
  async function editClosed() {
    const place = { gatewayId: engine, taskKey: "t1", sessionId: undefined };
    const messages = (WAITS as { outbox: object[] }).outbox;
    const waiting = { messages, scope: `engine:${engine}`, place, offline: false, takesBack: true };
    let tree!: ReturnType<typeof create>;
    await act(
      () =>
        void (tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(ClosedChat, {
              ...{ bot: "Ada", stop: null, onAnnounce: none },
              waiting,
            } as unknown as ComponentProps<typeof ClosedChat>),
          }),
        )),
    );
    const [button] = tree.root.findAll((each) => each.type === "button" && textOf(each) === "Edit");
    await act(async () => (button!.props as unknown as { onClick(): void }).onClick());
    await settled();
    await act(() => tree.unmount());
  }
  /** The app is gone at once: its page says and writes nothing any more. */
  async function quit() {
    const was = [...kept];
    endCopy();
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
const DAY_MS = 24 * 60 * 60_000;
const FILES = [
  ["a picture pasted", "image.png", "image/png"],
  ["a file from the disk", "plan.txt", "text/plain"],
] as const;

it("#7449: after a fresh start each recalled PDF still holds Send until replaced or removed", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.type("Read these");
  for (let n = 0; n < 2; n++) await at.add("beds.pdf", "abc", "application/pdf");
  await at.press();
  const pdf = { fileName: "beds.pdf", mimeType: "application/pdf", sizeBytes: 3 };
  const row = {
    ...items[0],
    messageId: "m2",
    blocks: [{ kind: "text", text: "Read these" }],
    attachments: [pdf, pdf],
  };
  await at.ask({ ...QUIET, interSession: [], items: [row] });
  await at.press("ArrowUp");
  expect(at.chips()).toHaveLength(2);
  await first.quit();
  const later = await start(engine, dir);
  const back = await later.chat();
  expect(back.words()).toBe("Read these");
  expect(back.removes()).toEqual(["Remove beds.pdf, 1 of 2", "Remove beds.pdf, 2 of 2"]);
  await back.press();
  await back.takeOff("beds.pdf, 2 of 2");
  await back.press();
  expect(later.sent).toEqual([]);
  await back.addHeld(new File(["new"], "beds.pdf", { type: "application/pdf" }));
  await waitUntil(() => later.files()[0]?.info != null && back.busy() === 0, "the replacement");
  await back.press();
  expect(later.sent).toEqual([{ text: "Read these", files: ["new"] }]);
  await later.quit();
});

it.each(FILES)(
  "#6134: %s is in its box again after a restart, once, and goes as it was added",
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
  "#6134: %s of a message on its way as the app ended is back with it, once, and goes with it",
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

it("#6448: a file saved just before the app closes returns even if the box never heard back", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  const { store } = WindowFiles.prototype;
  const saved = Promise.withResolvers<void>();
  const spy = vi.spyOn(WindowFiles.prototype, "store").mockImplementationOnce(async function (
    this: WindowFiles,
    ids,
  ) {
    await store.call(this, ids);
    saved.resolve();
    return new Promise<never>(none);
  });
  onTestFinished(() => spy.mockRestore());
  await at.add("map.txt", "South entrance", "text/plain", false);
  await saved.promise;
  expect(inFolder(dir)).toHaveLength(1);
  expect(at.loses()).toBe(1);
  expect(at.busy()).toBe(1);
  await first.quit();

  const next = await start(engine, dir);
  expect((await next.chat("t2")).chips()).toEqual([]);
  const back = await next.chat();
  expect(back.chips()).toHaveLength(1);
  expect(back.chips()[0]).toContain("map.txt");
  expect(back.busy()).toBe(0);
  expect(next.sent).toEqual([]);
  await back.press();
  expect(next.sent).toEqual([{ text: "", files: ["South entrance"] }]);
  await next.quit();
  const last = await start(engine, dir);
  expect((await last.chat()).chips()).toEqual([]);
  await last.quit();
});

it("#6448: when the disk request fails the file warns until it is saved and sends once", async () => {
  const minute = minutes();
  const app = await start(engineId(), folder());
  const at = await app.chat();
  const spy = vi.spyOn(WindowFiles.prototype, "store").mockRejectedValue(new Error("Unavailable"));
  onTestFinished(() => spy.mockRestore());
  await at.add("plan.txt", "Rows one to four", "text/plain", false);
  expect(at.busy()).toBe(0);
  expect(at.loses()).toBe(1);
  expect(at.chips()[0]).toContain(CLOSES);
  spy.mockRestore();
  await minute();
  await waitUntil(() => at.loses() === 0, "the file on disk");
  expect(at.chips()[0]).not.toContain(CLOSES);
  expect(at.busy()).toBe(0);
  expect(app.sent).toEqual([]);
  await at.press();
  expect(app.sent).toEqual([{ text: "", files: ["Rows one to four"] }]);
  await app.quit();
});

it("#6448: a file saved by a later try as the app closes is in its box again, and can be sent", async () => {
  const [engine, dir, minute] = [engineId(), folder(), minutes()];
  const first = await start(engine, dir);
  const at = await first.chat();
  const { store } = WindowFiles.prototype;
  const disk = refusing("full");
  await at.add("map.txt", "South entrance", "text/plain", false);
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "that the disk is full");
  // There is room now. The app closes after the write and before the box hears of it.
  const saved = Promise.withResolvers<void>();
  disk.takes(async function (this: WindowFiles, ids) {
    await store.call(this, ids);
    saved.resolve();
    return new Promise<never>(none);
  });
  await minute();
  await saved.promise;
  expect(inFolder(dir)).toHaveLength(1);
  await first.quit();

  for (const last of [false, true]) {
    const next = await start(engine, dir);
    const back = await next.chat();
    expect(back.chips()).toHaveLength(1);
    expect(back.chips()[0]).toContain("map.txt");
    expect(back.chips()[0]).not.toContain(LOST);
    if (last) {
      await back.press();
      expect(next.sent).toEqual([{ text: "", files: ["South entrance"] }]);
      expect(inFolder(dir)).toEqual([]);
    }
    await next.quit();
  }
});

it("#6484: after a restart, Remove takes off the file that had its place in the box before", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat();
  await at.add("map.txt", "East gate open.");
  // The other gate's map waits with a message, and is as long.
  const west = { id: "west", fileName: "map.txt", mimeType: "text/plain", sizeBytes: 15 };
  first.back = { text: "And west", attachments: [west] };
  await at.ask(WAITS);
  await at.edit();
  await at.ask(QUIET);
  const list = (part: string): string[] =>
    JSON.parse(kept.get(`clawtrate.draft-${part}-files.engine:${engine}|t1`) ?? "[]").map(
      ({ id }: AttachmentInfo) => id,
    );
  expect([list("held").length, list("engine")]).toEqual([1, ["west"]]);
  await first.quit();

  const next = await start(engine, dir);
  const back = await next.chat();
  expect(back.chips()).toHaveLength(2);
  await back.takeOff("map.txt, 1 of 2");
  expect([list("held"), list("engine")]).toEqual([[], ["west"]]);
  expect(inFolder(dir)).toEqual([]);
  await next.quit();
});

describe("#6575: files of one name and size, changed at different times", () => {
  const [EAST, WEST] = [
    { words: "East gate open.", changed: new Date(2026, 10, 14, 9, 14).getTime() },
    { words: "West gate shut.", changed: new Date(2026, 10, 15, 16, 2).getTime() },
  ];
  const listOf = (engine: string) => `clawtrate.draft-held-files.engine:${engine}|t1`;
  /** Both in the box of an app that then ends, and what the box said of them. */
  async function both(engine: string, dir: string) {
    const app = await start(engine, dir);
    const at = await app.chat();
    for (const { words, changed } of [EAST, WEST])
      await at.add("map.txt", words, "text/plain", true, changed);
    const was = {
      chips: at.chips(),
      removes: at.removes(),
      ids: app.files().map(({ info }) => info!.id),
    };
    await app.quit();
    return was;
  }

  it.each([
    ["first", 0, WEST.words],
    ["second", 1, EAST.words],
  ] as const)(
    "#6575: both times survive restart and removing the %s file sends the other intact",
    async (_, off, left) => {
      const [engine, dir] = [engineId(), folder()];
      const was = await both(engine, dir);
      expect(was.chips).toEqual([
        expect.stringMatching(/^map\.txt1 of 2 · Changed .*9:14.*15 B$/),
        expect.stringMatching(/^map\.txt2 of 2 · Changed .*(?:4|16):02.*15 B$/),
      ]);
      expect(was.removes).toEqual([
        expect.stringMatching(/^Remove map\.txt, 1 of 2 · Changed .*9:14/),
        expect.stringMatching(/^Remove map\.txt, 2 of 2 · Changed .*(?:4|16):02/),
      ]);
      for (const which of ["once", "twice"]) {
        const next = await start(engine, dir);
        const back = await next.chat();
        expect(back.chips(), which).toEqual(was.chips);
        expect(back.removes(), which).toEqual(was.removes);
        expect(next.files().map(({ info }) => info!.id)).toEqual(was.ids);
        expect(next.files().map(({ changed }) => changed)).toEqual([EAST.changed, WEST.changed]);
        await next.quit();
      }
      const last = await start(engine, dir);
      const at = await last.chat();
      await at.takeOff(`map.txt, ${off + 1} of 2`);
      expect(at.removes()).toEqual(["Remove map.txt"]);
      expect(inFolder(dir)).toEqual([was.ids[1 - off]]);
      await at.press();
      expect(last.sent).toEqual([{ text: "", files: [left] }]);
      await last.quit();
    },
  );

  it.each([
    ["none, as an app from before kept it", undefined],
    ["one that is no time", "yesterday"],
    ["outside the date range", Number.MAX_SAFE_INTEGER],
  ])("#6575: whose kept time is %s are there with their places alone", async (_, changed) => {
    const [engine, dir] = [engineId(), folder()];
    await both(engine, dir);
    const list = JSON.parse(kept.get(listOf(engine))!) as object[];
    kept.set(listOf(engine), JSON.stringify(list.map((file) => ({ ...file, changed }))));
    const next = await start(engine, dir);
    const back = await next.chat();
    expect(next.files().map(({ changed }) => changed)).toEqual([undefined, undefined]);
    expect(back.removes()).toEqual(["Remove map.txt, 1 of 2", "Remove map.txt, 2 of 2"]);
    await back.press();
    expect(next.sent).toEqual([{ text: "", files: [EAST.words, WEST.words] }]);
    await next.quit();
  });

  it("#6575: added beside a secret leave neither themselves nor their time", async () => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat("t1", asking(true));
    for (const { words, changed } of [EAST, WEST])
      await at.add("map.txt", words, "text/plain", false, changed);
    expect(at.removes()).toHaveLength(2);
    expect(inFolder(dir)).toEqual([]);
    expect(kept.has(listOf(engine))).toBe(false);
    for (const { changed } of [EAST, WEST])
      expect(JSON.stringify([...kept])).not.toContain(String(changed));
    await app.quit();
  });
});

it("#6428: a file that came back with its message is there after another restart, however soon that was", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  first.answer = () => new Promise(none);
  const at = await first.chat();
  await at.add("plan.txt", "Rows one to four");
  await at.type("Water the beds");
  await at.press();
  await first.quit();

  // It ends before the disk said that it has the file.
  const next = await start(engine, dir);
  next.diskAnswers = false;
  expect((await next.chat()).chips()).toHaveLength(1);
  await next.quit();

  const last = await start(engine, dir);
  const back = await last.chat();
  expect(back.words()).toBe("Water the beds");
  expect(back.chips()).toHaveLength(1);
  expect(back.chips()[0]).not.toContain(LOST);
  await back.press();
  expect(last.sent).toEqual([{ text: "Water the beds", files: ["Rows one to four"] }]);
  expect(inFolder(dir)).toEqual([]);
  await last.quit();
});

it("#6134: a file is let go once the engine says it has the message of the app that ended", async () => {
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

it("#6134: two files with one name, one in a box and one on its way, are each with their message", async () => {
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

it("#6134: a file taken off its message leaves the disk, also after a restart", async () => {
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
  ])(`#6134: a file %s leaves the disk with its ${what}, though not drawn`, async (_, goes) => {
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

it("#6134: a message that waits for its box keeps its file, which is back with it once the box is free", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const answer = Promise.withResolvers<unknown>();
  first.answer = () => answer.promise;
  const at = await first.chat();
  await at.add("plan.txt", "Rows one to four");
  await at.type("Water the beds");
  await at.press();
  // The box is for the answer to a secret now, which nothing else goes in with.
  await at.ask(asking(true));
  await act(async () => answer.reject(new Error("Not now.")));
  await settled();
  expect([at.words(), at.chips()]).toEqual(["", []]);
  expect(inFolder(dir)).toHaveLength(1);
  await first.quit();

  const later = await start(engine, dir);
  const still = await later.chat("t1", asking(true));
  expect([still.words(), still.chips()]).toEqual(["", []]);
  expect(inFolder(dir)).toHaveLength(1);
  await still.close();
  const back = await later.chat();
  expect(back.words()).toBe("Water the beds");
  expect(back.chips()).toHaveLength(1);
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
  "#6134: while a bot asks for %s, a file added then is on the disk or isn't",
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

it("#6134: a file added before a secret was asked for is still there after a restart", async () => {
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

it("#6134: with no room on the disk the words are there after a restart, and the box names the file", async () => {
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

function unreadablePlan() {
  const rejected = new File(["new"], "plan.txt", { type: "text/plain" });
  rejected.arrayBuffer = async () => {
    throw new Error("Could not read the file.");
  };
  return rejected;
}

it.each([false, true])(
  "#8090: reopening still names a file that failed to read unless removed (removed: %s)",
  async (removed) => {
    const engine = engineId();
    const first = await start(engine, null);
    const at = await first.chat();
    await at.type("Check the plan");
    await at.addHeld(unreadablePlan());
    await waitUntil(() => at.busy() === 0, "the read refused");
    expect(first.files()[0]?.info).toBeNull();
    if (removed) await at.takeOff("plan.txt");
    await first.quit();

    const later = await start(engine, null);
    const back = await later.chat();
    expect(back.words()).toBe("Check the plan");
    // A saved unreadable chip can offer Choose again in place of the reminder.
    const reminders = [back.has("plan.txt wasn't kept."), back.has("Choose again for plan.txt")];
    expect(reminders.filter(Boolean)).toHaveLength(removed ? 0 : 1);
    await later.quit();
  },
);

it("#8090: a rejected replacement leaves the missing file reminder until a readable file is added", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  await at.type("Check the plan");
  await at.add("plan.txt");
  await first.quit();

  const later = await start(engine, null);
  const back = await later.chat();
  const note = "plan.txt wasn't kept.";
  expect(back.has(note)).toBe(true);
  await back.addHeld(unreadablePlan());
  await waitUntil(() => back.busy() === 0, "the read refused");
  expect(later.files()[0]?.info).toBeNull();
  expect(back.has(note)).toBe(true);
  await back.takeOff("plan.txt");
  expect(back.has(note)).toBe(true);
  await back.close();

  const again = await later.chat();
  expect(again.has(note)).toBe(true);
  await again.add("plan.txt");
  expect(again.has(note)).toBe(false);
  await later.quit();
});

it("#8090: a dropped folder leaves the missing file reminder until a readable file is added", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  await at.type("Check the plan");
  await at.add("plan.txt");
  await first.quit();

  const later = await start(engine, null);
  const back = await later.chat();
  const note = "plan.txt wasn't kept.";
  expect(back.has(note)).toBe(true);
  const { droppedFiles, FOLDER } = await import("../src/file-refusals.ts");
  const rejected = new File([], "plan.txt");
  const [folder] = droppedFiles({
    files: [rejected] as unknown as FileList,
    items: [
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) },
    ] as unknown as DataTransferItemList,
  });
  await back.addHeld(folder!);
  expect(back.has(FOLDER)).toBe(true);
  await back.takeOff("plan.txt");
  expect(back.has(note)).toBe(true);
  await back.close();

  const again = await later.chat();
  expect(again.has(note)).toBe(true);
  await again.add("plan.txt");
  expect(again.has(note)).toBe(false);
  await later.quit();
});

it("#7127: only the file added again leaves the note, even after leaving the chat", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  await at.type("Compare these");
  await at.add("plan.txt");
  await at.add("costs.txt");
  await first.quit();

  const later = await start(engine, null);
  const back = await later.chat();
  const both = "plan.txt and costs.txt weren't kept.";
  const one = "costs.txt wasn't kept.";
  expect(back.has(both)).toBe(true);
  await back.add("other.txt");
  expect(back.has(both)).toBe(true);
  await back.add("plan.txt");
  expect(back.has(one)).toBe(true);
  await back.close();

  const again = await later.chat();
  expect(again.has(one)).toBe(true);
  await again.press();
  expect(later.sent).toHaveLength(1);
  expect(again.has(one)).toBe(false);
  await later.quit();
});

it("#7127: a replacement counts once among namesakes and clearing the draft clears the note", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  await at.type("Compare these");
  await at.add("plan.txt", "First");
  await at.add("plan.txt", "Second");
  await first.quit();

  const later = await start(engine, folder());
  const back = await later.chat();
  const one = "plan.txt wasn't kept.";
  await back.add("plan.txt", "First");
  expect(back.has(one)).toBe(true);
  await back.close();
  const again = await later.chat();
  expect(again.has(one)).toBe(true);
  await again.takeOff("plan.txt");
  await again.type("");
  expect(again.has(one)).toBe(false);
  await again.type("New draft");
  expect(again.has(one)).toBe(false);
  await later.quit();
});

it("#6134: a file that is gone from the disk says so on its chip, and its words are there", async () => {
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

it("#6134 #6448: a file stays on disk when its draft reference is lost, even after a week", async () => {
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

  // A different draft is still readable, but it cannot tell us whether this copy is needed.
  kept.clear();
  kept.set("clawtrate.draft.engine:other|t1", "And the ferns");
  await (await start(engine, dir)).quit();
  const [copy] = inFolder(dir);
  const [now, week] = [Date.now(), 7 * DAY_MS];
  utimesSync(join(dir, copy!), new Date(now), new Date(now - week + 60_000));
  await (await start(engine, dir)).quit();
  expect(inFolder(dir)).toEqual([copy]);
  utimesSync(join(dir, copy!), new Date(now), new Date(now - week - 60_000));
  await (await start(engine, dir)).quit();
  expect(inFolder(dir)).toEqual([copy]);
});

it("#6622: two chats' files of one name each stay whole while nothing names them, and go with their own message once it does again", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const [beds, ferns] = [await first.chat("t1"), await first.chat("t2")];
  await beds.type("Water the beds");
  await beds.add("plan.txt", "Rows one to four");
  await ferns.type("Mist the ferns");
  await ferns.add("plan.txt", "By the window");
  await first.quit();
  const [was, copies] = [[...kept], inFolder(dir).toSorted()];
  expect(copies).toHaveLength(2);

  // Only another draft is left to read. A second copy of each and half of one more lie there too.
  kept.clear();
  kept.set("clawtrate.draft.engine:other|t1", "And the hedge");
  const month = new Date(Date.now() - 31 * DAY_MS);
  const put = (name: string, bytes: Buffer) => {
    writeFileSync(join(dir, name), bytes);
    utimesSync(join(dir, name), month, month);
  };
  for (const name of copies) put(`${name}.part`, readFileSync(join(dir, name)));
  const half = "11111111-2222-4333-8444-555555555555";
  const whole = readFileSync(join(dir, copies[0]!)).toString().replace(copies[0]!, half);
  put(`${half}.part`, Buffer.from(whole).subarray(0, -1));
  for (let restart = 0; restart < 3; restart += 1) {
    await (await start(engine, dir)).quit();
    expect(inFolder(dir).toSorted()).toEqual(copies);
  }

  kept.clear();
  for (const [name, value] of was) kept.set(name, value);
  const later = await start(engine, dir);
  for (const key of ["t2", "t1"]) await (await later.chat(key)).press();
  expect(later.sent).toEqual([
    { text: "Mist the ferns", files: ["By the window"] },
    { text: "Water the beds", files: ["Rows one to four"] },
  ]);
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

const CLOSES = "Won't be kept if Clawtrate closes.";
/** From an app's start on, its look each minute comes when the test says so. */
function minutes() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  return () => act(() => void vi.advanceTimersByTime(60_000));
}
/** A disk that takes no file, for want of room or for another reason, until `takes`. */
function refusing(why: "full" | "other") {
  const { store } = WindowFiles.prototype;
  const spy = vi
    .spyOn(WindowFiles.prototype, "store")
    .mockImplementation(async (ids) => ({ there: [], full: why === "full" ? [...ids] : [] }));
  onTestFinished(() => spy.mockRestore());
  return { takes: (how: typeof store = store) => void spy.mockImplementation(how) };
}

describe("#6574: a new file that is still being saved", () => {
  const { store } = WindowFiles.prototype;
  /** A file whose bytes come once the test says so, and a disk that takes it once told. */
  function held(name = "plan.txt", words = "Rows one to four") {
    const [read, write] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const file = new File([words], name, { type: "text/plain" });
    const { arrayBuffer } = file;
    file.arrayBuffer = () => read.promise.then(() => arrayBuffer.call(file));
    const spy = vi.spyOn(WindowFiles.prototype, "store").mockImplementation(async function (
      this: WindowFiles,
      ids,
    ) {
      await write.promise;
      return store.call(this, ids);
    });
    onTestFinished(() => spy.mockRestore());
    return { file, read, write, writing: () => spy.mock.calls.length > 0 };
  }

  it("#6574: says so while it is read and while it is written, and no more once a restart has it", async () => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    const at = await first.chat();
    const { file, read, write, writing } = held();
    await at.addHeld(file);
    expect(at.chips()).toEqual(["plan.txtSaving…"]);
    expect([at.busy(), at.loses(), first.files()[0]!.info]).toEqual([1, 1, null]);

    read.resolve();
    await waitUntil(writing, "the disk write started");
    // The app holds it now, and it could be sent. The disk has nothing yet.
    expect(first.files()[0]!.info).not.toBe(null);
    expect(inFolder(dir)).toEqual([]);
    expect(at.chips()).toEqual(["plan.txtSaving…"]);
    expect([at.busy(), at.loses()]).toEqual([1, 1]);

    write.resolve();
    await waitUntil(() => at.busy() === 0, "it saved");
    expect(at.chips()).toEqual(["plan.txt16 B"]);
    expect([inFolder(dir).length, at.loses()]).toEqual([1, 0]);
    await first.quit();

    const next = await start(engine, dir);
    const back = await next.chat();
    expect(back.chips()).toEqual(["plan.txt16 B"]);
    await back.press();
    expect(next.sent).toEqual([{ text: "", files: ["Rows one to four"] }]);
    await next.quit();
  });

  it("#8763: closing the app asks about it until its chip has its size, and never about the words", async () => {
    const app = await start(engineId(), folder());
    const { followUnsent } = await import("../src/unsent-here.ts");
    const { lostWords } = await import("../../../apps/desktop/src/main/lost-words.ts");
    const { quitAsk } = await import("../../../apps/desktop/src/main/menu-bar.ts");
    /** What a close asks now, from what the page has told the main process by then. */
    let asks: string | undefined;
    const stop = followUnsent((_unsent, lost, entries, edits) => {
      const ask = quitAsk(null, null, false, lostWords(lost, null), entries, edits);
      asks = ask?.dialog.message;
    });
    onTestFinished(stop);
    const at = await app.chat();
    await at.type("Water the beds");
    expect(asks).toBeUndefined();

    const { file, read, write, writing } = held();
    await at.addHeld(file);
    expect([at.chips(), asks]).toEqual([["plan.txtSaving…"], "Quit and lose 1 unsent attachment?"]);
    read.resolve();
    await waitUntil(writing, "the disk write started");
    expect([at.chips(), asks]).toEqual([["plan.txtSaving…"], "Quit and lose 1 unsent attachment?"]);

    write.resolve();
    await waitUntil(() => at.chips()[0] === "plan.txt16 B", "it saved");
    expect(asks).toBeUndefined();
    await app.quit();
  });

  it("#6574: gives way to what went wrong, when its bytes can't be read or the disk is full", async () => {
    const app = await start(engineId(), folder(), "MacIntel");
    const at = await app.chat();
    const lost = held("lost.txt");
    await at.addHeld(lost.file);
    expect(at.chips()).toEqual(["lost.txtSaving…"]);
    lost.read.reject(new Error("It could not be read."));
    await waitUntil(() => at.busy() === 0, "the read refused");
    expect(at.chips()).toEqual([`lost.txt${UNREAD}`]);

    const full = held("full.txt");
    await at.addHeld(full.file);
    full.read.resolve();
    await waitUntil(full.writing, "the disk write started");
    expect(at.chips()[1]).toBe("full.txtSaving…");
    disk.full = true;
    full.write.resolve();
    await waitUntil(() => at.busy() === 0, "the disk full");
    expect(at.chips()[1]).toBe(`full.txt${CLOSES} This Mac is full.`);
    await app.quit();
  });

  it("#6574: is never said of one added beside a secret, which isn't saved", async () => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat("t1", asking(true));
    const { file, read } = held("key.txt", "made-up-gate-key");
    await at.addHeld(file);
    expect([at.chips(), at.busy()]).toEqual([["key.txt16 B"], 1]);
    read.resolve();
    await waitUntil(() => at.chips()[0]!.includes(CLOSES), "that it won't be kept");
    expect(at.chips()[0]).not.toContain("Saving…");
    expect(inFolder(dir)).toEqual([]);
    await app.quit();
  });
});

for (const [why, platform, note] of [
  ["full", "MacIntel", `${CLOSES} This Mac is full.`],
  ["full", "Win32", `${CLOSES} This PC is full.`],
  ["full", "Linux x86_64", `${CLOSES} This computer is full.`],
  ["other", "MacIntel", CLOSES],
] as const)
  it.each(FILES)(
    `#6449 #6134: %s that can't be kept says so on its chip and can be sent (${why}, ${platform}), and no more once it is`,
    async (_, name, type) => {
      const minute = minutes();
      const app = await start(engineId(), folder(), platform);
      const at = await app.chat();
      const disk = refusing(why);
      await at.add(name, "Rows one to four", type, false);
      await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "why it isn't kept");
      expect(at.chips()[0]).toBe(`${name}${note}`);
      expect(at.loses()).toBe(1);
      // Still so a minute later, and then there is room.
      await minute();
      await settled();
      expect(at.chips()[0]).toBe(`${name}${note}`);
      disk.takes();
      await minute();
      await waitUntil(() => at.loses() === 0, "it on the disk");
      expect(at.chips()[0]).not.toContain(CLOSES);
      await at.type("Water the beds");
      await at.press();
      expect(app.sent).toEqual([{ text: "Water the beds", files: ["Rows one to four"] }]);
      await app.quit();
    },
  );

describe("#6789: a file picked once its chat was left", () => {
  const SECRETS = {
    "a secret asked for as the chat was left": async () => {},
    "a secret answered while the picker was open": async ({ at }) => at.ask(QUIET),
    "a question that came once the chat was left": async ({ app }) =>
      app.lists({ asking: { requestId: "never-seen", kind: "question", prompt: "Which key?" } }),
  } satisfies Record<string, (on: { app: App; at: Box }) => unknown>;
  type App = Awaited<ReturnType<typeof start>>;
  type Box = Awaited<ReturnType<App["chat"]>>;

  it.each(Object.keys(SECRETS) as (keyof typeof SECRETS)[])(
    "#6789: %s keeps it out of the draft, off the disk and unnamed, also after a restart",
    async (which) => {
      const [engine, dir] = [engineId(), folder()];
      const app = await start(engine, dir);
      const first = which.startsWith("a question") ? QUIET : asking(true);
      const at = await app.chat("t1", first);
      expect(at.words()).toBe("");
      await at.openPicker();
      await SECRETS[which]({ app, at });
      await at.close();
      let writes = 0;
      disk.wrote = () => (writes += 1);
      await at.pick("gate-key.txt", "made-up-gate-key");
      expect(at.said).toEqual(["The file wasn't added. Choose it again in the chat with Ada."]);
      expect(app.files()).toEqual([]);
      expect(writes).toBe(0);

      const nothing = () => {
        expect(inFolder(dir)).toEqual([]);
        expect(JSON.stringify([...kept])).not.toMatch(/gate-key/);
      };
      const back = await app.chat("t1", which.startsWith("a secret asked") ? asking(true) : QUIET);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(back.chips()).toEqual([]);
      nothing();
      // Nor does it go with the next message there.
      await back.type("Water the beds");
      if (!which.startsWith("a secret asked")) {
        await back.press();
        expect(app.sent).toEqual([{ text: "Water the beds", files: [] }]);
      }
      expect(app.went).toEqual([]);
      nothing();
      await app.quit();
      const later = await start(engine, dir);
      expect((await later.chat()).chips()).toEqual([]);
      expect(later.went).toEqual([]);
      nothing();
      await later.quit();
    },
  );

  it("#6789: one picked in the box after its secret was answered with the picker open isn't kept on the disk", async () => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat("t1", asking(true));
    await at.openPicker();
    await at.ask(QUIET);
    await at.pickHere("gate-key.txt", "made-up-gate-key");
    expect(at.chips()[0]).toBe(`gate-key.txt${CLOSES}`);
    expect(inFolder(dir)).toEqual([]);
    // The next one, picked with no secret since, is.
    await at.openPicker();
    await at.pickHere("plan.txt", "Rows one to four");
    await waitUntil(() => inFolder(dir).length === 1, "the next on the disk");
    await app.quit();
  });

  it("#6789: with no secret there it is in that chat's draft, and goes once, byte for byte", async () => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat("t1", asking(false));
    await at.openPicker();
    await at.close();
    // No text: any change on the way would show.
    const bytes = Uint8Array.from([0, 255, 83, 10, 13, 0, 200, 128]);
    await at.pick("plan.txt", bytes);
    expect(at.said).toEqual(["plan.txt is in your message to Ada in “Garden”."]);
    const back = await app.chat();
    await waitUntil(() => inFolder(dir).length === 1, "it on the disk");
    expect(back.chips()[0]).toContain("plan.txt");
    await back.type("Water the beds");
    await back.press();
    expect(app.sent.map(({ text }) => text)).toEqual(["Water the beds"]);
    expect(app.went.map((each) => [...each])).toEqual([[...bytes]]);
    expect(inFolder(dir)).toEqual([]);
    await app.quit();
  });
});

it("#6134: a file added beside a secret says that it isn't kept", async () => {
  const app = await start(engineId(), folder());
  const at = await app.chat("t1", asking(true));
  await at.add("plan.txt", "Beds first.", "text/plain", false);
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "that it isn't kept");
  expect(at.chips()[0]).toBe(`plan.txt${CLOSES}`);
  await app.quit();
});

it.each([
  ["with nothing typed", "read", false],
  ["with nothing typed", "moved before it was read", true],
  ["with its answer typed", "read", false],
  ["with its answer typed", "moved before it was read", true],
] as const)(
  "#6804: the name of a file added beside a secret %s, and %s, is never kept, and ordinary files around it are",
  async (typed, _, moved) => {
    const [engine, dir] = [engineId(), folder()];
    const ANSWER = "made-up-answer";
    const PRIVATE = /made-up/;
    // All that is ever kept, not only what is there at the end.
    const ever: string[] = [];
    const look = () => {
      ever.push(JSON.stringify([...kept]));
      for (const name of inFolder(dir))
        try {
          ever.push(name, readFileSync(join(dir, name)).toString());
        } catch {
          // Renamed since it was listed: the next look reads it.
        }
    };
    disk.wrote = look;
    const app = await start(engine, dir);
    const at = await app.chat();
    await at.add("beds.txt", "Rows five to nine");
    await at.ask(asking(true));
    if (typed === "with its answer typed") await at.type(ANSWER);
    const read = vi.spyOn(File.prototype, "arrayBuffer");
    if (moved) read.mockRejectedValueOnce(new Error("moved"));
    await at.add("made-up-door.txt", "made-up-gate-key", "text/plain", false);
    read.mockRestore();
    const order = ["beds.txt", "made-up-door.txt", "plan.txt"];
    const named = (chips: string[]) =>
      chips.map((chip) => order.find((name) => chip.includes(name)));
    expect(named(at.chips())).toEqual(order.slice(0, 2));
    // Answered from another device. What was typed for it is cleared, and an ordinary message begun.
    await at.ask(QUIET);
    await at.type("");
    await at.type("Water the beds");
    await at.close();
    const again = await app.chat();
    expect(named(again.chips())).toEqual(order.slice(0, 2));
    expect(inFolder(dir)).toHaveLength(1);
    // One added now is written and named, by the same writer.
    await again.add("plan.txt", "Rows one to four", "text/plain", false);
    await waitUntil(() => inFolder(dir).length === 2, "the ordinary files on the disk");
    await settled();
    expect(named(again.chips())).toEqual(order);
    look();
    expect(ever.join()).toContain("Water the beds");
    expect(ever.join()).toContain("plan.txt");
    expect(ever.join()).toContain("Rows one to four");
    expect(ever.join()).not.toMatch(PRIVATE);
    expect(app.sent).toEqual([]);
    await app.quit();

    const later = await start(engine, dir);
    const back = await later.chat();
    expect(back.words()).toBe("Water the beds");
    // In the order they were added, the one between them gone.
    expect(named(back.chips())).toEqual(["beds.txt", "plan.txt"]);
    expect(back.has("made-up")).toBe(false);
    await back.press();
    expect(later.sent).toEqual([
      { text: "Water the beds", files: ["Rows five to nine", "Rows one to four"] },
    ]);
    look();
    expect(ever.join()).not.toMatch(PRIVATE);
    await later.quit();
  },
);

describe("#6804: a file added beside a secret, left in a message that is sent", () => {
  const PRIVATE = /made-up/;
  const ORDER = ["beds.txt", "made-up-door.txt", "plan.txt"];
  const AFTER = ["beds.txt", "Private file", "plan.txt"];
  const shown = (chips: string[]) =>
    chips.map((chip) => [...ORDER, "Private file"].find((name) => chip.includes(name)));
  /** All that this device ever kept: the storage, and the names and bytes in the folder. */
  function everKept(dir: string) {
    const ever: string[] = [];
    disk.wrote = () => {
      ever.push(JSON.stringify([...kept]));
      for (const name of inFolder(dir))
        try {
          ever.push(name, readFileSync(join(dir, name)).toString());
        } catch {
          // Renamed since it was listed: the next look reads it.
        }
    };
    return () => {
      disk.wrote();
      return ever.join("\n");
    };
  }
  /** The box with an ordinary file on each side of it, its secret answered elsewhere. */
  async function begun(app: Awaited<ReturnType<typeof start>>) {
    const at = await app.chat();
    await at.add("beds.txt", "Rows five to nine");
    await at.ask(asking(true));
    await at.type("made-up-answer");
    await at.add("made-up-door.txt", "made-up-gate-key", "text/plain", false);
    await at.ask(QUIET);
    await at.type("");
    await at.type("Water the beds");
    await at.add("plan.txt", "Rows one to four", "text/plain", false);
    await settled();
    expect(shown(at.chips())).toEqual(ORDER);
    return at;
  }
  /** What the engine gives back of it: its own ids, and every name as it was sent. */
  const onEngine = ORDER.map((fileName, at) => ({
    ...{ id: `engine-${at}`, fileName, mimeType: "text/plain", sizeBytes: 16 },
  }));
  const sends = (app: Awaited<ReturnType<typeof start>>) =>
    app.commands.flatMap((command) => (command.type === "sendMessage" ? [command] : []));
  const WHOLE = {
    text: "Water the beds",
    files: ["Rows five to nine", "made-up-gate-key", "Rows one to four"],
  };

  it.each(["pending", "finished"])(
    "#7449: Up leaves a private picture for manual reattachment when its message is %s",
    async (phase) => {
      const [engine, dir] = [engineId(), folder()];
      const ever = everKept(dir);
      const app = await start(engine, dir);
      const at = await app.chat("t1", asking(true));
      const photo = { fileName: "made-up-door.png", mimeType: "image/png", sizeBytes: 3 };
      await at.type("made-up-answer");
      await at.add(photo.fileName, "abc", photo.mimeType, false);
      await at.ask(QUIET);
      await at.type("");
      await at.type("Look");
      if (phase === "pending") app.answer = () => new Promise(none);
      await at.press();
      const sendId = sends(app)[0]!.sendId!;
      const row = {
        ...items[0],
        id: "m2",
        messageId: "m2",
        attachments: [photo],
        blocks: [{ kind: "text", text: "Look" }],
      };
      const waiting = {
        ...(WAITS as { outbox: object[] }).outbox[0],
        id: sendId,
        text: "Look",
        status: "sending",
        attachments: [photo],
      };
      const run = newRun("run", { state: "completed", origin: "local", anchorItemId: "m2" }, 1);
      const now = phase === "pending" ? { outbox: [waiting] } : { items: [row], runs: [run] };
      await at.ask({ ...QUIET, interSession: [], ...now });
      if (phase === "finished")
        expect([...kept.keys()].join()).not.toContain("draft-private-files");
      await at.press("ArrowUp");
      expect(at.chips()[0]).toContain(photo.fileName);
      expect(at.chips()[0]).toContain("Add it again");
      await at.press();
      expect(sends(app)).toHaveLength(1);
      expect(
        app.commands.some(({ type }) => type === "readSentPicture" || type === "storeAttachments"),
      ).toBe(false);
      expect(app.attached).toHaveLength(1);
      expect(ever()).not.toMatch(PRIVATE);
      await app.quit();
      if (phase === "finished") {
        const later = await start(engine, dir);
        const back = await later.chat("t1", { ...QUIET, interSession: [], ...now });
        expect(back.chips()[0]).toContain(photo.fileName);
        await back.press();
        expect(sends(later)).toHaveLength(0);
        expect(ever()).not.toMatch(PRIVATE);
        await later.quit();
      }
    },
  );

  it.each([
    ["in its box", false, false],
    ["in its box, after a restart", true, false],
    ["in its box, on an engine that doesn't say what sent it", false, true],
    ["in a closed chat", false, false],
    ["in a closed chat, after a restart", true, false],
    ["by Stop and settle", false, false],
    ["by Stop and settle, after a restart", true, false],
    ["by Stop and settle, on an engine that doesn't say what sent it", true, true],
  ] as const)(
    "is delivered whole, and taken back %s its name is never kept here",
    async (where, restarts, older) => {
      const [engine, dir] = [engineId(), folder()];
      const ever = everKept(dir);
      let app = await start(engine, dir);
      let at = await begun(app);
      await at.press();
      // The engine is given it as it is: that is what Send is for.
      expect(app.sent).toEqual([WHOLE]);
      const { sendId } = sends(app)[0]!;
      expect(ever()).not.toMatch(PRIVATE);
      if (restarts) {
        await app.quit();
        app = await start(engine, dir);
        at = await app.chat();
      }
      app.back = { text: WHOLE.text, attachments: onEngine, ...(!older && { sendId: sendId! }) };
      if (where.startsWith("in its box")) {
        await at.ask(WAITS);
        await at.edit();
      } else {
        await at.close();
        await (where.startsWith("in a closed") ? app.editClosed() : app.settle());
        at = await app.chat();
      }
      // In this window it still has its name.
      expect(at.words().trim()).toBe(WHOLE.text);
      expect(shown(at.chips())).toEqual(ORDER);
      expect(ever()).not.toMatch(PRIVATE);
      await app.quit();

      const later = await start(engine, dir);
      const back = await later.chat();
      // The engine has it with the draft, so it isn't lost: only its name is.
      expect(shown(back.chips())).toEqual(AFTER);
      later.back = app.back;
      await back.press();
      expect(sends(later).map(({ attachmentIds }) => attachmentIds)).toEqual([
        onEngine.map(({ id }) => id),
      ]);
      expect(ever()).not.toMatch(PRIVATE);
      expect(ever()).toContain("beds.txt");
      expect(ever()).toContain("plan.txt");
      await later.quit();
    },
  );

  it("is back unnamed when the app ends before Edit's answer comes, and the ordinary files as they were", async () => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    const at = await begun(app);
    await at.press();
    const { sendId } = sends(app)[0]!;
    app.back = { text: WHOLE.text, attachments: onEngine, sendId: sendId! };
    await at.ask(WAITS);
    app.loses = true;
    await at.edit();
    await app.quit();

    const later = await start(engine, dir);
    later.edited = "taken-back";
    const back = await later.chat();
    expect(back.words()).toBe(WHOLE.text);
    expect(shown(back.chips())).toEqual(AFTER);
    expect(ever()).not.toMatch(PRIVATE);
    await later.quit();
    const last = await start(engine, dir);
    expect(shown((await last.chat()).chips())).toEqual(AFTER);
    expect(ever()).not.toMatch(PRIVATE);
    await last.quit();
  });

  it("is unnamed in a message on its way as the app ended, which says that one of its files is gone", async () => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    const at = await begun(app);
    app.answer = () => new Promise(none);
    await at.press();
    await app.quit();
    const later = await start(engine, dir);
    const back = await later.chat();
    expect(back.words()).toBe(WHOLE.text);
    expect(shown(back.chips())).toEqual(AFTER);
    expect(back.chips().map((chip) => chip.includes(LOST))).toEqual([false, true, false]);
    expect(ever()).not.toMatch(PRIVATE);
    await later.quit();
  });

  it("stays sent when the answer doesn't name the message, and is still known to Edit", async () => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    const at = await begun(app);
    app.answer = async () => null;
    await at.press();
    expect(app.sent).toEqual([WHOLE]);
    expect([at.words(), at.chips()]).toEqual(["", []]);
    app.back = {
      ...{ text: WHOLE.text, attachments: onEngine, sendId: sends(app)[0]!.sendId! },
    };
    await at.ask(WAITS);
    await at.edit();
    expect(shown(at.chips())).toEqual(ORDER);
    expect(ever()).not.toMatch(PRIVATE);
    await app.quit();
  });

  it.each([
    ["as its answer named it", "m1"],
    ["though its answer didn't", null],
  ])(
    "is unnamed each time a failed message is tried again and taken back, %s",
    async (_, messageId) => {
      const [engine, dir] = [engineId(), folder()];
      const ever = everKept(dir);
      const first = await start(engine, dir);
      const at = await begun(first);
      first.answer = async () => messageId && { messageId };
      await at.press();
      const { sendId } = sends(first)[0]!;
      await at.close();
      await first.quit();
      // m1 failed, and stays in its chat: each try is a new message, with copies of its files.
      for (const [attempt, id] of ["m2", "m3", "m4"].entries()) {
        const app = await start(engine, dir);
        const attachments = onEngine.map((file) => ({ ...file, id: `${id}-${file.id}` }));
        app.back = { text: WHOLE.text, attachments, sendId: sendId! };
        await app.beforeAgain("m1");
        app.back.sendId = sendAgainId("m1", attempt + 1);
        const waits = { ...(WAITS as { outbox: object[] }).outbox[0], id };
        const box = await app.chat("t1", { ...WAITS, outbox: [waits] } as object);
        await box.edit();
        expect(box.words().trim()).toBe(WHOLE.text);
        expect(shown(box.chips())).toEqual(ORDER);
        expect(ever()).not.toMatch(PRIVATE);
        const saved = kept.get(`clawtrate.draft-engine-files.engine:${engine}|t1`)!;
        expect(JSON.parse(saved).map((file: AttachmentInfo) => [file.id, file.fileName])).toEqual(
          attachments.map((file, place) => [file.id, AFTER[place]]),
        );
        // Not sent: the box is emptied, and the failed message tried again.
        await box.ask(QUIET);
        for (const name of ORDER) await box.takeOff(name);
        await box.type("");
        await app.quit();
      }
      expect(ever()).not.toMatch(PRIVATE);
    },
  );

  it("is unnamed in a message that Stop and settle leaves beside a draft for another bot", async () => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    const at = await begun(app);
    await at.press();
    app.back = {
      ...{ text: WHOLE.text, attachments: onEngine, sendId: sends(app)[0]!.sendId! },
    };
    await at.close();
    await app.quit();
    const juniper = { botId: "juniper", name: "Juniper", insert: "@Juniper" };
    kept.set(`clawtrate.draft-hand-to.engine:${engine}|t1`, JSON.stringify(juniper));
    const later = await start(engine, dir);
    later.back = app.back;
    await later.settle();
    const waits = [...kept].flatMap(([name, value]) =>
      name.startsWith("clawtrate.draft-sending.") ? [JSON.parse(value)] : [],
    );
    expect(waits.map(({ files }) => files.map(({ name }: { name: string }) => name))).toEqual([
      AFTER,
    ]);
    expect(ever()).not.toMatch(PRIVATE);
    // The copy says which it is by now, so nothing else has to.
    expect([...kept.keys()].join()).not.toContain("draft-private-files");
    await later.quit();
  });

  it("stays with its draft, unnamed, when the engine refuses the message and keeps its files", async () => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    const at = await begun(app);
    const ids = app.files().map(({ info }) => info!.id);
    const files = {
      kept: ids.map((id, place) => ({ id, file: onEngine[place] })),
      missing: [],
    };
    app.answer = () => Promise.reject(Object.assign(new Error("Not now."), { files }));
    await at.press();
    expect(shown(at.chips())).toEqual(ORDER);
    expect([...kept.keys()].join()).not.toContain("draft-private-files");
    await app.quit();
    const later = await start(engine, dir);
    expect(shown((await later.chat()).chips())).toEqual(AFTER);
    expect(ever()).not.toMatch(PRIVATE);
    await later.quit();
  });

  it.each([
    ["back in its box", ""],
    ["while it waits for its box", "To another bot"],
  ])("is named by no reason that is kept when the engine refuses it, %s", async (_, typed) => {
    const [engine, dir] = [engineId(), folder()];
    const ever = everKept(dir);
    const app = await start(engine, dir);
    app.keepsWhy = true;
    const at = await begun(app);
    const refused = Promise.withResolvers<never>();
    app.answer = () => refused.promise;
    await at.press();
    // Another question is open by then, so the message waits beside the box.
    if (typed) {
      await at.ask(asking(false));
      await at.type(typed);
    }
    const reason = "made-up-door.txt is too large. Files can be up to 32 MB.";
    await act(async () => refused.reject(new Error(reason)));
    await settled();
    // This window says it in full.
    if (typed) expect(ever()).toContain("draft-sending");
    else {
      expect(app.why().map((each) => each.reason)).toEqual([reason]);
      expect(shown(at.chips())).toEqual(ORDER);
    }
    expect(ever()).not.toMatch(PRIVATE);
    await app.quit();

    const later = await start(engine, dir);
    later.keepsWhy = true;
    const back = await later.chat();
    // What was begun to that question keeps the box, though it is gone by now.
    if (typed) {
      expect(back.words()).toBe(typed);
      await back.type("");
    }
    expect(back.words()).toContain(WHOLE.text);
    expect(later.why()).toMatchObject([{ title: "Couldn't send this message." }]);
    expect(JSON.stringify(later.why())).not.toMatch(PRIVATE);
    expect(ever()).not.toMatch(PRIVATE);
    await later.quit();
  });
});

const mapFile = (text: string) => new File([text], "map.txt", { type: "text/plain" });

it.each(["first", "second"] as const)(
  "#6648: a late %s read cannot undo Choose again after a task switch",
  async (which) => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat();
    await at.type("North");
    await at.add("map.txt", "left");
    const original = mapFile("past");
    const late = Promise.withResolvers<ArrayBuffer>();
    const failed = Promise.withResolvers<ArrayBuffer>();
    const [first, second] = which === "first" ? [late, failed] : [failed, late];
    const reads = vi
      .spyOn(original, "arrayBuffer")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await at.drop(original);
    await at.close();

    const other = await app.chat("t2");
    await other.type("South");
    // The first task still has a pending read. Wait just for this task's file.
    await other.drop(mapFile("away"));
    await waitUntil(() => other.busy() === 0, "the other task's file saved");
    await other.close();

    const back = await app.chat();
    expect(reads).toHaveBeenCalledTimes(2);
    await act(async () => failed.reject(new Error("Can't read")));
    await waitUntil(() => back.has("Choose again for map.txt, 2 of 2"), "one failed read");
    const choose = back.chooseAgain("map.txt, 2 of 2");
    await act(async () => late.resolve(await mapFile("past").arrayBuffer()));
    await settled();
    await back.press();
    expect(app.sent).toEqual([]);
    expect(back.has("Choose again for map.txt, 2 of 2")).toBe(true);
    await choose(mapFile("next"));
    await waitUntil(() => back.loses() === 0, "the replacement saved");
    const [left, away, past, next] = app.attached;
    expect(app.attached).toHaveLength(4);
    expect(app.released).toContain(past);
    expect(inFolder(dir).sort()).toEqual([left, away, next].sort());
    await app.quit();

    const later = await start(engine, dir);
    const north = await later.chat();
    expect(later.sent).toEqual([]);
    await north.press();
    await north.close();
    const south = await later.chat("t2");
    await south.press();
    expect(later.sent).toEqual([
      { text: "North", files: ["left", "next"] },
      { text: "South", files: ["away"] },
    ]);
    expect(inFolder(dir)).toEqual([]);
    await later.quit();
  },
);

it("#6648: a stale Choose again cannot replace another task's failed file", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const failed = () => {
    const file = mapFile("lost");
    vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("Can't read"));
    return file;
  };
  const first = await app.chat();
  await first.drop(failed());
  const stale = first.chooseAgain("map.txt");
  await first.close();
  const other = await app.chat("t2");
  await other.drop(failed());
  await stale(mapFile("late"));
  expect(other.has("Choose again for map.txt")).toBe(true);
  expect(app.attached).toEqual([]);
  const west = mapFile("west");
  const read = Promise.withResolvers<ArrayBuffer>();
  vi.spyOn(west, "arrayBuffer").mockReturnValue(read.promise);
  await other.chooseAgain("map.txt")(west);
  await other.close();
  const back = await app.chat();
  await act(async () => read.resolve(await mapFile("west").arrayBuffer()));
  await settled();
  expect(back.has("Choose again for map.txt")).toBe(true);
  await back.chooseAgain("map.txt")(mapFile("east"));
  await waitUntil(() => back.loses() === 0, "both replacements saved");
  await app.quit();

  const later = await start(engine, dir);
  await (await later.chat()).press();
  await (await later.chat("t2")).press();
  expect(later.sent).toEqual([
    { text: "", files: ["east"] },
    { text: "", files: ["west"] },
  ]);
  await later.quit();
});

it("#6648: a file that moved, added beside a secret, is written nowhere once it is chosen again", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat("t1", asking(true));
  const read = vi.spyOn(File.prototype, "arrayBuffer").mockRejectedValueOnce(new Error("moved"));
  await at.add("key.txt", "made-up-gate-key", "text/plain", false);
  expect(at.chips()[0]).toContain("Couldn't be read.");
  read.mockRestore();
  // The question is over by the time the file is found again.
  await at.ask(QUIET);
  await at.chooseAgain("key.txt")(new File(["made-up-gate-key"], "key.txt"));
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "that it isn't kept");
  expect(inFolder(dir)).toEqual([]);
  await app.quit();
});

/** Adds a file that moves before it is read. */
async function addMoved(
  at: Awaited<ReturnType<Awaited<ReturnType<typeof start>>["chat"]>>,
  name = "map.txt",
  changed?: number,
) {
  const read = vi.spyOn(File.prototype, "arrayBuffer").mockRejectedValueOnce(new Error("moved"));
  await at.add(name, "East", "text/plain", false, changed);
  read.mockRestore();
}
const UNREAD = "Couldn't be read. It may have moved.";

it("#6648: Choose again opens its picker again after each time it is cancelled", async () => {
  const app = await start(engineId(), folder());
  const at = await app.chat();
  await addMoved(at);
  for (const times of [1, 2, 3]) {
    await at.openAgain();
    expect(at.opened()).toBe(times);
    await at.cancelAgain();
    expect(at.has("Choose again for map.txt")).toBe(true);
  }
  await app.quit();
});

it.each(["chosen again", "removed"])(
  "#6648: after a restart a moved file waits in its place beside its namesake until it is %s",
  async (how) => {
    const [engine, dir] = [engineId(), folder()];
    const first = await start(engine, dir);
    const at = await first.chat();
    await at.type("First East, then West");
    await addMoved(at);
    await at.add("map.txt", "West", "text/plain", false);
    await waitUntil(() => first.files().some(({ onDisk }) => onDisk), "West on the disk");
    await first.quit();

    // Also over a start in which nothing was done about it.
    await (await start(engine, dir)).quit();
    const next = await start(engine, dir);
    const back = await next.chat();
    expect(back.words()).toBe("First East, then West");
    expect(back.chips().map((chip) => chip.includes(UNREAD))).toEqual([true, false]);
    expect(back.has("wasn't kept")).toBe(false);
    await back.press();
    expect(next.sent).toEqual([]);
    if (how === "removed") await back.takeOff("map.txt, 1 of 2");
    else {
      await back.chooseAgain("map.txt, 1 of 2")(mapFile("East"));
      await waitUntil(() => back.loses() === 0, "East on the disk");
    }
    await back.press();
    const files = how === "removed" ? ["West"] : ["East", "West"];
    expect(next.sent).toEqual([{ text: "First East, then West", files }]);
    await next.quit();

    const last = await start(engine, dir);
    expect((await last.chat()).chips()).toEqual([]);
    await last.quit();
  },
);

it.each([
  ["on its own", "chosen again", ["East"]],
  ["beside its namesake", "chosen again", ["East", "West"]],
  ["beside its namesake", "removed", ["West"]],
] as const)(
  "#6648: with the browser's storage lost, a moved file %s is back with its words, which wait until it is %s",
  async (beside, how, files) => {
    const [engine, dir, copy] = [engineId(), folder(), tempDir("unsent-words-")];
    const two = beside === "beside its namesake";
    const first = await start(engine, dir, undefined, copy);
    const at = await first.chat();
    await at.type("The map of the beds");
    await addMoved(at);
    if (two) {
      await at.add("map.txt", "West", "text/plain", false);
      await waitUntil(() => first.files().some(({ onDisk }) => onDisk), "West on the disk");
    }
    await first.quit();

    kept.clear();
    const next = await start(engine, dir, undefined, copy);
    const back = await next.chat();
    expect(back.words()).toBe("The map of the beds");
    const chips = back.chips().map((chip) => chip.includes(UNREAD));
    // Pressed first: words that went alone say more than a chip that isn't there.
    await back.press();
    expect(next.sent).toEqual([]);
    expect(chips).toEqual(two ? [true, false] : [true]);
    await back.openAgain();
    await back.cancelAgain();
    await back.press();
    expect(next.sent).toEqual([]);
    const name = two ? "map.txt, 1 of 2" : "map.txt";
    if (how === "removed") await back.takeOff(name);
    else {
      await back.chooseAgain(name)(mapFile("East"));
      await waitUntil(() => back.loses() === 0, "East on the disk");
    }
    await back.press();
    expect(next.sent).toEqual([{ text: "The map of the beds", files }]);
    await next.quit();

    // Nor does what went come back, with the storage lost once more.
    kept.clear();
    const last = await start(engine, dir, undefined, copy);
    const after = await last.chat();
    expect([after.words(), ...after.chips()]).toEqual([""]);
    await last.quit();
  },
);

it.each([false, true])(
  "#6575 #6648: a moved file is told from its namesake by its time after a restart (storage lost: %s)",
  async (lost) => {
    const [engine, dir, copy] = [engineId(), folder(), tempDir("unsent-words-")];
    const times = [14, 15].map((day) => new Date(2026, 10, day, 9, 14).getTime());
    const first = await start(engine, dir, undefined, copy);
    const at = await first.chat();
    await addMoved(at, "map.txt", times[0]);
    await at.add("map.txt", "West", "text/plain", false, times[1]);
    await waitUntil(() => first.files().some(({ onDisk }) => onDisk), "West on the disk");
    const was = at.removes();
    expect(was).toEqual([
      expect.stringMatching(/^Remove map\.txt, 1 of 2 · Changed /),
      expect.stringMatching(/^Remove map\.txt, 2 of 2 · Changed /),
    ]);
    await first.quit();
    if (lost) kept.clear();
    const next = await start(engine, dir, undefined, copy);
    const back = await next.chat();
    expect(next.files().map(({ changed }) => changed)).toEqual(times);
    expect(back.removes()).toEqual(was);
    expect(back.chips()[0]).toContain(UNREAD);
    // Both say it on their chips, not only to a screen reader.
    for (const [place, chip] of back.chips().entries())
      expect(chip).toContain(/Changed .*/.exec(was[place]!)![0]);
    await next.quit();
  },
);

it("#6648: a moved file added beside a secret is not in the second copy either", async () => {
  const [engine, dir, copy] = [engineId(), folder(), tempDir("unsent-words-")];
  const first = await start(engine, dir, undefined, copy);
  const at = await first.chat("t1", asking(true));
  const changed = new Date(2026, 10, 14, 9, 14).getTime();
  await addMoved(at, "made-up-gate-key.txt", changed);
  // Beside one that is.
  await at.ask(QUIET);
  await addMoved(at);
  await at.type("Which gate?");
  await first.quit();
  const said = readFileSync(join(copy, "words"), "utf8");
  expect(said).toContain("map.txt");
  expect(said).not.toContain("made-up-gate-key");
  expect(said).not.toContain(String(changed));
});

it("#6648: a file chosen again once its chat was left takes its place, and goes once", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat();
  await at.type("First East, then West");
  await addMoved(at);
  await at.add("map.txt", "West", "text/plain", false);
  await at.openAgain();
  await at.close();
  await at.pickAgain("map.txt", "East");
  expect(at.said).toEqual(["map.txt is in your message to Ada in “Garden”."]);
  const back = await app.chat();
  // Not by the names in the folder: one half written has its name there as well.
  await waitUntil(() => back.loses() === 0, "both on the disk");
  expect(inFolder(dir)).toHaveLength(2);
  await app.quit();
  expect(app.sent).toEqual([]);
  expect(back.has("Choose again")).toBe(false);

  const later = await start(engine, dir);
  await (await later.chat()).press();
  expect(later.sent).toEqual([{ text: "First East, then West", files: ["East", "West"] }]);
  expect(inFolder(dir)).toEqual([]);
  await later.quit();
});

it("#6648: a file chosen again once its chat was left isn't added where the moved one was removed", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat();
  await addMoved(at);
  await at.openAgain();
  await at.close();
  const back = await app.chat();
  await back.takeOff("map.txt");
  await at.pickAgain("map.txt", "East");
  expect(at.said).toEqual([
    "The file wasn't added. The one to replace isn't in your message to Ada any more.",
  ]);
  expect(back.chips()).toEqual([]);
  expect(app.attached).toEqual([]);
  expect(inFolder(dir)).toEqual([]);
  await app.quit();
});

it.each([
  ["that moved beside a secret", asking(true), QUIET],
  ["whose chat then asked for a secret", QUIET, asking(true)],
] as const)(
  "#6648: a file chosen again for one %s, once its chat was left, is refused, unnamed and written nowhere",
  async (which, first, then) => {
    const [engine, dir] = [engineId(), folder()];
    const app = await start(engine, dir);
    const at = await app.chat("t1", first);
    await addMoved(at, "door.txt");
    if (first !== QUIET) await at.ask(then);
    await at.openAgain();
    if (first === QUIET) await at.ask(then);
    await at.close();
    let writes = 0;
    disk.wrote = () => (writes += 1);
    await at.pickAgain("gate-key.txt", "made-up-gate-key");
    expect(at.said).toEqual(["The file wasn't added. Choose it again in the chat with Ada."]);
    expect(writes).toBe(0);
    const nothing = () => {
      expect(app.attached).toEqual([]);
      expect(inFolder(dir)).toEqual([]);
      expect(JSON.stringify([...kept])).not.toMatch(/gate-key/);
    };
    nothing();
    // The one that moved still waits for its choice, in this window.
    const back = await app.chat();
    expect(back.chips()).toHaveLength(1);
    expect(back.has("Choose again for door.txt")).toBe(true);
    await back.press();
    expect(app.sent).toEqual([]);
    await app.quit();
    const later = await start(engine, dir);
    const next = await later.chat();
    // Only one that moved beside no secret says so after a restart.
    expect(next.chips()).toHaveLength(which.startsWith("that") ? 0 : 1);
    expect(later.went).toEqual([]);
    nothing();
    await later.quit();
  },
);

it("#6648: a file chosen again in the box, after a secret was asked for with the picker open, isn't kept", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat();
  await addMoved(at);
  await at.openAgain();
  await at.ask(asking(true));
  await at.ask(QUIET);
  await at.chooseAgain("map.txt")(mapFile("made-up-gate-key"));
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "that it isn't kept");
  expect(inFolder(dir)).toEqual([]);
  await app.quit();
});

it("#6648: a moved file is there after a restart with no words, and hides no note of another", async () => {
  const engine = engineId();
  const first = await start(engine, null);
  const at = await first.chat();
  // One whose name no list may hold takes no other with it.
  await addMoved(at, "a\\b.txt");
  await addMoved(at);
  expect(at.loses()).toBe(1);
  await at.add("plan.txt");
  await first.quit();

  const next = await start(engine, null);
  const back = await next.chat();
  expect(back.chips()).toHaveLength(1);
  expect(back.chips()[0]).toContain(`map.txt${UNREAD}`);
  expect(back.has("a\\\\b.txt and plan.txt weren't kept.")).toBe(true);
  await back.press();
  expect(next.sent).toEqual([]);
  await next.quit();
});

it("#6648: a moved file added beside a secret leaves nothing of itself in the browser's storage", async () => {
  const [engine, dir] = [engineId(), folder()];
  const first = await start(engine, dir);
  const at = await first.chat("t1", asking(true));
  await addMoved(at, "made-up-gate-key.txt");
  // Beside one that the next start does have.
  await at.ask(QUIET);
  await addMoved(at);
  await at.type("Which gate?");
  expect(JSON.stringify([...kept])).toContain("map.txt");
  expect(JSON.stringify([...kept])).not.toContain("made-up-gate-key");
  await first.quit();

  const next = await start(engine, dir);
  const back = await next.chat();
  expect(back.chips()).toHaveLength(1);
  expect(back.has("made-up-gate-key")).toBe(false);
  await next.quit();
});

it("#6134: a file on the disk that nothing can name for the next start says that it isn't kept", async () => {
  const minute = minutes();
  const app = await start(engineId(), folder());
  const at = await app.chat();
  const { setItem } = localStorage;
  localStorage.setItem = (name, value) => {
    if (name.startsWith("clawtrate.draft-held-files.")) throw new Error("no room in the storage");
    setItem(name, value);
  };
  await at.add("plan.txt", "Beds first.", "text/plain", false);
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === true, "that it isn't kept");
  expect(at.loses()).toBe(1);
  // With room in the storage again, it is named by itself.
  localStorage.setItem = setItem;
  await minute();
  await waitUntil(() => at.chips()[0]?.includes(CLOSES) === false, "that it is kept");
  expect(at.loses()).toBe(0);
  await app.quit();
});

it("#6134: a file says nothing of it while it is being written", async () => {
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat();
  const spy = vi.spyOn(WindowFiles.prototype, "store").mockImplementation(() => new Promise(none));
  onTestFinished(() => spy.mockRestore());
  await at.add("plan.txt", "Beds first.", "text/plain", false);
  expect(at.chips()[0]).toContain("plan.txt");
  expect(at.chips()[0]).not.toContain(CLOSES);
  await app.quit();
});

it("#6648: a moved file that the browser has no room to name counts as lost by a restart, until it has", async () => {
  const minute = minutes();
  const [engine, dir] = [engineId(), folder()];
  const app = await start(engine, dir);
  const at = await app.chat();
  await at.type("The map of the beds");
  const { setItem } = localStorage;
  localStorage.setItem = (name, value) => {
    if (name.startsWith("clawtrate.draft-unread-files.")) throw new Error("no room in the storage");
    setItem.call(localStorage, name, value);
  };
  await addMoved(at);
  expect(at.chips()[0]).toContain(UNREAD);
  await waitUntil(() => at.loses() === 1, "that a restart loses it");
  // With room in the storage again, it is named by itself, and a restart has it.
  localStorage.setItem = setItem;
  await minute();
  await waitUntil(() => at.loses() === 0, "that it is kept");
  await app.quit();

  const next = await start(engine, dir);
  expect((await next.chat()).chips()[0]).toContain(UNREAD);
  await next.quit();
});

/** Numbers from 0 up to 1 that are the same for each run of a seed. */
function seeded(seed: number) {
  let at = seed;
  return () => {
    at = (at + 0x6d2b79f5) | 0;
    let mixed = Math.imul(at ^ (at >>> 15), 1 | at);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
/** The ids of the whole files in what a folder holds, by either of their names. */
function wholeIn(files: ReadonlyMap<string, Buffer>): string[] {
  return [...files].flatMap(([name, all]) => {
    const line = all.subarray(0, all.indexOf("\n") + 1);
    const id = name.replace(/\.part$/, "");
    if (line.length === 0) return [];
    const { info } = JSON.parse(line.toString()) as { info: AttachmentInfo };
    return all.length === line.length + info.sizeBytes ? [id] : [];
  });
}
const NAME = "map.txt";

describe("#6448 #6484: wherever the app ends while files are added, saved again, edited or sent", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "two starts later each saved file is in its box, in its place (seed %i)",
    async (seed) => {
      const random = seeded(seed);
      const [engine, dir, minute] = [engineId(), folder(), minutes()];
      const app = await start(engine, dir);
      const at = await app.chat();
      /** The ids of those that were taken off, or that the engine has with their message. */
      const gone = new Set<string>();
      /** The files as the box last showed them. */
      let order: string[] = [];
      const ends = new Map<string, () => Promise<string[]>>();
      let step = "";
      const steps: Record<string, number> = {};

      disk.wrote = () => {
        const storage = [...kept];
        const files = new Map(inFolder(dir).map((name) => [name, readFileSync(join(dir, name))]));
        const [was, lost, found, edited] = [order, new Set(gone), app.found, app.edited];
        const whole = wholeIn(files).filter((id) => !lost.has(id));
        // One that Edit took out of its chat is the engine's, and has no copy here.
        if (edited === "taken-back" && !lost.has("west")) whole.push("west");
        const [taken, blocked, old] = [random(), random() < 0.5, random() < 0.5];
        const key = JSON.stringify([storage, [...files.keys()], [...files.values()].map(String)]);
        if (ends.has(key)) return;
        const name = `${step} ${(steps[step] = (steps[step] ?? 0) + 1)}`;
        ends.set(key, async () => {
          const problems: string[] = [];
          const now = folder();
          mkdirSync(now, { recursive: true });
          for (const [file, bytes] of files) {
            writeFileSync(join(now, file), bytes);
            const written = new Date(Date.now() - (old ? 10 * DAY_MS : 0));
            utimesSync(join(now, file), written, written);
          }
          kept.clear();
          for (const [each, value] of storage) kept.set(each, value);
          for (const which of ["first", "second"]) {
            disk.blocked = blocked && which === "first";
            const next = await start(engine, now);
            Object.assign(next, { found, edited });
            const back = await next.chat();
            const shown = next.files();
            const there = shown.flatMap(({ info, missing }) => (info && !missing ? [info.id] : []));
            const says = (what: string) =>
              problems.push(`${name}, ${which} start: ${what} [${there}] of [${was}]`);
            if (whole.some((id) => !there.includes(id))) says(`a file is lost (${whole})`);
            if (new Set(there).size !== there.length) says("a file is there twice");
            if (found === "sent" && there.length > 0) says("a file that was sent is back");
            const places = there.filter((id) => was.includes(id)).map((id) => was.indexOf(id));
            if (places.some((place, i) => place < (places[i - 1] ?? 0))) says("another order");
            if (which === "second" && back.chips().length > 0) {
              const off = Math.floor(taken * shown.length);
              const id = shown[off]!.info!.id;
              const label = shown.length > 1 ? `${NAME}, ${off + 1} of ${shown.length}` : NAME;
              await back.takeOff(label);
              const left = next.files().map(({ info }) => info!.id);
              if (
                left.join() !==
                shown.flatMap(({ info }) => (info!.id === id ? [] : info!.id)).join()
              )
                says(`Remove at ${off + 1} left [${left}]`);
              const kepts = whole.filter((each) => each !== id && each !== "west");
              if (kepts.some((each) => !inFolder(now).includes(each)))
                says("Remove deleted another file");
            }
            await next.quit();
          }
          return problems;
        });
      };

      const does = {
        add: async () => {
          step = "attach";
          await at.add(NAME, `Gate ${Math.floor(random() * 90) + 10} open`);
        },
        retry: async () => {
          step = "retry";
          disk.full = true;
          await at.add(NAME, `Gate ${Math.floor(random() * 90) + 10} open`, "text/plain", false);
          disk.full = false;
          await minute();
          await waitUntil(() => at.loses() === 0, "it on the disk");
        },
        edit: async () => {
          step = "edit";
          const west = { id: "west", fileName: NAME, mimeType: "text/plain", sizeBytes: 12 };
          app.back = { text: "And west", attachments: [west] };
          await at.ask(WAITS);
          await at.edit();
          await at.ask(QUIET);
        },
      };
      const todo = [does.add, does.retry, does.edit].map((run) => ({ run, at: random() }));
      for (const { run } of todo.toSorted((a, b) => a.at - b.at)) {
        await run();
        order = app.files().map(({ info }) => info!.id);
      }
      step = "remove";
      const off = Math.floor(random() * 3);
      gone.add(app.files()[off]!.info!.id);
      await at.takeOff(`${NAME}, ${off + 1} of 3`);
      step = "send";
      app.answer = async () => {
        app.found = "sent";
        for (const { info } of sending) gone.add(info!.id);
        return { messageId: "m3" };
      };
      const sending = app.files();
      await at.press();
      await waitUntil(() => at.chips().length === 0, "the message gone");
      disk.wrote = () => {};
      await app.quit();

      expect(Object.keys(steps)).toEqual(
        expect.arrayContaining(["attach", "retry", "edit", "send"]),
      );
      const problems: string[] = [];
      for (const end of ends.values()) problems.push(...(await end()));
      expect(problems).toEqual([]);
      expect(ends.size).toBeGreaterThan(30);
    },
    60_000,
  );
});
