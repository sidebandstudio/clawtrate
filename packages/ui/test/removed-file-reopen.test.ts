// A file taken off a message stays off after the app closed and opened again (#8608), also where the
// browser's storage had no room for the message's other files and the disk kept the file itself. The
// real composer and the store the desktop app keeps files in, on a folder of the test's own. Both
// failures are scripted: nothing here fills a disk or a storage.
import {
  initialState,
  type AttachmentInfo,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type SendLimits,
} from "@clawtrate/core";
import { existsSync, unlinkSync } from "node:fs";
import type * as Sync from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { answerWaitingFiles, WindowFiles } from "../../../apps/desktop/src/host/waiting-files.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AttachFiles, Composer } from "../src/Composer.tsx";
import { act, create, drawnText, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

/** Whether another program holds the waiting files, so that none can be removed. */
const disk = vi.hoisted(() => ({ held: false }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Sync>();
  const rmSync: typeof real.rmSync = (path, options) => {
    if (disk.held && String(path).includes("waiting-files"))
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    real.rmSync(path, options);
  };
  return { ...real, rmSync };
});

setUpRailWorld();
/** The browser's storage. One that is `full` takes no longer value, and still a shorter one. */
const kept = new Map<string, string>();
let full = false;
/** Whether it refuses what is written under `name`, a shorter value too. It still lets one go. */
let refuses: (name: string, value: string) => boolean = () => false;
/** Whether it doesn't let go of what is under `name` either: then nothing can be written down. */
let locks: (name: string) => boolean = () => false;
/** What the engine says to a command, or how it fails; undefined where it does as ever. */
let engine: (command: BridgeCommand) => unknown = () => undefined;
/** The messages that wait in the chat. */
let outbox: unknown[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if (refuses(name, value)) throw new Error("QuotaExceededError");
      if (full && value.length > (kept.get(name)?.length ?? 0))
        throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => {
      if (locks(name)) throw new Error("NoModificationAllowedError");
      kept.delete(name);
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  kept.clear();
  full = disk.held = false;
  refuses = locks = () => false;
  engine = () => undefined;
  outbox = [];
});

const none = () => {};
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
const DRAFT = "engine:garden|t1";
const LIST = `clawtrate.draft-held-files.${DRAFT}`;
const ORDER = `clawtrate.draft-file-order.${DRAFT}`;
/** The names alone, kept beside words: the next start says which of them wasn't kept. */
const NAMES = `clawtrate.draft-files.${DRAFT}`;
/** The files the storage names for the next start. */
const named = () => JSON.parse(kept.get(LIST) ?? "[]") as AttachmentInfo[];
const TRANSCRIPT = {
  items: [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }],
  ...{ runs: [], outbox: [], questions: [], pendingCards: [] },
};

/**
 * The app as it starts on the folder `dir` with the storage as it is, and the box of its chat. With
 * no folder nothing keeps the files themselves.
 */
async function start(dir: string | null, task = "t1") {
  vi.resetModules();
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Composer: Box, followDraft } = await import("../src/Composer.tsx");
  const { followHeldFiles } = await import("../src/kept-files.ts");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  const files = new WindowFiles();
  if (dir !== null) files.keepIn(dir);
  onTestFinished(async () => void (await files.store([])));
  /** Each message that went, with what was in its files. */
  const sent: { text: string; files: string[] }[] = [];
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    const waiting = answerWaitingFiles(command, files, () => false);
    if (waiting) return waiting.answer;
    const said = await engine(command);
    if (said !== undefined) return said;
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    if (command.type === "releaseAttachments") return files.release(command.attachmentIds);
    if (command.type !== "sendMessage") return {};
    const ids = command.attachmentIds ?? [];
    files.bring(ids, 1);
    const went = files.get(ids).map(({ content }) => String(Buffer.from(content, "base64")));
    sent.push({ text: command.text, files: went });
    return { messageId: "m2" };
  };
  /** The host takes a file, as for the box here or for another window's. */
  const hold = (name: string, words: string) =>
    files.add(
      { fileName: name, mimeType: "text/plain" },
      words.length,
      () => Buffer.from(words).toString("base64"),
      ...([undefined, 1] as const),
    );
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const state = {
    ...{ ...initialState, connection: { ...initialState.connection, gatewayId: "garden", ...may } },
    bots: [{ id: "ada", name: "Ada" }],
    tasksByBot: {
      ada: ["t1", "t2"].map((key) => ({
        ...{ key, botId: "ada", title: "Garden", isMain: key === "t1" },
      })),
    },
  } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
    attach: async ({ name, data }: { name: string; data: ArrayBuffer }) =>
      hold(name, String(Buffer.from(data))),
  } as unknown as ClawtrateBridge;
  const stop = followHeldFiles(bridge);
  const attachFiles: { current: AttachFiles | null } = { current: null };
  let tree!: ReturnType<typeof create>;
  let shown = { key: task, taskKey: task, limits: null as SendLimits | null };
  const box = () =>
    createElement(Box, {
      ...{ bot: { id: "ada", name: "Ada" }, gateway: "engine:garden", gatewayId: "garden" },
      ...{
        ...shown,
        transcript: { ...TRANSCRIPT, outbox },
        connected: true,
        canAnswer: true,
        newTasks: true,
      },
      ...{ notesHost: {}, quoteWrap: {}, notices: [], focusRef: { current: null } },
      ...{ attachFiles, onAnnounce: none, onLateFiles: none, onReview: none, onNotice: none },
      ...{ onDismissNotice: none, onClearNotices: none },
    } as unknown as ComponentProps<typeof Composer>);
  const links = { engine: true, gatewayId: "garden", tasks: [], bot: none } as never;
  const page = () => {
    const children = createElement(ThreadLinksContext, { value: links, children: box() });
    return createElement(BridgeProvider, { bridge, children });
  };
  const open = async () => {
    await act(() => void (tree = create(page())));
    await settled();
  };
  await open();
  const chips = () =>
    tree.root.findAll(({ type, props }) => type === "li" && props.className === "chip").map(textOf);
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
      onChange(event: unknown): void;
      onKeyDown(event: unknown): void;
    };
  const type = async (text: string) => {
    const target = { value: text, selectionStart: text.length };
    await act(() => field().onChange({ target }));
    await settled();
  };
  const press = async () => {
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const at = { preventDefault: none, stopPropagation: none, currentTarget };
    await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
    await settled();
  };
  /** The button `words` over the box is pressed. */
  const choose = async (words: string) => {
    const [button] = tree.root.findAll((node) => node.type === "button" && textOf(node) === words);
    await act(() => (button!.props as unknown as { onClick(): void }).onClick());
    await settled();
  };
  return {
    sent,
    chips,
    type,
    /** The host takes a file, as from the view that has it open. */
    hold,
    /** The host lets go of files, as where the engine has them now. One that is held stays. */
    release: (ids: string[]) =>
      ids.forEach((id) => {
        try {
          files.release([id]);
        } catch {
          // Another program has it.
        }
      }),
    /** What one message may carry changes, as after a reconnect. */
    async limit(limits: SendLimits | null) {
      shown = { ...shown, limits };
      await act(() => tree.update(page()));
      await settled();
    },
    /** The host's own copy of a file goes from the disk, whatever holds it. */
    loses: (id: string) => unlinkSync(join(dir!, id)),
    press,
    /** The person says that the files in the box are the ones to send. */
    keepThese: () => choose(chips().length === 1 ? "Keep this file" : "Keep these files"),
    /** What the box offers beside what it says of the files. */
    offers: () =>
      tree.root
        .findAll(({ type, props }) => type === "div" && props.className === "shelf-row")
        .flatMap((row) => row.findAll(({ type }) => type === "button").map(textOf)),
    choose,
    /** The chat was a stand-in, and its draft goes on under `task`. */
    async follow(to: string) {
      await act(() => {
        // Joined to a draft there, both show in a box drawn anew, as the conversation does it.
        const isSame = followDraft("engine:garden", "garden", task, to);
        shown = { ...shown, key: isSame ? shown.key : to, taskKey: to };
        tree.update(page());
      });
      await settled();
    },
    /** Whether the Send button can't be pressed, and why it says so. */
    held: () => {
      const { props } = tree.root.findAllByProps({ "data-testid": "send" })[0]!;
      return { off: props.disabled as unknown, why: props["aria-description"] as unknown };
    },
    /** The words in the box. */
    typed: () => (field() as unknown as { value: string }).value,
    /** Every word the box shows. */
    words: () => drawnText(tree.root),
    /** What the box says of files that weren't kept. */
    lost: () =>
      tree.root
        .findAll(({ type, props }) => type === "span" && props.className === "shelf-text")
        .map(textOf),
    /** Whether the file `id` is on the disk, written to its end. */
    has: (id: string) => dir !== null && existsSync(join(dir, id)),
    async add(name: string, words: string) {
      const file = new File([words], name, { type: "text/plain" });
      await act(() => attachFiles.current!([file] as unknown as FileList));
      await waitUntil(() => chips().some((chip) => chip.includes(name)), `${name} in the box`);
    },
    /** A file that another window put in this draft: this one never had it. */
    async addElsewhere(name: string, words: string) {
      const info = hold(name, words);
      await files.store([info.id]);
      const ids = JSON.parse(kept.get(ORDER) ?? JSON.stringify(named().map(({ id }) => id)));
      const order = JSON.stringify([...(ids as string[]), info.id]);
      // One that is asked of stays so, and one file alone has no order.
      if (named().length > 0 && kept.get(ORDER) !== "[]") kept.set(ORDER, order);
      kept.set(LIST, JSON.stringify([info, ...named()]));
    },
    async takeOff(name: string) {
      const [button] = tree.root.findAll(
        ({ type, props }) =>
          type === "button" && String(props["aria-label"]).startsWith(`Remove ${name}`),
      );
      await act(() => (button!.props as unknown as { onClick(): void }).onClick());
      await settled();
    },
    async send(text: string) {
      await type(text);
      await press();
      await waitUntil(() => sent.length > 0, "the message to go");
    },
    /** Another chat is opened, then this one again: it has a new box. */
    async reopenChat() {
      await act(() => tree.unmount());
      await open();
    },
    async minute() {
      await act(() => void vi.advanceTimersByTime(60_000));
      await settled();
    },
    /** The app is gone at once: its page writes nothing any more. */
    async exit() {
      const was = [...kept];
      stop();
      await act(() => tree.unmount());
      await settled();
      kept.clear();
      for (const [name, value] of was) kept.set(name, value);
    },
  };
}

