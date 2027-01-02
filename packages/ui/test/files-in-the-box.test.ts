// A file added to a message stays in its box until it is sent, taken off or goes with its chat, and
// one that was lost says so before Send. The real composer, on a stand-in for the host whose files
// wait in the app's own store, by a clock the test moves.
import {
  AttachmentStore,
  initialState,
  MAX_ATTACHMENTS_PER_MESSAGE,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type SentAttachment,
  type SentThreadLink,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ENGINE_ATTACHMENTS } from "../../engine-client/src/index.ts";
import { forgetBot, forgetComputer } from "../src/bots/forget-typed.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { setReadingAsk } from "../src/work/reading-ask.ts";
import { Composer, type AttachFiles } from "../src/Composer.tsx";
import { forgetWords, writeDraft } from "../src/kept-drafts.ts";
import { followHeldFiles } from "../src/kept-files.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { botRestored, followUnsent, taskDeleted } from "../src/unsent-here.ts";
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
function hostOf(write?: Promise<void>, maxTotalBytes = ENGINE_ATTACHMENTS.maxTotalBytes) {
  const store = new AttachmentStore({
    newId: () => `file-${++ids}`,
    ...ENGINE_ATTACHMENTS,
    maxTotalBytes,
  });
  const held: string[] = [];
  const sent: BridgeCommand[] = [];
  const host = {
    store,
    sent,
    picture: async (): Promise<unknown> => ({ status: "gone" }),
    /** What the engine gives of a document that was sent. */
    document: async (): Promise<unknown> => ({ status: "failed", message: "It didn't load." }),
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
    if (command.type === "readSentPicture") return host.picture();
    if (command.type === "readChatFile") return host.document();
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
async function box(
  engine: string,
  host: ReturnType<typeof hostOf>,
  last?: { text: string; attachments?: SentAttachment[]; links?: SentThreadLink[] },
) {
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
  const blocks = last?.text ? [{ kind: "text", text: last.text }] : [];
  const items = [
    {
      id: "m1",
      messageId: "m1",
      role: "user",
      timestamp: 1,
      blocks,
      attachments: last?.attachments,
      links: last?.links,
    },
  ];
  const transcript = {
    items,
    interSession: [],
    runs: [],
    outbox: [],
    questions: [],
    pendingCards: [],
  };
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
  const keyDown = (key: string) => {
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const at = { preventDefault: none, stopPropagation: none, currentTarget };
    field().onKeyDown({ ...at, key, nativeEvent: {} });
  };
  const chips = () =>
    tree.root.findAll(({ type, props }) => type === "li" && props.className === "chip").map(textOf);
  /** The titles on the chips of the chats it links. */
  const linked = () =>
    tree.root
      .findAll(({ type, props }) => type === "li" && props["data-testid"] === "thread-chip")
      .map((chip) => textOf(chip.findAll(({ type }) => type === "b")[0]!));
  /** The buttons that offer to choose a file again, by what a screen reader calls them. */
  const again = () =>
    tree.root.findAll(
      ({ type, props }) =>
        type === "button" && String(props["aria-label"]).startsWith("Choose again for "),
    );
  /** The picker behind the first of them, and what it does with what was picked. */
  const picker = () => {
    const [chip] = tree.root.findAll(
      ({ type, props }) => type === "li" && props["data-unread"] === "",
    );
    return chip!.findAllByProps({ type: "file" })[0]!.props as unknown as {
      multiple?: boolean;
      onChange(event: { target: { files: File[]; value: string } }): void;
    };
  };
  return {
    bridge,
    chips,
    linked,
    again: () => again().map(({ props }) => props["aria-label"]),
    picker,
    /** Picks for the first file that offers it; none picked is the picker cancelled. */
    async choose(files: File[], from = picker()) {
      await act(async () => from.onChange({ target: { files, value: "" } }));
      await settled();
    },
    /** What a screen reader hears at once. */
    alerts: () => tree.root.findAll(({ props }) => props.role === "alert").map(textOf),
    typed: () => (field() as unknown as { value: string }).value,
    /** Why Send waits. */
    why: () =>
      tree.root.findAllByProps({ "data-testid": "send" })[0]!.props["aria-description"] as unknown,
    /** Adds these files in one go. */
    async dropAll(files: File[]) {
      await act(() => attachFiles.current!(files as unknown as FileList));
      await settled();
    },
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
    async press(key = "Enter") {
      await act(async () => keyDown(key));
      await settled();
    },
    /** Enter as a browser takes it: the box is drawn anew before anything that waits goes on. */
    async pressDrawn() {
      await act(() => keyDown("Enter"));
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

it("#9137: removing a held file retries only a file refused for space, once per release", async () => {
  const host = hostOf(undefined, 3);
  const at = await box(engineId(), host);
  const attach = vi.spyOn(host.store, "add");
  await at.add("one.txt", "1");
  await at.add("two.txt", "22");
  attach.mockImplementationOnce(() => {
    throw new Error("Other refusal");
  });
  await at.drop("bad.txt");
  await settled();
  await at.drop("three.txt", "333");
  await settled();
  expect(host.handed).toBe(4);
  expect(at.chips().join(" ")).toContain(ENGINE_ATTACHMENTS.noRoom);
  await at.takeOff("one.txt");
  expect(host.handed).toBe(5);
  expect(at.chips().join(" ")).toContain(ENGINE_ATTACHMENTS.noRoom);
  await at.takeOff("two.txt");
  expect(host.handed).toBe(6);
  expect(host.keptOn.at(-1)?.[0]).toBe("three.txt");
  await at.takeOff("bad.txt");
  await at.press();
  expect(host.messages()).toMatchObject([{ attachmentIds: host.holds() }]);
  await at.close();
});

it("#8099: sending words leaves the file another window added for the next message", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const key = `engine:${engine}|t1`;
  writeDraft(key, "Send just these words.");
  const at = await box(engine, host);
  const list = `clawtrate.draft-engine-files.${key}`;
  const file = { id: "elsewhere", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
  kept.set(list, JSON.stringify([file]));
  await at.pressDrawn();
  expect(host.messages()).toMatchObject([{ text: "Send just these words.", attachmentIds: [] }]);
  expect(JSON.parse(kept.get(list) ?? "[]")).toMatchObject([{ id: file.id }]);
  expect(at.chips()).toEqual([expect.stringContaining(file.fileName)]);
  await at.close();
  const back = await box(engine, host);
  expect(back.chips()).toEqual([expect.stringContaining(file.fileName)]);
  await back.close();
});

it.each([3, null])(
  "#8066: adding a missing PDF again keeps its page choice (%s) and sends no other open file",
  async (page) => {
    const [engine, host] = [engineId(), hostOf()];
    const key = `engine:${engine}|t1`;
    writeDraft(key, "Explain this.");
    const file = { id: "lost", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
    kept.set(
      `clawtrate.draft-unread-files.${key}`,
      JSON.stringify([{ ...file, reading: { key: "plan", page } }]),
    );
    const attach = vi.fn(async () => ({ ...file, fileName: "other.pdf", id: "other" }));
    setReadingAsk({
      gatewayId: engine,
      taskKey: "t1",
      page: 8,
      chip: true,
      slot: null,
      file: { key: "other", name: "other.pdf", type: file.mimeType, bytes: 2 },
      attach,
      onSent: none,
    });
    const at = await box(engine, host);
    try {
      await at.add(file.fileName, "ok", file.mimeType);
      await at.press();
      expect(host.messages()).toMatchObject([
        { text: page ? "Page 3\n\nExplain this." : "Explain this.", attachmentIds: host.holds() },
      ]);
      expect(attach).not.toHaveBeenCalled();
    } finally {
      await at.close();
      setReadingAsk(null);
    }
  },
);

it("#9411: Up brings a message back with the chats it linked, one that is gone by its title", async () => {
  const engine = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const host = hostOf();
  const link = (title: string, key: string) => `[${title}](clawtrate://thread/${engine}/${key})`;
  const at = await box(engine, host, {
    text: `Compare with these.\n\n${link("Beds", "t9")} ${link("Seeds", "t0")}`,
    links: [
      { key: "t9", title: "Beds", state: "open" },
      { key: "t0", title: "Seeds", state: "gone" },
    ],
  });
  await at.press("ArrowUp");
  expect(at.typed()).toBe("Compare with these.");
  expect(at.linked()).toEqual(["Beds", "Seeds"]);
  await at.takeOff("Seeds");
  await at.press();
  expect(host.messages()).toMatchObject([{ linkKeys: ["t9"] }]);
  await at.close();
});

it("#7449: Up names every sent file and Return waits until each is added again or removed", async () => {
  const host = hostOf();
  const pdf = { fileName: "beds.pdf", mimeType: "application/pdf", sizeBytes: 8 };
  const at = await box(engineId(), host, { text: "Read these", attachments: [pdf, pdf] });
  await at.press("ArrowUp");
  expect(at.typed()).toBe("Read these");
  expect(at.chips()).toHaveLength(2);
  for (const chip of at.chips()) {
    expect(chip).toContain("beds.pdf");
    expect(chip).toContain("Already sent. Add it again to send it twice.");
  }
  await at.press();
  await at.add("beds.pdf", "new copy", "application/pdf");
  await at.press();
  expect(host.messages()).toEqual([]);
  await at.takeOff("beds.pdf, 2 of 2");
  await at.press();
  expect(host.messages()).toMatchObject([{ text: "Read these", attachmentIds: host.holds() }]);
  await at.close();
});

it("#7449: Up restores a picture-only message with its original bytes and sends nothing", async () => {
  const host = hostOf();
  const photo = { fileName: "bed.png", mimeType: "image/png", sizeBytes: 3 };
  host.picture = async () => ({
    status: "content",
    mimeType: photo.mimeType,
    bytes: 3,
    transfer: { data: "YWJj", chunks: 1, id: null },
  });
  host.answer = async () => ({ messageId: "m1" });
  const at = await box(engineId(), host, { text: "", attachments: [photo] });
  await at.add(photo.fileName, "abc", photo.mimeType);
  await at.press();
  host.store.release(host.holds());
  await at.press("ArrowUp");
  await until(() => host.holds().length === 1, "the picture held again");
  expect(host.store.get(host.holds())[0]!.content).toBe("YWJj");
  expect(host.messages()).toHaveLength(1);
  expect(host.sent).toContainEqual(
    expect.objectContaining({
      type: "readSentPicture",
      key: "t1",
      messageKey: "m1",
      index: 0,
    }),
  );
  await at.close();
});

it("#9587: Up brings a message back with its PDF, which goes again only as the person presses Return", async () => {
  const host = hostOf();
  const pdf = { fileName: "beds.pdf", mimeType: "application/pdf", sizeBytes: 3, fileId: "f1" };
  const transfer = { data: "YWJj", chunks: 1, id: null };
  host.document = async () => ({ ...{ status: "content", bytes: 3 }, mimeType: "x/y", transfer });
  host.answer = async () => ({ messageId: "m1" });
  const at = await box(engineId(), host, { text: "Read this", attachments: [pdf] });
  await at.add(pdf.fileName, "abc", pdf.mimeType);
  await at.press();
  host.store.release(host.holds());
  await at.press("ArrowUp");
  await until(() => host.holds().length === 1, "the PDF held again");
  await settled();
  expect(host.sent).toContainEqual(
    expect.objectContaining({ type: "readChatFile", key: "t1", artifactId: "f1" }),
  );
  expect(at.chips()).toEqual([expect.not.stringContaining("Already sent")]);
  expect(host.store.get(host.holds())).toMatchObject([
    { fileName: pdf.fileName, mimeType: pdf.mimeType, content: "YWJj" },
  ]);
  expect(host.messages()).toHaveLength(1);
  await at.press();
  expect(host.messages()).toHaveLength(2);
  const [first, second] = host.messages();
  expect(second).toMatchObject({ text: "Read this", attachmentIds: host.holds() });
  expect(second!.sendId).not.toBe(first!.sendId);
  await at.close();
});

it.each([
  {
    what: "the engine no longer has says that it wasn't kept",
    read: { status: "failed", message: "", gone: true },
    said: "Wasn't kept. Add it again.",
  },
  {
    what: "is too large to read back is still to be added again",
    read: { status: "too-large", limit: 1 },
    said: "Already sent. Add it again to send it twice.",
  },
])("#9587: a sent PDF that $what", async ({ read, said }) => {
  const host = hostOf();
  const pdf = { fileName: "beds.pdf", mimeType: "application/pdf", sizeBytes: 3, fileId: "f1" };
  host.document = async () => read;
  host.answer = async () => ({ messageId: "m1" });
  const at = await box(engineId(), host, { text: "Read this", attachments: [pdf] });
  await at.add(pdf.fileName, "abc", pdf.mimeType);
  await at.press();
  await at.press("ArrowUp");
  await settled();
  expect(at.chips()).toEqual([expect.stringContaining(said)]);
  await at.press();
  expect(host.messages()).toHaveLength(1);
  await at.close();
});

it("#7449: a late picture read cannot replace a file chosen again", async () => {
  const host = hostOf();
  const read = Promise.withResolvers<unknown>();
  host.picture = () => read.promise;
  const photo = { fileName: "bed.png", mimeType: "image/png", sizeBytes: 3 };
  host.answer = async () => ({ messageId: "m1" });
  const at = await box(engineId(), host, { text: "Look", attachments: [photo] });
  await at.add(photo.fileName, "abc", photo.mimeType);
  await at.press();
  host.store.release(host.holds());
  await at.press("ArrowUp");
  expect(host.sent.some(({ type }) => type === "readSentPicture")).toBe(true);
  await at.add("bed.png", "new", photo.mimeType);
  await act(async () =>
    read.resolve({
      status: "content",
      mimeType: photo.mimeType,
      bytes: 3,
      transfer: { data: "YWJj", chunks: 1, id: null },
    }),
  );
  await settled();
  expect(host.handed).toBe(2);
  expect(at.chips()).toHaveLength(1);
  await at.close();
});

it("#8608: a picture Up reads late never replaces one the person removed where that couldn't be saved", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const read = Promise.withResolvers<unknown>();
  host.picture = () => read.promise;
  const photo = { fileName: "bed.png", mimeType: "image/png", sizeBytes: 3 };
  host.answer = async () => ({ messageId: "m1" });
  const at = await box(engine, host, { text: "Look", attachments: [photo] });
  await at.add(photo.fileName, "abc", photo.mimeType);
  await at.press();
  host.store.release(host.holds());
  await at.press("ArrowUp");
  const refuse = () => {
    throw new Error("QuotaExceededError");
  };
  Object.assign(localStorage, { setItem: refuse, removeItem: refuse });
  await at.takeOff("bed.png");
  expect(at.said.at(-1)).toBe("bed.png couldn't be removed. Your message goes without it.");
  await act(async () =>
    read.resolve({
      status: "content",
      mimeType: photo.mimeType,
      bytes: 3,
      transfer: { data: "YWJj", chunks: 1, id: null },
    }),
  );
  await settled();
  expect(at.chips()[0]).toContain("Already sent.");
  await at.press();
  expect(host.messages()).toHaveLength(2);
  expect(host.messages()[1]).toMatchObject({ text: "Look", attachmentIds: [] });
  await at.close();
});

it("#7449: Up names a picture of unknown origin without reading or keeping it", async () => {
  const host = hostOf();
  const photo = { fileName: "older.png", mimeType: "image/png", sizeBytes: 3 };
  const at = await box(engineId(), host, { text: "Look", attachments: [photo] });
  await at.press("ArrowUp");
  expect(at.chips()[0]).toContain(photo.fileName);
  await at.press();
  expect(host.messages()).toEqual([]);
  expect(host.sent.some(({ type }) => type === "readSentPicture")).toBe(false);
  expect(JSON.stringify([...kept])).not.toContain(photo.fileName);
  await at.close();
});

const LOST = "Wasn't kept. Add it again.";
const UNREAD = "Couldn't be read. It may have moved.";
/** A text file, and one whose bytes come or fail as the test says. */
const text = (name: string, words: string) => new File([words], name, { type: "text/plain" });
function moving(name: string, words: string) {
  const reads: PromiseWithResolvers<ArrayBuffer>[] = [];
  const file = text(name, words);
  file.arrayBuffer = () => {
    const read = Promise.withResolvers<ArrayBuffer>();
    reads.push(read);
    return read.promise;
  };
  const gone = new DOMException("A requested file or directory could not be found.");
  return {
    file,
    reads,
    /** The file moved before this read was through. */
    move: (read = 0) => act(async () => reads[read]!.reject(gone)),
    /** This read got its bytes after all. */
    arrive: (read = 0) =>
      act(async () => reads[read]!.resolve(new TextEncoder().encode(words).buffer)),
  };
}
/** What the one message sent carried, in its order. */
const carried = (host: ReturnType<typeof hostOf>) => {
  expect(host.messages()).toHaveLength(1);
  return host.store
    .get(host.messages()[0]!.attachmentIds)
    .map((file) => [file.fileName, Buffer.from(file.content, "base64").toString()]);
};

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

it("#7253: a file taken off while the host waits for a new connection is no longer wanted there", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const { attach } = host;
  const wanted: (() => boolean)[] = [];
  const taking = Promise.withResolvers<void>();
  host.wait = taking.promise;
  type File = Parameters<typeof attach>[0];
  host.attach = ((file: File, still: () => boolean) => {
    wanted.push(still);
    return attach(file);
  }) as typeof attach;
  const at = await box(engine, host);
  await at.drop("plan.txt");
  await at.drop("beds.txt");
  await until(() => wanted.length === 2, "both files on their way");
  expect(wanted.map((still) => still())).toEqual([true, true]);
  await at.takeOff("plan.txt");
  expect(wanted.map((still) => still())).toEqual([false, true]);
  // Another chat on screen: the file waits with its draft, and is wanted still.
  await at.close();
  expect(wanted.map((still) => still())).toEqual([false, true]);
  taking.resolve();
  await settled();
});

it("#7253: a file the host didn't take before another computer came to the front waits with its chat, with nothing wrong", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const { attach } = host;
  const refused = Promise.withResolvers<never>();
  host.attach = () => refused.promise;
  const at = await box(engine, host);
  await at.drop("plan.txt");
  host.front = "studio";
  await at.close();
  await act(async () => refused.reject(new Error("The connection changed.")));
  await settled();
  host.front = "mac";
  host.attach = attach;
  const back = await box(engine, host);
  await until(() => host.holds().length > 0, "the file held");
  await settled();
  expect(host.keptOn).toEqual([["plan.txt", "mac"]]);
  expect(back.chips()).toEqual(["plan.txtSaving…"]);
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

it("#7439: adding the first missing map again sends it ahead of the second map of the same name", async () => {
  const host = hostOf();
  const at = await box(engineId(), host);
  onTestFinished(followHeldFiles(at.bridge));
  await at.add("map.txt", "East gate open.");
  await at.add("map.txt", "West gate shut.");
  host.store.release([host.holds()[0]!]);
  await minutes(1);
  expect(at.chips()[0]).toContain(LOST);
  await at.add("map.txt", "East gate open.");
  await at.press();
  const [sent] = host.messages();
  const files = host.store.get(sent!.attachmentIds);
  expect(files.map((file) => Buffer.from(file.content, "base64").toString())).toEqual([
    "East gate open.",
    "West gate shut.",
  ]);
  await at.close();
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

it.each([
  ["unavailable", "accepted"],
  ["unavailable", "refused"],
  ["pending", "accepted"],
  ["pending", "refused"],
  ["confirmed during upload", "accepted"],
])(
  "#8098: Quit counts the upload separately with a local copy %s until the message is %s",
  async (disk, outcome) => {
    const write = Promise.withResolvers<void>();
    const host = hostOf(disk === "unavailable" ? undefined : write.promise);
    const answer = Promise.withResolvers<unknown>();
    host.answer = () => answer.promise;
    const at = await box(engineId(), host);
    onTestFinished(followHeldFiles(at.bridge));
    let lost = 0;
    onTestFinished(
      followUnsent((_, _keys, _entries, edits) => {
        lost = edits.files;
      }),
    );
    const before = lost;
    await at.add("note.txt");
    expect(lost).toBe(before + 1);
    expect(host.sent.some((command) => command.type === "storeAttachments")).toBe(true);
    if (disk !== "unavailable") expect(at.chips()[0]).toContain("Saving");
    await at.press();
    expect(host.messages()).toHaveLength(1);
    expect(at.chips()).toHaveLength(0);
    expect(lost).toBe(before + 1);
    const saved = disk === "confirmed during upload";
    if (saved) {
      await act(async () => write.resolve());
      await settled();
      expect(lost).toBe(before);
    }
    await at.add("next.txt");
    expect(lost).toBe(before + (saved ? 0 : 2));
    if (outcome === "accepted") await act(async () => answer.resolve({ messageId: "accepted" }));
    else await act(async () => answer.reject(new Error("Upload interrupted.")));
    await settled();
    if (outcome === "refused") {
      expect(lost).toBe(before + 2);
      await at.takeOff("note.txt");
    }
    expect(lost).toBe(before + (saved ? 0 : 1));
    await at.takeOff("next.txt");
    expect(lost).toBe(before);
    await act(async () => write.resolve());
    await at.close();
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

it("#6206: a bot deleted again right after Undo keeps its chat's file 15 minutes from then", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const at = await box(engine, host);
  onTestFinished(followHeldFiles(at.bridge));
  await at.add("plan.txt");
  await at.close();
  taskDeleted(engine, "t1", "ada");
  await minutes(14);
  // Back and gone again before the page looks after its files once more.
  botRestored(engine, "ada");
  taskDeleted(engine, "t1", "ada");
  await minutes(14);
  expect(host.holds()).toHaveLength(1);
  await minutes(3);
  expect(host.holds()).toEqual([]);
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

it("#6648: a file that moved before it was read is chosen again in its place, beside another of its name", async () => {
  const [engine, host] = [engineId(), hostOf()];
  writeDraft(`engine:${engine}|t1`, "Plan both gates.");
  const at = await box(engine, host);
  const west = moving("map.txt", "West gate, before.");
  await at.dropAll([text("map.txt", "East gate."), west.file, text("notes.txt", "Beds.")]);
  await until(() => host.holds().length === 2, "the two that can be read");
  expect(at.again()).toEqual([]);
  await west.move();
  await settled();
  // It says which file and why in plain words, and Send waits for that one alone.
  expect(at.alerts()).toEqual([`map.txt, 2 of 2${UNREAD}`]);
  expect(at.chips().map((chip) => chip.includes(UNREAD))).toEqual([false, true, false]);
  expect(at.again()).toEqual(["Choose again for map.txt, 2 of 2"]);
  expect(at.why()).toBe("Choose map.txt (2 of 2) again, or remove it to send without it.");
  await at.press();
  expect(host.messages()).toEqual([]);
  // The picker takes one file. Cancelled, it leaves everything as it was.
  expect(at.picker().multiple).toBeFalsy();
  const before = at.chips();
  await at.choose([]);
  expect(at.chips()).toEqual(before);
  expect(at.typed()).toBe("Plan both gates.");
  await at.press();
  expect(host.messages()).toEqual([]);
  await at.choose([text("map.txt", "West gate, now.")]);
  await until(() => host.holds().length === 3, "the file chosen again");
  await settled();
  expect(at.alerts()).toEqual([]);
  expect(at.again()).toEqual([]);
  expect(at.typed()).toBe("Plan both gates.");
  await at.press();
  expect(host.messages()[0]!.text).toBe("Plan both gates.");
  expect(carried(host)).toEqual([
    ["map.txt", "East gate."],
    ["map.txt", "West gate, now."],
    ["notes.txt", "Beds."],
  ]);
  await at.close();
});

it.each([
  ["succeeds after replacement", true, true, false],
  ["finishes in the same step as the replacement", true, true, true],
  ["fails after replacement", true, false, false],
  ["succeeds while the picker is available", false, true, false],
] as const)(
  "#6648: only the chosen copy is sent when a late read %s",
  async (_, chosen, succeeds, together) => {
    const [engine, host] = [engineId(), hostOf()];
    writeDraft(`engine:${engine}|t1`, "Check both plans.");
    const plan = moving("plan.txt", "West");
    const first = await box(engine, host);
    await first.dropAll([text("plan.txt", "East"), plan.file]);
    await until(() => host.holds().length === 1, "the first copy");
    // Another chat and back: the file is read once more, and that read fails first.
    await first.close();
    const at = await box(engine, host);
    await until(() => plan.reads.length === 2, "the second read");
    await plan.move(1);
    await settled();
    expect(at.again()).toEqual(["Choose again for plan.txt, 2 of 2"]);
    const choose = async () => {
      const before = at.chips();
      await at.choose([]);
      expect(at.chips()).toEqual(before);
      expect(at.typed()).toBe("Check both plans.");
      await at.choose([text("plan.txt", "Next")]);
      await until(() => at.again().length === 0, "the new choice");
      await settled();
    };
    const handoff = Promise.withResolvers<void>();
    if (together) host.wait = handoff.promise;
    if (chosen) await choose();
    if (succeeds) {
      await plan.arrive(0);
      await until(() => host.handed === (chosen ? 3 : 2), "the late one handed over");
    } else await plan.move(0);
    // Both host replies arrive before React draws the replacement with its saved id.
    if (together) await act(async () => handoff.resolve());
    await settled();
    if (!chosen) {
      expect(at.again()).toEqual(["Choose again for plan.txt, 2 of 2"]);
      await choose();
    }
    // The host keeps no copy of the late one.
    expect(host.holds()).toHaveLength(2);
    await at.press();
    expect(carried(host)).toEqual([
      ["plan.txt", "East"],
      ["plan.txt", "Next"],
    ]);
    expect(host.messages()[0]!.text).toBe("Check both plans.");
    await at.close();
  },
);

it("#6648: a file that can't be read still offers Choose again after a look at another chat, also in a full message", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const plan = moving("plan.txt", "Beds.");
  const first = await box(engine, host);
  await first.dropAll([
    plan.file,
    ...Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE - 1 }, (_, at) => text(`${at}.txt`, "Bed")),
  ]);
  await first.close();
  // It moves with its chat away.
  await plan.move();
  await settled();
  const at = await box(engine, host);
  expect(at.again()).toEqual(["Choose again for plan.txt"]);
  await at.choose([text("moved.txt", "Beds, moved.")]);
  await until(() => host.holds().length === MAX_ATTACHMENTS_PER_MESSAGE, "all of them held");
  await settled();
  expect(at.alerts()).toEqual([]);
  await at.press();
  expect(carried(host)[0]).toEqual(["moved.txt", "Beds, moved."]);
  await at.close();
});

it("#6648 #7110: of two files read as another computer comes to the front, only the one that moved is to be chosen again, and the other goes to its own computer", async () => {
  const [engine, host] = [engineId(), hostOf()];
  const [beds, plan] = [moving("beds.txt", "Beds."), moving("plan.txt", "Plan.")];
  const first = await box(engine, host);
  await first.dropAll([beds.file, plan.file]);
  host.front = "studio";
  await first.close();
  await beds.move();
  await plan.arrive();
  await settled();
  expect(host.keptOn).toEqual([]);

  host.front = "mac";
  const at = await box(engine, host);
  expect(at.again()).toEqual(["Choose again for beds.txt"]);
  await plan.arrive(1);
  await until(() => host.holds().length > 0, "the other file held");
  await settled();
  expect(host.keptOn).toEqual([["plan.txt", "mac"]]);
  expect(at.chips().map((chip) => chip.includes(UNREAD))).toEqual([true, false]);
  await at.close();
});

it("#6648: a moved file taken off while its picker is open stays off", async () => {
  const host = hostOf();
  const at = await box(engineId(), host);
  const plan = moving("plan.txt", "Beds.");
  await at.dropAll([plan.file]);
  await plan.move();
  await settled();
  const open = at.picker();
  await at.takeOff("plan.txt");
  await at.choose([text("plan.txt", "Beds, moved.")], open);
  expect(at.chips()).toEqual([]);
  expect(host.holds()).toEqual([]);
  await at.close();
});

it("#6648: a file the host refused keeps the host's reason and offers no other choice", async () => {
  const host = hostOf();
  host.wait = Promise.reject(new Error("No room for this file."));
  host.wait.catch(none);
  const at = await box(engineId(), host);
  await at.drop("plan.txt");
  await until(() => at.chips()[0]!.includes("No room for this file."), "the host's reason");
  expect(at.again()).toEqual([]);
  await at.close();
});