const LONG = `${"the-beds-behind-the-old-shed-".repeat(6)}.txt`;
const NOT_KEPT = "Won't be kept if Clawtrate closes.";

/**
 * plan.txt and beds.txt are saved, and another window's pond.txt. The storage is full, so it doesn't
 * take the name of a fourth. Then plan.txt is taken off, while another program holds it. The box holds
 * `words` meanwhile, and another window wrote the names `elsewhere` for its own files.
 */
async function takenOff(dir: string, words = "", elsewhere: string[] = []) {
  const app = await start(dir);
  if (words) await app.type(words);
  await app.add("plan.txt", "The old plan.");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => app.has(id)),
    "both saved",
  );
  await settled();
  await app.addElsewhere("pond.txt", "The pond last.");
  const [pond, plan, beds] = named();
  if (elsewhere.length > 0)
    kept.set(NAMES, JSON.stringify([...elsewhere, ...JSON.parse(kept.get(NAMES)!)]));
  full = disk.held = true;
  await app.add(LONG, "Behind the shed.");
  await waitUntil(() => app.chips().at(-1)!.includes(NOT_KEPT), "that the long one isn't kept");
  expect(named()).toEqual([pond, plan, beds]);
  await app.takeOff("plan.txt");
  expect(app.chips()).toHaveLength(2);
  // It is still on the disk: the next start tells only by the names in the storage that it is off.
  expect(app.has(plan!.id)).toBe(true);
  return { app, beds: beds!, pond: pond! };
}

it("#8608: a file taken off while the storage is full stays off once the app opens again, and the others go with the message", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { app, beds, pond } = await takenOff(dir);
  expect.soft(named()).toEqual([pond, beds]);
  await app.exit();
  full = disk.held = false;

  const later = await start(dir);
  expect.soft(later.chips().join()).not.toContain("plan.txt");
  await later.send("Water these");
  expect(later.sent).toEqual([{ text: "Water these", files: ["Beds first.", "The pond last."] }]);
  await later.exit();
});

it("#8608: once the storage has room, the file it had none for is kept too, and the one taken off stays off", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { app, beds, pond } = await takenOff(dir);
  full = false;
  await app.minute();
  await waitUntil(() => !app.chips().join().includes(NOT_KEPT), "that the long one is kept");
  expect.soft(named().map(({ fileName }) => fileName)).toEqual(["pond.txt", "beds.txt", LONG]);
  expect.soft(named().slice(0, 2)).toEqual([pond, beds]);
  await app.exit();
  disk.held = false;

  const later = await start(dir);
  await later.send("Water these");
  expect(later.sent[0]!.files.toSorted()).toEqual([
    "Beds first.",
    "Behind the shed.",
    "The pond last.",
  ]);
  await later.exit();
});

const lostNote = (name: string) => `${name} wasn't kept. Add it again, or send without it.`;

it.each([
  ["nothing else was lost", [], []],
  ["another window's file was lost", ["shed.txt"], [lostNote("shed.txt")]],
])(
  "#8608: a file taken off beside words while the storage is full isn't asked for once the app opens again (%s)",
  async (_, elsewhere, says) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const { app } = await takenOff(dir, "Water these", elsewhere);
    await app.exit();
    full = disk.held = false;

    const later = await start(dir);
    expect.soft(later.lost()).toEqual(says);
    expect.soft(later.chips().join()).not.toContain("plan.txt");
    await later.send("Water these");
    expect(later.sent).toEqual([{ text: "Water these", files: ["Beds first.", "The pond last."] }]);
    await later.exit();
  },
);

it("#8608: a file lost before is still asked for once another is taken off while the storage is full", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const before = await start(dir);
  await before.type("Water these");
  await before.exit();
  kept.set(NAMES, JSON.stringify(["shed.txt"]));

  const { app } = await takenOff(dir);
  expect(app.lost()).toEqual([lostNote("shed.txt")]);
  await app.exit();
  full = disk.held = false;

  const later = await start(dir);
  expect(later.lost()).toEqual([lostNote("shed.txt")]);
  // Added again, it counts, and nothing is asked for.
  await later.add("shed.txt", "By the shed.");
  await waitUntil(() => later.lost().length === 0, "the note to go");
  await later.exit();
});

it("#8608: with room again before the app closes, the words are back with every file but the one taken off, and none is asked for", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { app } = await takenOff(dir, "Water these");
  full = false;
  await app.minute();
  await waitUntil(() => !app.chips().join().includes(NOT_KEPT), "that the long one is kept");
  await app.exit();
  disk.held = false;

  const later = await start(dir);
  expect.soft(later.lost()).toEqual([]);
  await later.send("Water these");
  expect(later.sent[0]!.files.toSorted()).toEqual([
    "Beds first.",
    "Behind the shed.",
    "The pond last.",
  ]);
  await later.exit();
});

it("#8608: of two files with one name, the one taken off while the storage is full isn't asked for, also after its chat was left", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add("plan.txt", "The new plan.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => app.has(id)),
    "both saved",
  );
  await settled();
  full = disk.held = true;
  await app.add(LONG, "Behind the shed.");
  await waitUntil(() => app.chips().at(-1)!.includes(NOT_KEPT), "that the long one isn't kept");
  await app.reopenChat();
  await app.takeOff("plan.txt, 1 of 2");
  await app.exit();
  full = disk.held = false;

  const later = await start(dir);
  expect.soft(later.lost()).toEqual([]);
  expect.soft(later.chips()).toHaveLength(1);
  await later.send("Water these");
  expect(later.sent).toEqual([{ text: "Water these", files: ["The new plan."] }]);
  await later.exit();
});

it.each([
  ["one is taken off", ["plan.txt, 2 of 2"], [lostNote("plan.txt")]],
  ["both are taken off", ["plan.txt, 2 of 2", "plan.txt"], []],
])(
  "#8608: of two files with one name whose second the full storage never took, the one left is still asked for (%s)",
  async (_, takenOff, says) => {
    const app = await start(null);
    await app.type("Water these");
    await app.add("plan.txt", "The old plan.");
    await waitUntil(() => kept.get(NAMES) === JSON.stringify(["plan.txt"]), "its name kept");
    full = true;
    await app.add("plan.txt", "The new plan.");
    await app.add(LONG, "Behind the shed.");
    expect(app.chips()).toHaveLength(3);
    expect(kept.get(NAMES)).toBe(JSON.stringify(["plan.txt"]));
    for (const name of takenOff) await app.takeOff(name);
    expect(app.chips()).toHaveLength(3 - takenOff.length);
    await app.exit();
    full = false;

    const later = await start(null);
    expect(later.chips()).toEqual([]);
    expect(later.lost()).toEqual(says);
    await later.exit();
  },
);

const stuckNote = (name: string) =>
  `Removing ${name} couldn't be saved. If Clawtrate closes, it may be back.`;
const CHECK = "These files may include one you removed. Check them before you send.";
const CHECK_ONE = "This file may be one you removed. Check it before you send.";
const EVERY = () => true;

/** Both saved with the words, and pond.txt from another window. Then plan.txt is off, unsaved. */
async function stuckOff(dir: string, second = "beds.txt", off = "plan.txt") {
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add(second, "Beds first.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => app.has(id)),
    "both saved",
  );
  await settled();
  await app.addElsewhere("pond.txt", "The pond last.");
  disk.held = true;
  await app.takeOff(off);
  expect(app.chips()).toHaveLength(1);
  expect(named()).toHaveLength(3);
  return app;
}
const working = () => {
  disk.held = false;
  refuses = locks = () => false;
};

it.each([
  ["no write at all", EVERY],
  ["only the list of files", (name: string) => name === LIST],
])(
  "#8608: a file whose removal neither the storage nor the disk took never goes with the message unasked (refused: %s)",
  async (_, refused) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    refuses = (name) => disk.held && refused(name);
    const app = await stuckOff(dir);
    expect(app.lost()).toEqual([stuckNote("plan.txt")]);
    // To another chat and back: it is off here.
    await app.reopenChat();
    expect(app.chips()).toHaveLength(2);
    expect(app.chips().join()).not.toContain("plan.txt");
    await app.exit();
    working();

    // Not looked at, it asks at each start.
    for (let starts = 0; starts < 2; starts += 1) {
      const later = await start(dir);
      expect(later.chips()).toHaveLength(3);
      expect(later.lost()).toEqual([CHECK]);
      await later.press();
      expect(later.sent).toEqual([]);
      await later.exit();
    }

    const last = await start(dir);
    await last.takeOff("plan.txt");
    await last.press();
    expect(last.sent).toEqual([]);
    await last.keepThese();
    expect(last.lost()).toEqual([]);
    await last.exit();

    // Answered, it doesn't ask again, and nobody's file is lost.
    const after = await start(dir);
    expect(after.lost()).toEqual([]);
    await after.send("Water these");
    expect(after.sent[0]!.text).toBe("Water these");
    expect(after.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The pond last."]);
    await after.exit();
  },
);

/** plan.txt is off, with its copy gone from the disk, but the storage took no word of it. */
async function goneYetNamed(dir: string) {
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => app.has(id)),
    "both saved",
  );
  await settled();
  const [plan] = named();
  refuses = EVERY;
  await app.takeOff("plan.txt");
  await waitUntil(() => !app.has(plan!.id), "its copy to go");
  expect(named()).toHaveLength(2);
  await app.exit();
  working();
}
const MAYBE = "Wasn't kept. You may have removed it.";
const LOST = "Wasn't kept. Add it again.";

it("#8608: a removed file that is back without its copy isn't asked for again, and holds Enter and Send until it is answered", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await goneYetNamed(dir);

  const later = await start(dir);
  await waitUntil(() => later.chips().join().includes("Wasn't kept."), "that it is gone");
  expect(later.chips()[0]).toContain(MAYBE);
  expect(later.lost()).toEqual([CHECK]);
  expect(later.held()).toEqual({
    off: true,
    why: "plan.txt wasn't kept. Remove it to send without it.",
  });
  expect(later.words()).toContain(MAYBE);
  expect(later.words()).not.toMatch(/again/i);
  await later.press();
  expect(later.sent).toEqual([]);

  await later.takeOff("plan.txt");
  expect(later.held()).toEqual({ off: true, why: CHECK_ONE });
  await later.press();
  expect(later.sent).toEqual([]);
  await later.keepThese();
  expect(later.held().off).toBe(false);
  await later.press();
  expect(later.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
  await later.exit();
});

it("#8608: a removed file that is back as the only one left isn't asked for again either", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await goneYetNamed(dir);
  const later = await start(dir);
  await waitUntil(() => later.chips().join().includes("Wasn't kept."), "that it is gone");
  await later.takeOff("beds.txt");
  expect(later.chips()).toHaveLength(1);
  expect(later.chips()[0]).toContain(MAYBE);
  expect(later.words()).toContain(MAYBE);
  expect(later.words()).not.toMatch(/again/i);
  await later.press();
  expect(later.sent).toEqual([]);
  await later.exit();
});

it("#8608: a file that is gone is asked for again once the person keeps it", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await goneYetNamed(dir);
  const later = await start(dir);
  await waitUntil(() => later.chips().join().includes(MAYBE), "that it is gone");
  await later.keepThese();
  expect(later.chips()[0]).toContain(LOST);
  expect(later.held()).toEqual({
    off: true,
    why: "plan.txt wasn't kept. Add it again, or remove it to send without it.",
  });
  await later.press();
  expect(later.sent).toEqual([]);
  await later.exit();
});

it("#8608: a file that was lost, with none removed, is still asked for again", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => app.has(id)),
    "both saved",
  );
  await settled();
  app.loses(named()[0]!.id);
  await app.exit();

  const later = await start(dir);
  await waitUntil(() => later.chips().join().includes("Wasn't kept."), "that it is gone");
  expect(later.chips()[0]).toContain(LOST);
  expect(later.lost()).toEqual([]);
  await later.exit();
});

it("#8608: a file known by its name alone isn't asked for again while a removed one may be back", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  kept.set(NAMES, JSON.stringify([...(JSON.parse(kept.get(NAMES)!) as string[]), "shed.txt"]));
  const later = await start(dir);
  expect(later.lost()).toEqual(["shed.txt wasn't kept. You may have removed it.", CHECK]);
  await later.keepThese();
  expect(later.lost()).toEqual([lostNote("shed.txt")]);
  await later.exit();
});

it.each([
  [
    "sent before",
    { recalled: { message: "m1", index: 0 } },
    "Already sent. You may have removed it.",
    "plan.txt was already sent. Remove it to send without it.",
  ],
  ["never read", {}, "Couldn't be read.", "Remove plan.txt to send without it."],
])(
  "#8608: a removed place for a file that is back isn't asked for again (%s)",
  async (_, more, says, why) => {
    const info = { id: "p1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 13 };
    kept.set(LIST.replace("held", "unread"), JSON.stringify([{ ...info, ...more }]));
    kept.set(ORDER, "[]");
    const app = await start(join(tempDir("removed-file-"), "waiting-files"));
    await app.type("Water these");
    expect(app.chips()[0]).toContain(says);
    expect(app.lost()).toEqual([CHECK_ONE]);
    expect(app.held()).toEqual({ off: true, why });
    await app.press();
    expect(app.sent).toEqual([]);
    await app.exit();
  },
);

it("#8608: a removal that couldn't be saved is saved once the storage takes it, and then nothing is said or asked", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  refuses = () => disk.held;
  const app = await stuckOff(dir);
  refuses = () => false;
  await app.minute();
  expect(app.lost()).toEqual([]);
  expect(named().map(({ fileName }) => fileName)).toEqual(["pond.txt", "beds.txt"]);
  expect(JSON.parse(kept.get(NAMES)!)).toEqual(["beds.txt"]);
  await app.exit();
  working();

  const later = await start(dir);
  expect(later.lost()).toEqual([]);
  await later.send("Water these");
  expect(later.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The pond last."]);
  await later.exit();
});

it("#8608: of two files with one name, the one whose removal couldn't be saved is told apart and doesn't go", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  refuses = () => disk.held;
  const app = await stuckOff(dir, "plan.txt", "plan.txt, 1 of 2");
  expect(app.lost()).toEqual([stuckNote("plan.txt")]);
  await app.exit();
  working();

  const later = await start(dir);
  expect(later.lost()).toEqual([CHECK]);
  await later.takeOff("plan.txt, 1 of 2");
  await later.keepThese();
  await later.send("Water these");
  expect(later.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The pond last."]);
  await later.exit();
});

it("#8608: files the person keeps after such a start all go, a replacement too", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  refuses = () => disk.held;
  await (await stuckOff(dir)).exit();
  working();

  const later = await start(dir);
  await later.add("path.txt", "The new path.");
  await later.press();
  expect(later.sent).toEqual([]);
  await later.keepThese();
  await later.press();
  expect(later.sent[0]!.files.toSorted()).toEqual([
    "Beds first.",
    "The new path.",
    "The old plan.",
    "The pond last.",
  ]);
  await later.exit();
});

it.each(["before the app closed", "after it opened again"])(
  "#8608: a stand-in's draft goes on under its chat without the file taken off, or asks there too (%s)",
  async (when) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    refuses = () => disk.held;
    let app = await stuckOff(dir);
    // Now this box has the other window's file too.
    await app.reopenChat();
    if (when !== "before the app closed") {
      await app.exit();
      working();
      app = await start(dir);
    }
    working();
    await app.follow("t2");
    const [list, order] = ["held-files", "file-order"].map((part) =>
      kept.get(`clawtrate.draft-${part}.engine:garden|t2`),
    );
    const names = (JSON.parse(list!) as AttachmentInfo[]).map(({ fileName }) => fileName);
    const isBack = when !== "before the app closed";
    expect(names.includes("plan.txt")).toBe(isBack);
    expect(names).toEqual(expect.arrayContaining(["beds.txt", "pond.txt"]));
    // With an order that names none, the next start asks.
    expect(order === "[]").toBe(isBack);
    await app.exit();
  },
);

it("#8608: a file taken off as ever leaves nothing said, and nothing to ask at the next start", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.type("Water these");
  for (const name of ["plan.txt", "beds.txt", "pond.txt"]) await app.add(name, `In ${name}`);
  await waitUntil(
    () => named().length === 3 && named().every(({ id }) => app.has(id)),
    "all saved",
  );
  await settled();
  const [plan] = named();
  await app.takeOff("plan.txt");
  expect(app.has(plan!.id)).toBe(false);
  expect(app.lost()).toEqual([]);
  await app.exit();

  const later = await start(dir);
  expect(later.lost()).toEqual([]);
  await later.send("Water these");
  expect(later.sent).toEqual([{ text: "Water these", files: ["In beds.txt", "In pond.txt"] }]);
  await later.exit();
});

const REFUSED = "plan.txt couldn't be removed, so it's still attached.";
/** plan.txt is saved with the words, then `second`, and then nothing can be written down at all. */
async function nothingTaken(dir: string, second?: string) {
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  if (second !== undefined) await app.add(second, "Beds first.");
  const count = second === undefined ? 1 : 2;
  await waitUntil(
    () => named().length === count && named().every(({ id }) => app.has(id)),
    "all saved",
  );
  await settled();
  disk.held = true;
  refuses = locks = EVERY;
  return app;
}

it.each([
  ["one file", undefined, "plan.txt"],
  ["two files", "beds.txt", "plan.txt"],
  ["two files with one name", "plan.txt", "plan.txt, 1 of 2"],
])(
  "#8608: a file whose removal can't be written down at all stays on the message, says so and holds Send until it is off (%s)",
  async (_, second, off) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await nothingTaken(dir, second);
    const ids = named().map(({ id }) => id);
    const was = app.chips();
    await app.takeOff(off);
    expect(app.chips()).toEqual(was);
    expect(app.lost()).toContain(REFUSED);
    // Nothing of it went: it can still be sent, if the person keeps it.
    expect(ids.every((id) => app.has(id))).toBe(true);

    await app.press();
    await app.choose("Try again");
    await app.takeOff(off);
    await app.minute();
    await app.reopenChat();
    expect(app.chips()).toEqual(was);
    expect(app.lost()).toContain(REFUSED);
    await app.type("Water these today");
    await app.press();
    expect(app.sent).toEqual([]);

    working();
    // Only the person takes it off.
    await app.minute();
    expect(app.chips()).toEqual(was);
    await app.choose("Try again");
    expect(app.chips()).toHaveLength(was.length - 1);
    expect(app.lost()).not.toContain(REFUSED);
    expect(app.has(ids[0]!)).toBe(false);
    await app.type("Water these today");
    await app.exit();

    for (let starts = 0; starts < 2; starts += 1) {
      const later = await start(dir);
      expect(later.chips()).toHaveLength(was.length - 1);
      expect(later.lost()).toEqual([]);
      if (starts === 1) {
        await later.press();
        expect(later.sent).toEqual([
          { text: "Water these today", files: second === undefined ? [] : ["Beds first."] },
        ]);
      }
      await later.exit();
    }
  },
);

it("#8608: a file that couldn't be removed is there at the next start as it was said, and can be removed then", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await nothingTaken(dir, "beds.txt");
  await app.takeOff("plan.txt");
  const was = app.chips();
  await app.exit();

  // The storage takes nothing at this start either.
  const later = await start(dir);
  expect(later.chips()).toEqual(was);
  await later.takeOff("plan.txt");
  expect(later.lost()).toContain(REFUSED);
  await later.press();
  expect(later.sent).toEqual([]);
  await later.exit();
  working();

  const last = await start(dir);
  expect(last.chips()).toEqual(was);
  await last.takeOff("plan.txt");
  expect(last.lost()).toEqual([]);
  await last.press();
  expect(last.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
  await last.exit();
});

it("#8608: a file that couldn't be removed goes with the message once the person keeps it, beside one added since", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await nothingTaken(dir, "beds.txt");
  await app.takeOff("plan.txt");
  await app.takeOff("beds.txt");
  expect(app.lost()).toContain(
    "plan.txt and beds.txt couldn't be removed, so they're still attached.",
  );
  working();
  await app.add("plan.txt", "The new plan.");
  await app.takeOff("beds.txt");
  expect(app.lost()).toEqual([REFUSED]);
  await app.press();
  expect(app.sent).toEqual([]);
  await app.choose("Keep it");
  expect(app.lost()).toEqual([]);
  await app.press();
  expect(app.sent).toEqual([{ text: "Water these", files: ["The old plan.", "The new plan."] }]);
  await app.exit();
});

it("#8608: with only the list refused, the removal is marked, and where the mark is refused too the file stays", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await nothingTaken(dir, "beds.txt");
  refuses = locks = (name) => name === LIST || name === ORDER;
  await app.takeOff("plan.txt");
  expect(app.chips()).toHaveLength(2);
  expect(app.lost()).toEqual([REFUSED]);

  refuses = locks = (name) => name === LIST;
  await app.choose("Try again");
  expect(app.chips()).toHaveLength(1);
  expect(app.lost()).toEqual([stuckNote("plan.txt")]);
  expect(kept.get(ORDER)).toBe("[]");
  // Another window writes the order back: the next look takes it away again.
  kept.set(ORDER, JSON.stringify(named().map(({ id }) => id)));
  await app.minute();
  expect(kept.get(ORDER)).toBe("[]");
  await app.exit();
  working();

  const later = await start(dir);
  expect(later.lost()).toEqual([CHECK]);
  await later.press();
  expect(later.sent).toEqual([]);
  await later.exit();
});

/** Every write is refused as plan.txt is taken off, so the next start asks. Then all works again. */
async function asksNext(dir: string) {
  refuses = () => disk.held;
  await (await stuckOff(dir)).exit();
  working();
}

it.each([
  ["the person removes the others", "removed", () => {}],
  ["the others are gone from the disk", "gone", () => {}],
  [
    "the storage has no room for a longer value",
    "removed",
    () => {
      full = true;
    },
  ],
  [
    "the storage takes no value",
    "removed",
    () => {
      refuses = EVERY;
    },
  ],
])(
  "#8608: a removed file that is back is still asked of once it is the only one left (%s)",
  async (_, how, fault) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    await asksNext(dir);
    const others = named().filter(({ fileName }) => fileName !== "plan.txt");
    const plan = named().find(({ fileName }) => fileName === "plan.txt")!;

    const app = await start(dir);
    expect(app.lost()).toEqual([CHECK]);
    fault();
    if (how === "gone") {
      for (const { id } of others) app.loses(id);
      await app.exit();
    } else {
      for (const { fileName } of others) await app.takeOff(fileName);
      expect(app.chips()).toHaveLength(1);
      expect(app.lost()).toContain(CHECK_ONE);
      await app.exit();
    }
    working();
    full = false;

    for (let starts = 0; starts < 2; starts += 1) {
      const later = await start(dir);
      expect(later.lost()).toContain(later.chips().length === 1 ? CHECK_ONE : CHECK);
      expect(later.chips().join()).toContain("plan.txt");
      for (const { fileName } of others)
        if (later.chips().join().includes(fileName)) await later.takeOff(fileName);
      expect(later.chips()).toHaveLength(1);
      await later.press();
      expect(later.sent).toEqual([]);
      await later.exit();
      // The one the question is about is all that is left, and it is still asked of.
      expect(named().map(({ id }) => id)).toEqual([plan.id]);
    }

    const last = await start(dir);
    expect(last.lost()).toContain(CHECK_ONE);
    await last.keepThese();
    await last.exit();
    expect(kept.has(ORDER)).toBe(false);
    const after = await start(dir);
    expect(after.lost().join()).not.toContain("you removed");
    await after.press();
    expect(after.sent).toEqual([{ text: "Water these", files: ["The old plan."] }]);
    await after.exit();
  },
);

it("#8608: the one file asked of can be removed then, and nothing is asked any more", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  const app = await start(dir);
  for (const name of ["pond.txt", "beds.txt"]) await app.takeOff(name);
  await app.exit();
  const later = await start(dir);
  await later.takeOff("plan.txt");
  expect(later.lost()).toEqual([]);
  expect([kept.has(LIST), kept.has(ORDER)]).toEqual([false, false]);
  await later.add("path.txt", "The new path.");
  await waitUntil(() => named().length === 1 && later.has(named()[0]!.id), "that it is saved");
  await settled();
  await later.exit();
  const last = await start(dir);
  expect(last.lost()).toEqual([]);
  await last.press();
  expect(last.sent).toEqual([{ text: "Water these", files: ["The new path."] }]);
  await last.exit();
});

it.each([
  ["it gives way", false],
  ["it can't be changed", true],
])(
  "#8608: a stand-in's draft that waits for an answer still does in a chat that has files in an order (%s)",
  async (_, isLocked) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const there = await start(dir, "t2");
    await there.type("And the hedge");
    await there.add("hedge.txt", "The hedge.");
    await there.add("fence.txt", "The fence.");
    const saved = () => JSON.parse(kept.get(LIST.replace("|t1", "|t2"))!) as AttachmentInfo[];
    await waitUntil(
      () => saved().length === 2 && saved().every(({ id }) => there.has(id)),
      "both saved there",
    );
    await settled();
    await there.exit();
    const order = ORDER.replace("|t1", "|t2");
    const was = kept.get(order)!;
    expect(JSON.parse(was)).toHaveLength(2);

    await asksNext(dir);
    const app = await start(dir);
    if (isLocked) refuses = locks = (name) => name === order;
    await app.follow("t2");
    await app.exit();
    working();
    expect(kept.get(order)).toBe(isLocked ? was : "[]");

    const later = await start(dir, "t2");
    expect(later.chips()).toHaveLength(5);
    expect(later.lost()).toEqual([CHECK]);
    await later.press();
    expect(later.sent).toEqual([]);
    await later.takeOff("plan.txt");
    await later.keepThese();
    await later.press();
    expect(later.sent[0]!.files.toSorted()).toEqual([
      "Beds first.",
      "The fence.",
      "The hedge.",
      "The pond last.",
    ]);
    await later.exit();
  },
);

it("#8608: files in an order, another window's too, are back with nothing to answer", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The plan.");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(() => named().length === 2 && named().every(({ id }) => app.has(id)), "saved");
  await settled();
  await app.addElsewhere("pond.txt", "The pond last.");
  await app.add("path.txt", "The path.");
  await waitUntil(() => named().length === 4 && named().every(({ id }) => app.has(id)), "saved");
  await settled();
  expect(app.lost()).toEqual([]);
  await app.exit();

  const later = await start(dir);
  expect(later.lost()).toEqual([]);
  expect(later.chips()).toHaveLength(4);
  await later.press();
  expect(later.sent[0]!.files).toHaveLength(4);
  await later.exit();
});

it("#8608: another window's files that are to be asked of are asked of once they show, not before", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.addElsewhere("plan.txt", "The old plan.");
  await app.addElsewhere("beds.txt", "Beds first.");
  // There plan.txt was taken off, and only that much could be written.
  kept.set(ORDER, "[]");
  await app.type("Water these");
  await app.add("pond.txt", "The pond last.");
  await waitUntil(() => named().length === 3 && named().every(({ id }) => app.has(id)), "saved");
  await settled();
  expect.soft(app.lost()).toEqual([]);
  expect(app.chips()).toHaveLength(1);
  expect(kept.get(ORDER)).toBe("[]");
  await app.press();
  expect(app.sent).toEqual([{ text: "Water these", files: ["The pond last."] }]);
  // That read what the draft has: the box shows it now.
  await app.type("And these");
  expect(app.chips()).toHaveLength(2);
  expect(app.lost()).toEqual([CHECK]);
  await app.press();
  expect(app.sent).toHaveLength(1);
  await app.exit();

  const later = await start(dir);
  expect(later.lost()).toEqual([CHECK]);
  await later.press();
  expect(later.sent).toEqual([]);
  await later.takeOff("plan.txt");
  await later.keepThese();
  await later.press();
  expect(later.sent).toEqual([{ text: "And these", files: ["Beds first."] }]);
  await later.exit();
});

it("#8608: Keep these files is for the files in the box, and another window's is asked of at the next start", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  const app = await start(dir);
  const shown = app.chips().length;
  await app.addElsewhere("moss.txt", "The moss.");
  await app.keepThese();
  // Said once: more words, another file and the minute's look bring nothing back.
  await app.type("Water all these");
  await app.add("path.txt", "The path.");
  await waitUntil(
    () => named().length === shown + 2 && named().every(({ id }) => app.has(id)),
    "all saved",
  );
  await app.minute();
  expect(app.lost()).toEqual([]);
  expect(app.chips()).toHaveLength(shown + 1);
  await app.exit();

  const later = await start(dir);
  expect(later.chips()).toHaveLength(shown + 2);
  expect(later.lost()).toEqual([CHECK]);
  await later.press();
  expect(later.sent).toEqual([]);
  await later.keepThese();
  await later.press();
  expect(later.sent[0]!.files).toHaveLength(shown + 2);
  await later.exit();
});

it("#8608: a message goes after Keep these files, without another window's file it never showed", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  const app = await start(dir);
  const shown = app.chips().length;
  await app.addElsewhere("moss.txt", "The moss.");
  await app.keepThese();
  await app.press();
  expect(app.sent[0]!.files).toHaveLength(shown);
  expect(app.sent[0]!.files).not.toContain("The moss.");
  await app.type("And this");
  expect(app.chips()).toEqual(["moss.txt9 B"]);
  expect(app.lost()).toEqual([CHECK_ONE]);
  await app.press();
  expect(app.sent).toHaveLength(1);
  await app.exit();
  const later = await start(dir);
  expect(later.chips()).toEqual(["moss.txt9 B"]);
  expect(later.lost()).toEqual([CHECK_ONE]);
  await later.keepThese();
  await later.press();
  expect(later.sent).toEqual([{ text: "And this", files: ["The moss."] }]);
  await later.exit();
});

const LEFT_OUT = "plan.txt couldn't be removed. Your message goes without it.";
it("#8608: a message whose question's file can't go and can't be removed goes without its page too", async () => {
  const info = { id: "p1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 13 };
  const reading = { key: "plan", page: 3 };
  kept.set(LIST.replace("held", "unread"), JSON.stringify([{ ...info, reading, missing: "gone" }]));
  const app = await start(join(tempDir("removed-file-"), "waiting-files"));
  await app.type("Water these");
  expect(app.words()).toContain("Page 3");
  refuses = locks = EVERY;
  await app.takeOff("plan.txt");
  expect(app.lost()).toContain(LEFT_OUT);
  expect(app.words()).not.toContain("Page 3");
  await app.press();
  expect(app.sent).toEqual([{ text: "Water these", files: [] }]);
  await app.exit();
});
it.each([["gone from the disk"], ["never read"]])(
  "#8608: a file that can't go and can't be removed doesn't hold back the words and the other files (%s)",
  async (why) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await nothingTaken(dir, "beds.txt");
    const [plan, beds] = named();
    await app.exit();
    if (why === "never read") {
      kept.set(LIST, JSON.stringify([beds]));
      kept.set(LIST.replace("held", "unread"), JSON.stringify([plan]));
    } else app.loses(plan!.id);

    const later = await start(dir);
    await later.press();
    expect(later.sent).toEqual([]);
    await later.takeOff("plan.txt");
    // It is there still, and the box says so and offers no more than another try.
    expect(later.chips()).toHaveLength(2);
    expect(later.lost()).toContain(LEFT_OUT);
    expect(later.offers()).toEqual(["Try again"]);
    await later.choose("Try again");
    expect(later.chips()).toHaveLength(2);
    await later.press();
    expect(later.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
    expect(later.chips().join()).toContain("plan.txt");
    expect(later.chips()).toHaveLength(1);

    // Once the storage works, the next start has no name of one that is gone, and asks of the other.
    working();
    await later.minute();
    expect(kept.get(ORDER)).toBe(why === "never read" ? "[]" : undefined);
    expect(kept.has(LIST)).toBe(false);
    await later.choose("Try again");
    expect(later.chips()).toEqual([]);
    expect(kept.has(ORDER)).toBe(false);
    await later.exit();
  },
);

it.each([
  ["each file", { fileBytes: 12 }],
  ["the count of files", { files: 1 }],
])(
  "#8608: a file over a limit that can't be removed is left out, and holds Send again once it could go (%s)",
  async (_, changed) => {
    const { DEFAULT_LIMITS } = await import("../src/file-limits.ts");
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await nothingTaken(dir, "beds.txt");
    await app.limit({ ...DEFAULT_LIMITS, ...changed });
    await app.press();
    expect(app.sent).toEqual([]);
    await app.takeOff("plan.txt");
    expect(app.lost()).toContain(LEFT_OUT);

    await app.limit(null);
    expect(app.lost()).toContain(REFUSED);
    expect(app.offers()).toEqual(["Try again", "Keep it"]);
    await app.press();
    expect(app.sent).toEqual([]);

    await app.limit({ ...DEFAULT_LIMITS, ...changed });
    await app.press();
    expect(app.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
    expect(app.chips()).toHaveLength(1);

    // The limit is as before, and the storage works again before the app ends: the next start asks.
    await app.limit(null);
    await app.type("And the hedge");
    await app.press();
    expect(app.sent).toHaveLength(1);
    working();
    await app.minute();
    await app.type("And the hedge");
    await app.exit();
    const later = await start(dir);
    expect(later.chips()).toEqual(["plan.txt13 B"]);
    expect(later.lost()).toEqual([CHECK_ONE]);
    await later.press();
    expect(later.sent).toEqual([]);
    await later.exit();
  },
);

/**
 * plan.txt and beds.txt are saved with the words, and a second window has the same draft open. What
 * `which` picks couldn't be read as it opened.
 */
async function twoWindows(dir: string, which: (name: string) => boolean = () => false) {
  const first = await start(dir);
  await first.type("Water these");
  await first.add("plan.txt", "The old plan.");
  await first.add("beds.txt", "Beds first.");
  await waitUntil(
    () => named().length === 2 && named().every(({ id }) => first.has(id)),
    "both saved",
  );
  await settled();
  const readable = unreadable(which);
  const second = await start(dir);
  readable();
  expect(second.chips()).toHaveLength(2);
  return { first, second };
}

it("#8608: a file taken off in one window isn't written back by another that still shows it, nor is a third one's lost", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { first, second } = await twoWindows(dir);
  await first.addElsewhere("moss.txt", "The moss.");
  // Only the disk refuses, and only for a moment.
  disk.held = true;
  await first.takeOff("plan.txt");
  expect(named().map(({ fileName }) => fileName)).toEqual(["moss.txt", "beds.txt"]);
  await first.exit();
  disk.held = false;

  await second.takeOff("beds.txt");
  expect(named().map(({ fileName }) => fileName)).toEqual(["moss.txt"]);
  // It shows plan.txt still, and asks of it before it can go.
  expect(second.chips()).toEqual([expect.stringContaining("plan.txt")]);
  expect(second.lost()).toEqual([CHECK_ONE]);
  await second.press();
  expect(second.sent).toEqual([]);
  await second.exit();

  const later = await start(dir);
  expect(later.lost()).toEqual([]);
  await later.press();
  expect(later.sent).toEqual([{ text: "Water these", files: ["The moss."] }]);
  await later.exit();
});

it("#8608: a file taken off in one window doesn't go with another's message until the person keeps it there", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { first, second } = await twoWindows(dir);
  disk.held = true;
  await first.takeOff("plan.txt");
  await first.exit();
  disk.held = false;

  await second.press();
  expect(second.sent).toEqual([]);
  expect(second.lost()).toEqual([CHECK]);
  expect(second.held()).toEqual({ off: true, why: CHECK });
  await second.keepThese();
  expect(named().map(({ fileName }) => fileName)).toEqual(["plan.txt", "beds.txt"]);
  await second.press();
  expect(second.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The old plan."]);
  await second.exit();
});

it.each([
  ["it writes the list", "beds.txt"],
  ["it sends", null],
])(
  "#8608: a question one window saved is asked in another that has the same files open, and stays saved (%s)",
  async (_, off) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const { first, second } = await twoWindows(dir);
    disk.held = true;
    // The list isn't taken, and the question is.
    refuses = (name) => name === LIST;
    await first.takeOff("plan.txt");
    expect([named().length, kept.get(ORDER)]).toEqual([2, "[]"]);
    await first.exit();
    working();

    if (off !== null) await second.takeOff(off);
    await second.press();
    expect(second.sent).toEqual([]);
    expect(second.lost()).toEqual([off === null ? CHECK : CHECK_ONE]);
    expect(kept.get(ORDER)).toBe("[]");
    await second.exit();

    const later = await start(dir);
    expect(later.lost()).toEqual([off === null ? CHECK : CHECK_ONE]);
    await later.press();
    expect(later.sent).toEqual([]);
    await later.exit();
  },
);

it.each([
  ["nothing can be read", EVERY],
  ["only the list of files can't", (name: string) => name === LIST],
])(
  "#8608: a storage that can't be read for a while answers no question, and nothing is written over it (%s)",
  async (_, unreadable) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    await asksNext(dir);
    const app = await start(dir);
    for (const name of ["pond.txt", "beds.txt"]) await app.takeOff(name);
    expect(app.lost()).toEqual([CHECK_ONE]);
    const { getItem } = localStorage;
    localStorage.getItem = (name) => {
      if (unreadable(name)) throw new Error("SecurityError");
      return getItem(name);
    };
    await app.minute();
    localStorage.getItem = getItem;
    expect([named().length, kept.get(ORDER)]).toEqual([1, "[]"]);
    await app.minute();
    expect(app.lost()).toEqual([CHECK_ONE]);
    await app.press();
    expect(app.sent).toEqual([]);
    await app.exit();

    const later = await start(dir);
    expect(later.lost()).toEqual([CHECK_ONE]);
    await later.press();
    expect(later.sent).toEqual([]);
    await later.exit();
  },
);

it("#8608: the question names one file as one, and ends once only files added since are left", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  const app = await start(dir);
  expect([app.lost(), app.offers()]).toEqual([[CHECK], ["Keep these files"]]);
  for (const name of ["pond.txt", "beds.txt"]) await app.takeOff(name);
  expect([app.lost(), app.offers()]).toEqual([[CHECK_ONE], ["Keep this file"]]);
  expect(app.held()).toEqual({ off: true, why: CHECK_ONE });
  await app.add("path.txt", "The new path.");
  expect(app.lost()).toEqual([CHECK]);
  await app.takeOff("plan.txt");
  expect([app.lost(), app.held().off]).toEqual([[], false]);
  await app.press();
  expect(app.sent).toEqual([{ text: "Water these", files: ["The new path."] }]);
  await app.exit();
});

type App = Awaited<ReturnType<typeof start>>;
/** The view of plan.txt over the chat, as the reader sets it, at page 3. */
async function openPlan(app: App, open = true) {
  const { setReadingAsk } = await import("../src/work/reading-ask.ts");
  const file = { key: "plan", name: "plan.txt", type: "text/plain", bytes: 13 };
  const at = { gatewayId: "garden", taskKey: "t1", page: 3, chip: true, slot: null };
  const attach = async () => app.hold("plan.txt", "The old plan.");
  await act(() => setReadingAsk(open ? { ...at, file, attach, onSent: none } : null));
  await settled();
}
/** A question about plan.txt that came back without it, and beds.txt saved beside it. */
async function questionBack(dir: string) {
  const app = await start(dir);
  await app.type("Water these");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(() => named().length === 1 && app.has(named()[0]!.id), "beds.txt saved");
  await settled();
  await app.exit();
  const info = { id: "p1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 13 };
  const reading = { key: "plan", page: 3 };
  kept.set(LIST.replace("held", "unread"), JSON.stringify([{ ...info, reading, missing: "gone" }]));
  kept.set(ORDER, JSON.stringify([info.id, named()[0]!.id]));
  const later = await start(dir);
  expect(later.chips()).toHaveLength(2);
  expect(later.lost()).toEqual([]);
  await openPlan(later);
  expect(later.words()).toContain("Page 3");
  return later;
}

it.each([
  ["the removal is saved", "saved"],
  ["it can't be saved", "refused"],
  ["it is saved only by Try again", "again"],
])(
  "#8608: a question's file the person removes isn't taken from the view that still has it open (%s)",
  async (_, how) => {
    const app = await questionBack(join(tempDir("removed-file-"), "waiting-files"));
    if (how !== "saved") refuses = locks = EVERY;
    await app.takeOff("plan.txt");
    expect(app.lost()).toEqual(how === "saved" ? [] : [LEFT_OUT]);
    if (how === "again") {
      working();
      await app.choose("Try again");
      expect(app.lost()).toEqual([]);
    }
    expect(app.words()).not.toContain("Page 3");
    await app.press();
    expect(app.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);

    // Opened again, it is chosen again.
    working();
    await openPlan(app, false);
    await openPlan(app);
    expect(app.words()).toContain("Page 3");
    await app.type("And the hedge");
    await app.press();
    expect(app.sent[1]).toEqual({ text: "Page 3\n\nAnd the hedge", files: ["The old plan."] });
    await app.exit();
  },
);

it("#8608: keeping another file doesn't take the removed one from the view that still has it open", async () => {
  const app = await questionBack(join(tempDir("removed-file-"), "waiting-files"));
  refuses = locks = EVERY;
  await app.takeOff("plan.txt");
  await app.takeOff("beds.txt");
  await app.choose("Keep it");
  expect(app.lost()).toEqual([LEFT_OUT]);
  expect(app.words()).not.toContain("Page 3");
  await app.press();
  expect(app.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
  await app.exit();
});

/** Reads under the names `which` picks fail, `times` of them, or until the call this gives. */
function unreadable(which: (name: string) => boolean, times = Infinity) {
  const { getItem } = localStorage;
  let left = times;
  localStorage.getItem = (name) => {
    if (left > 0 && which(name)) {
      left -= 1;
      throw new Error("SecurityError");
    }
    return getItem(name);
  };
  return () => void (localStorage.getItem = getItem);
}

it("#8608: a saved question that can't be read as the app opens is asked before the file goes", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  await asksNext(dir);
  const app = await start(dir);
  for (const name of ["pond.txt", "beds.txt"]) await app.takeOff(name);
  await app.exit();
  expect([named().length, kept.get(ORDER)]).toEqual([1, "[]"]);

  const readable = unreadable((name) => name === ORDER);
  const later = await start(dir);
  expect(later.chips()).toHaveLength(1);
  readable();
  await later.press();
  expect(later.sent).toEqual([]);
  expect(later.lost()).toEqual([CHECK_ONE]);
  await later.keepThese();
  await later.press();
  expect(later.sent).toEqual([{ text: "Water these", files: ["The old plan."] }]);
  await later.exit();
});

it("#8608: a file another window took off doesn't go where the storage can't be read just as it is sent", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { first, second } = await twoWindows(dir);
  await second.takeOff("plan.txt");
  await second.exit();
  expect(named()).toHaveLength(1);

  const readable = unreadable((name) => name === LIST, 1);
  await first.press();
  readable();
  await first.press();
  expect(first.sent).toEqual([]);
  expect(first.lost()).toEqual([CHECK]);
  await first.takeOff("plan.txt");
  await first.keepThese();
  await first.press();
  expect(first.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
  await first.exit();
});

it("#8608: a file another window took off doesn't go from one that couldn't read the order as it opened", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { first, second } = await twoWindows(dir, (name) => name === ORDER);
  disk.held = true;
  await first.takeOff("plan.txt");
  await first.exit();
  disk.held = false;

  await second.press();
  expect(second.sent).toEqual([]);
  expect(second.lost()).toEqual([CHECK]);
  await second.takeOff("plan.txt");
  await second.press();
  expect(second.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
  await second.exit();
});

it("#8608: a question this window has seen is asked of files that show later, while the order can't be read", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await start(dir);
  await app.addElsewhere("plan.txt", "The old plan.");
  await app.addElsewhere("beds.txt", "Beds first.");
  kept.set(ORDER, "[]");
  await app.type("Water these");
  await app.add("pond.txt", "The pond last.");
  await waitUntil(() => named().length === 3 && named().every(({ id }) => app.has(id)), "saved");
  await settled();
  expect(app.chips()).toHaveLength(1);

  const readable = unreadable((name) => name === ORDER);
  await app.reopenChat();
  readable();
  expect(app.chips()).toHaveLength(3);
  await app.press();
  expect(app.sent).toEqual([]);
  expect(app.lost()).toEqual([CHECK]);
  await app.takeOff("plan.txt");
  await app.keepThese();
  await app.press();
  expect(app.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The pond last."]);
  await app.exit();
});

it("#8608: files the person keeps go also while the storage can't be read", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const { first, second } = await twoWindows(dir);
  await second.exit();
  const readable = unreadable(EVERY);
  await first.press();
  expect(first.sent).toEqual([]);
  expect(first.lost()).toEqual([CHECK]);
  await first.keepThese();
  await first.press();
  expect(first.sent[0]!.files.toSorted()).toEqual(["Beds first.", "The old plan."]);
  readable();
  await first.exit();
});

it.each([
  ["with nothing to ask, in the same window", false, false],
  ["with nothing to ask, after a restart", false, true],
  ["with a question saved, in the same window", true, false],
  ["with a question saved, after a restart", true, true],
])(
  "#8608: a file another window added stays for the next message as this one sends without it (%s)",
  async (_, asks, restarts) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const { first, second } = await twoWindows(dir);
    await second.exit();
    let app = first;
    await app.addElsewhere("moss.txt", "The moss.");
    if (asks) {
      kept.set(ORDER, "[]");
      await app.press();
      expect(app.sent).toEqual([]);
      await app.keepThese();
    }
    await app.press();
    expect(app.sent).toEqual([
      { text: "Water these", files: expect.arrayContaining(["The old plan.", "Beds first."]) },
    ]);
    expect(app.sent[0]!.files).toHaveLength(2);
    expect(named().map(({ fileName }) => fileName)).toEqual(["moss.txt"]);
    expect(app.chips()).toEqual(["moss.txt9 B"]);
    await app.type("And this");
    if (restarts) {
      await app.exit();
      app = await start(dir);
      expect(app.chips()).toEqual(["moss.txt9 B"]);
    }
    expect(app.lost()).toEqual(asks ? [CHECK_ONE] : []);
    if (asks) await app.keepThese();
    await app.press();
    expect(app.sent.at(-1)).toEqual({ text: "And this", files: ["The moss."] });
    await app.exit();
  },
);

/** Sends what is in the box, and gives what went. */
async function goes(app: App) {
  const went: [text: string, files: number][] = [];
  engine = (command) => {
    if (command.type !== "sendMessage") return undefined;
    went.push([command.text, command.attachmentIds?.length ?? 0]);
    return { messageId: "m3" };
  };
  await app.press();
  return went;
}

/** plan.txt and beds.txt are in the box with the words, plan.txt or the other one on the engine. */
async function onePerList(dir: string, onEngine: string) {
  const before = await start(dir);
  await before.type("Water these");
  const other = onEngine === "plan.txt" ? "beds.txt" : "plan.txt";
  await before.add(other, `In ${other}`);
  await waitUntil(() => named().length === 1 && before.has(named()[0]!.id), "one saved");
  await settled();
  await before.exit();
  const info = { id: "e1", fileName: onEngine, mimeType: "text/plain", sizeBytes: 13 };
  kept.set(LIST.replace("held", "engine"), JSON.stringify([info]));
  kept.set(ORDER, JSON.stringify(["e1", named()[0]!.id]));
  const app = await start(dir);
  expect([app.chips().length, app.lost()]).toEqual([2, []]);
  return app;
}

it.each(["beds.txt", "plan.txt"])(
  "#8642: a file taken off never goes unasked at the next start once the other one is sent, where its list can't be changed (on the engine: %s)",
  async (onEngine) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await onePerList(dir, onEngine);
    const list = onEngine === "plan.txt" ? LIST.replace("held", "engine") : LIST;
    disk.held = true;
    refuses = EVERY;
    locks = (name) => name === list;
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(1);
    expect(app.lost()).toEqual([stuckNote("plan.txt")]);
    expect(await goes(app)).toEqual([["Water these", 1]]);
    // Nor in this window, by the minute's look or in the box drawn again.
    await app.minute();
    await app.reopenChat();
    expect(app.chips()).toEqual([]);
    await app.exit();
    working();

    for (let starts = 0; starts < 2; starts += 1) {
      const later = await start(dir);
      expect(later.chips().join()).toContain("plan.txt");
      expect(later.lost()).toEqual([CHECK]);
      await later.type("And the hedge");
      expect(await goes(later)).toEqual([]);
      await later.exit();
    }
    const last = await start(dir);
    for (const name of ["plan.txt", "beds.txt"]) await last.takeOff(name);
    expect(await goes(last)).toEqual([["And the hedge", 0]]);
    await last.exit();
  },
);

it("#8642: once the storage works again in the same window, a file taken off is gone from it, and so is the one that was sent", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await onePerList(dir, "beds.txt");
  disk.held = true;
  refuses = EVERY;
  locks = (name) => name === LIST;
  await app.takeOff("plan.txt");
  expect(await goes(app)).toEqual([["Water these", 1]]);
  working();
  await app.minute();
  expect([kept.has(LIST), kept.has(LIST.replace("held", "engine"))]).toEqual([false, false]);
  await app.type("And the hedge");
  expect(await goes(app)).toEqual([["And the hedge", 0]]);
  await app.exit();
});

const SENDING = "clawtrate.draft-sending.";
const isCopy = (name: string) => name.startsWith(SENDING);
/** The copies the storage has of messages on their way. */
const copies = () => [...kept].filter(([name]) => isCopy(name)).map(([, value]) => value);
const BACK = [
  { id: "f1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 13 },
  { id: "f2", fileName: "beds.txt", mimeType: "text/plain", sizeBytes: 11 },
];
/** From now on the storage has no more room than what it holds takes. */
function fillUp() {
  const size = () => [...kept].reduce((sum, [name, value]) => sum + name.length + value.length, 0);
  const { setItem } = localStorage;
  const most = size();
  localStorage.setItem = (name, value) => {
    const was = kept.has(name) ? name.length + kept.get(name)!.length : 0;
    if (size() - was + name.length + value.length > most) throw new Error("QuotaExceededError");
    setItem(name, value);
  };
}
/**
 * The message is in the box again with both files, after `how`. `fault` came once its copy was kept
 * and before the engine answered.
 */
async function backInBox(dir: string, how: string, fault: () => void) {
  if (how === "Edit") {
    outbox = [
      {
        ...{ id: "m2", text: "Water these", mode: "queue", status: "queued", runId: "r2" },
        ...{ messageSeq: null, leftAt: 1, createdAt: 1, error: null, quotes: [] },
        attachments: BACK.map(({ id: _, ...file }) => file),
      },
    ];
    engine = (command) => {
      if (command.type === "findSent") return { found: "taken-back", reason: "" };
      if (command.type !== "takeBackMessage") return undefined;
      if (!command.look) fault();
      return { text: "Water these", links: [], attachments: BACK };
    };
    const app = await start(dir);
    await app.choose("Edit");
    outbox = [];
    await app.limit(null);
    expect([app.typed(), app.chips().length]).toEqual(["Water these", 2]);
    return app;
  }
  const app = await start(dir);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add("beds.txt", "Beds first.");
  await waitUntil(() => named().length === 2 && named().every(({ id }) => app.has(id)), "saved");
  await settled();
  engine = ({ type }) => {
    if (type !== "sendMessage") return type === "findSent" ? { found: "not-sent" } : undefined;
    fault();
    throw new Error("Your bot has no room for this.");
  };
  await app.press();
  expect([app.typed(), app.chips().length]).toEqual(["Water these", 2]);
  return app;
}

it.each([
  ["a send that failed", "full"],
  ["a send that failed", "locked"],
  ["Edit", "full"],
  ["Edit", "locked"],
])(
  "#8642: after %s, a file taken off stays off at the next start and no words are repeated, where the copy can't be deleted (storage: %s)",
  async (how, state) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await backInBox(dir, how, () => {
      locks = isCopy;
      if (state === "full") fillUp();
    });
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(1);
    // Other words than those of the copy: with the same ones a start can tell that they are back.
    await app.type("Water these today");
    await app.exit();
    working();

    const later = await start(dir);
    expect(later.typed()).toBe("Water these today");
    expect(later.chips()).toEqual([expect.stringContaining("beds.txt")]);
    expect(later.lost()).toEqual([]);
    expect(await goes(later)).toEqual([["Water these today", 1]]);
    await later.exit();
  },
);

it.each(["a send that failed", "Edit"])(
  "#8642: after %s, a file its undeletable copy would bring back stays on the message until it can be taken off",
  async (how) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await backInBox(dir, how, () => {
      locks = isCopy;
      refuses = isCopy;
    });
    expect(copies()).toHaveLength(1);
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(2);
    expect(app.lost()).toEqual([REFUSED]);
    await app.press();
    // The box drawn again has it as it was: once.
    await app.reopenChat();
    expect([app.typed(), app.chips().length]).toEqual(["Water these", 2]);
    expect(app.lost()).toEqual([REFUSED]);

    working();
    await app.choose("Try again");
    expect(app.chips()).toEqual([expect.stringContaining("beds.txt")]);
    expect([app.lost(), copies()]).toEqual([[], []]);
    await app.type("Water these today");
    await app.exit();

    const later = await start(dir);
    expect(later.typed()).toBe("Water these today");
    expect(later.chips()).toEqual([expect.stringContaining("beds.txt")]);
    expect(await goes(later)).toEqual([["Water these today", 1]]);
    await later.exit();
  },
);

it("#8642: a copy that couldn't be deleted goes once the storage lets it, with nothing taken off", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  const app = await backInBox(dir, "a send that failed", () => {
    locks = isCopy;
    refuses = isCopy;
  });
  await app.type("Water these today");
  expect(copies()).toHaveLength(1);
  working();
  await app.minute();
  expect(copies()).toEqual([]);
  await app.exit();
  const later = await start(dir);
  expect(later.typed()).toBe("Water these today");
  expect(later.chips()).toHaveLength(2);
  await later.exit();
});

it.each([
  ["the copy can be changed", false],
  ["it can't be", true],
])(
  "#8642: a file taken off while the engine is asked about its message stays off once that says it didn't go (%s)",
  async (_, isFixed) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const before = await backInBox(dir, "a send that failed", () => {
      locks = isCopy;
      // It takes that the words are back, not why, and then nothing more.
      refuses = (name, value) =>
        isCopy(name) && (value.includes('"said"') || copies().join().includes('"back"'));
    });
    await before.exit();
    working();
    expect(copies()).toHaveLength(1);

    const answer = Promise.withResolvers<unknown>();
    engine = ({ type }) => (type === "findSent" ? answer.promise : undefined);
    const app = await start(dir);
    expect(app.chips()).toHaveLength(2);
    if (isFixed) refuses = isCopy;
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(isFixed ? 2 : 1);
    expect(app.lost()).toEqual(isFixed ? [REFUSED] : []);
    working();
    await act(async () => answer.resolve({ found: "not-sent" }));
    await settled();
    expect(app.typed()).toBe("Water these");
    expect(app.chips()).toHaveLength(isFixed ? 2 : 1);
    expect(app.chips().join()).toContain("beds.txt");
    expect(copies()).toEqual([]);
    await app.exit();

    const later = await start(dir);
    expect(later.typed()).toBe("Water these");
    expect(later.chips()).toHaveLength(isFixed ? 2 : 1);
    await later.exit();
  },
);

/** Where a new bot's chat stands until the engine lists its main conversation. */
const STAND_IN = "agent:ada:main";
/**
 * A message pressed in the stand-in of a new bot's chat, whose draft moves to that chat before the
 * engine refuses it. `fault` comes in between. `renames`: the engine has the files by then, and gives
 * them back by ids of its own.
 */
async function backAfterMove(dir: string, fault: () => void, renames = false) {
  const app = await start(dir, STAND_IN);
  await app.type("Water these");
  await app.add("plan.txt", "The old plan.");
  await app.add("beds.txt", "Beds first.");
  const list = LIST.replace("|t1", `|${STAND_IN}`);
  const saved = () => JSON.parse(kept.get(list) ?? "[]") as AttachmentInfo[];
  await waitUntil(() => saved().length === 2 && saved().every(({ id }) => app.has(id)), "saved");
  await settled();
  const were = kept.get(list)!;
  const answer = Promise.withResolvers<unknown>();
  engine = ({ type }) =>
    type === "sendMessage"
      ? answer.promise
      : type === "findSent"
        ? { found: "not-sent" }
        : undefined;
  await app.press();
  await app.follow("t1");
  fault();
  const [error, held] = [new Error("Your bot has no room for this."), JSON.parse(were)];
  if (renames) app.release((held as AttachmentInfo[]).map(({ id }) => id));
  const files = {
    kept: (held as AttachmentInfo[]).map((file) => ({
      id: file.id,
      file: { ...file, id: `engine-${file.id}` },
    })),
    missing: [],
  };
  await act(async () => answer.reject(renames ? Object.assign(error, { files }) : error));
  await settled();
  expect([app.typed(), app.chips().length]).toEqual(["Water these", 2]);
  expect([...kept.keys()].filter(isCopy)).toEqual([expect.stringContaining(`|${STAND_IN}|`)]);
  return app;
}

it.each([
  ["can be deleted", false],
  ["is held by another program", true],
])(
  "#8642: after a new bot's draft moved to its chat, a file the copy from before would bring back stays on the message until it can be taken off, and its contents never go (the file on the disk %s)",
  async (_, isHeld) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const app = await backAfterMove(dir, () => {
      locks = refuses = isCopy;
    });
    disk.held = isHeld;
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(2);
    expect(app.lost()).toEqual([REFUSED]);
    await app.press();
    working();
    disk.held = isHeld;
    await app.choose("Try again");
    expect([app.chips().length, app.lost(), copies()]).toEqual([1, [], []]);
    await app.type("Water these today");
    await app.exit();
    working();

    engine = () => undefined;
    const later = await start(dir);
    expect(later.typed()).toBe("Water these today");
    expect(later.chips()).toEqual([expect.stringContaining("beds.txt")]);
    await later.press();
    expect(later.sent).toEqual([{ text: "Water these today", files: ["Beds first."] }]);
    await later.exit();
  },
);

it.each([
  ["can be deleted", false],
  ["is held by another program", true],
])(
  "#8642: after a new bot's draft moved to its chat, a file taken off while the engine is asked about the message from before stays off, and its contents never go (the file on the disk %s)",
  async (_, isHeld) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const before = await backAfterMove(dir, () => {
      locks = isCopy;
      refuses = (name, value) =>
        isCopy(name) && (value.includes('"said"') || copies().join().includes('"back"'));
    });
    await before.exit();
    working();

    const answer = Promise.withResolvers<unknown>();
    engine = ({ type }) => (type === "findSent" ? answer.promise : undefined);
    const app = await start(dir);
    expect(app.chips()).toHaveLength(2);
    disk.held = isHeld;
    await app.takeOff("plan.txt");
    expect([app.chips().length, app.lost()]).toEqual([1, []]);
    await act(async () => answer.resolve({ found: "not-sent" }));
    await settled();
    expect([app.typed(), app.lost()]).toEqual(["Water these", []]);
    expect(app.chips()).toEqual([expect.stringContaining("beds.txt")]);
    await app.press();
    expect(app.sent).toEqual([{ text: "Water these", files: ["Beds first."] }]);
    await app.exit();
  },
);

it.each([
  ["can be deleted", false],
  ["is held by another program", true],
])(
  "#8642: after a new bot's draft moved to its chat, a file the engine gave back by an id of its own stays on the message too while the copy from before would bring it back (the file on the disk %s)",
  async (_, isHeld) => {
    const dir = join(tempDir("removed-file-"), "waiting-files");
    const fault = () => {
      locks = refuses = isCopy;
      disk.held = isHeld;
    };
    const app = await backAfterMove(dir, fault, true);
    await app.takeOff("plan.txt");
    expect(app.chips()).toHaveLength(2);
    expect(app.lost()).toEqual([REFUSED]);
    expect(await goes(app)).toEqual([]);
    working();
    await app.choose("Try again");
    expect([app.chips().length, app.lost(), copies()]).toEqual([1, [], []]);
    await app.type("Water these today");
    await app.exit();

    const later = await start(dir);
    expect(later.typed()).toBe("Water these today");
    expect(later.chips()).toEqual([expect.stringContaining("beds.txt")]);
    expect(await goes(later)).toEqual([["Water these today", 1]]);
    await later.exit();
  },
);

it("#8642: a message from before the start is back once, also where the box is drawn again meanwhile and its copy can't be changed", async () => {
  const dir = join(tempDir("removed-file-"), "waiting-files");
  let was: [string, string][] = [];
  // What an app leaves that ends while the message is on its way.
  const before = await backInBox(dir, "a send that failed", () => {
    was = [...kept];
  });
  await before.exit();
  kept.clear();
  for (const [name, value] of was) kept.set(name, value);
  expect(copies()).toHaveLength(1);
  locks = refuses = isCopy;

  const answer = Promise.withResolvers<unknown>();
  engine = ({ type }) => (type === "findSent" ? answer.promise : undefined);
  const app = await start(dir);
  await app.reopenChat();
  await act(async () => answer.resolve({ found: "not-sent" }));
  await settled();
  expect(app.typed()).toBe("Water these");
  await app.reopenChat();
  expect(app.typed()).toBe("Water these");
  expect(copies()).toHaveLength(1);
  await app.exit();
});
