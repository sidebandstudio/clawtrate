// A file a bot hands over in the iPhone chat (F-115): where its row goes among the chat's rows,
// what the row says in each state, and Save, which reads the file through core for the
// connection whose history drew the row and offers it in the share sheet from a folder of its own
// that is deleted afterwards. The rows are drawn from a task's history as core keeps it, and core's
// read is answered here as core answers it. The sheet itself opens only on a device: the Simulator
// check covers it (simulator/ios.test.ts).

import {
  cleanFileName,
  MAX_CHAT_FILE_BYTES,
  type BridgeCommand,
  type BridgeResultFor,
  toBase64,
  type ChatFile,
  type ClawtrateState,
  type ConnectionState,
  type Task,
  type TranscriptItem,
} from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { said, transcript } from "./fixtures/run-model.ts";
import { until } from "./fixtures/waits.ts";
import { shownStamp, type ShownStamp } from "../../../packages/ui/src/stamp.ts";
import { attachmentPreview, previewBody } from "../src/task-files.ts";
import { historyStamps, saveBotFile } from "../src/bot-files.ts";
import {
  createSharing,
  createViewer,
  SAVE_TO_FILES,
  SHARE_WORDS,
  type ShareFile,
  type ShareSystem,
  type SheetEnd,
  type Viewer,
} from "../src/host/share.ts";
import {
  BOT_FILE_WORDS as W,
  botFileView,
  canLoadFiles,
  canLoadHere,
  type BotFilePhase,
} from "../src/presentation/bot-files.ts";
import { chatRows } from "../src/transcript.ts";

const KEY = "agent:otto:disk-space";
const PDF = "artifact_managed_media_470797d5-f45d-444a-901d-21a6bd2c2f96";
const NOTES = "artifact_managed_media_dcdee85c-5f62-4293-9cc5-68c53084eba3";
const ROW = "d2659f35-1bb5-4140-bdd5-53d9ea49d1da";
const TEXT = "Both reviews are in this two-page draft.";
const BYTES = Uint8Array.from("%PDF-1.4\nthe two reviews\n%%EOF\n", (char) => char.charCodeAt(0));

const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Reviews",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const LINK = { connected: true, closed: false };

const file = (over: Partial<ChatFile> = {}): ChatFile => ({
  artifactId: PDF,
  name: "reviews-draft.pdf",
  mimeType: "application/pdf",
  sizeBytes: 861,
  ...over,
});

/** The person's ask and the bot's answer, its text and files in one row, as core keeps them. */
function rows(files: ChatFile[], later?: string): ReturnType<typeof transcript> {
  return transcript(KEY, [
    said("user", "u1:0", "#attach", { messageId: "u1" }),
    said(
      "assistant",
      `${ROW}:1`,
      [
        { kind: "text", text: TEXT, messageId: ROW },
        ...(later ? [{ kind: "text" as const, text: later, messageId: "row-later" }] : []),
      ],
      {
        model: "dev-1",
        runId: "probe-attach",
        messageId: later ? "row-later" : ROW,
        files: files.map((each) => ({ ...each, messageId: ROW })),
      },
    ),
  ]);
}

/**
 * A read of the connection that drew the rows, and core's answer to a file's read: `body`, whole
 * in its first part. `sent` is every command, in order.
 */
function reading(body: Uint8Array = BYTES) {
  const drawnOn: ShownStamp = { gatewayId: "gateway-1", target: 1, connectedAt: 1 };
  const connection = { ...drawnOn } as ConnectionState;
  const source = {
    getState: () => ({ connection }) as ClawtrateState,
    subscribe: () => () => {},
  };
  const sent: BridgeCommand[] = [];
  const send = (async (command: BridgeCommand) => {
    sent.push(command);
    if (command.type === "readChatFile")
      return {
        status: "content",
        mimeType: "application/pdf",
        bytes: body.length,
        transfer: { id: null, chunks: 1, data: toBase64(body) },
      };
    return undefined;
  }) as <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;
  return { drawnOn, source, send, sent };
}

/** A row on screen, and one that has left it. */
const here = (): Viewer => createViewer();
const away = (): Viewer => {
  const viewer = createViewer();
  viewer.leave();
  return viewer;
};

/** A share sheet that records what it was given and closes as `closes` says. */
function sheetThatCloses(closes: "saved" | "shared" | "dismissed" = "saved") {
  const offered: Array<{ name: string; bytes: Uint8Array }> = [];
  const share: ShareFile = async (name, bytes) => {
    offered.push({ name, bytes });
    return closes;
  };
  return { share, offered };
}

it("F-553: reading a file beside chat uses its recorded attachment and connection", async () => {
  const { source, send, sent, drawnOn } = reading(Uint8Array.of(72, 105));
  const preview = await attachmentPreview(
    send,
    source,
    {
      source: "attachment",
      artifactId: NOTES,
      name: "Trail notes.md",
      mimeType: "text/markdown",
      size: 2,
      drawnOn,
    },
    TASK.key,
    () => true,
  );
  expect(sent).toEqual([
    {
      type: "readChatFile",
      key: TASK.key,
      artifactId: NOTES,
      stamp: { gatewayId: drawnOn.gatewayId, target: drawnOn.target },
    },
  ]);
  expect(previewBody(preview!, "Trail notes.md", "Otto", false, true)).toEqual({
    kind: "text",
    text: "Hi",
    markdown: true,
  });
});

describe("F-115: a bot's file among the iPhone chat's rows", () => {
  it("F-115: the files go under the bot's message that carried them, in their order, and the text stays the bot's bubble", async () => {
    const history = rows([
      file(),
      file({ artifactId: NOTES, name: "reviews.txt", mimeType: "text/plain", sizeBytes: 55 }),
    ]);
    const shown = chatRows(TASK, history, "Otto", Date.now(), LINK);
    const at = shown.findIndex((row) => row.kind === "bot" && row.text === TEXT);
    expect(at).toBeGreaterThan(-1);
    expect(shown[at + 1]).toEqual({
      kind: "files",
      id: expect.any(String),
      files: [
        expect.objectContaining({ artifactId: PDF, name: "reviews-draft.pdf", sizeBytes: 861 }),
        expect.objectContaining({ artifactId: NOTES, name: "reviews.txt", sizeBytes: 55 }),
      ],
    });
    expect(shown.filter((row) => row.kind === "files")).toHaveLength(1);
  });

  it("F-115: in a turn of two messages, a file goes under the first, the one that carried it, not at the turn's end", async () => {
    const LATER = "And here is what I did next.";
    const history = rows([file()], LATER);
    const shown = chatRows(TASK, history, "Otto", Date.now(), LINK);
    const first = shown.findIndex((row) => row.kind === "bot" && row.text === TEXT);
    const later = shown.findIndex((row) => row.kind === "bot" && row.text === LATER);
    const files = shown.findIndex((row) => row.kind === "files");
    // Both messages are in the turn, and the file row sits between them.
    expect(first).toBeGreaterThan(-1);
    expect(later).toBeGreaterThan(first);
    expect(files).toBe(first + 1);
    expect(shown[files]).toMatchObject({ files: [expect.objectContaining({ artifactId: PDF })] });
  });

  it("F-115: a file of a row with no bubble here goes at the end of the turn; a turn with none has no file row", () => {
    const item = (over: Partial<TranscriptItem>): TranscriptItem =>
      ({
        id: "a1",
        role: "assistant",
        timestamp: null,
        blocks: [{ kind: "text", text: "Here it is.", messageId: "row-1" }],
        ...over,
      }) as TranscriptItem;
    const transcript = (items: TranscriptItem[]) =>
      ({
        status: "ready",
        items,
        runs: [],
        outbox: [],
        interSession: [],
        hasMore: false,
      }) as unknown as Parameters<typeof chatRows>[1];
    const elsewhere = file({ messageId: "row-9" });
    const rows = chatRows(TASK, transcript([item({ files: [elsewhere] })]), "Otto", 0, LINK);
    expect(rows.map((row) => row.kind)).toEqual(["bot", "files"]);
    expect(chatRows(TASK, transcript([item({})]), "Otto", 0, LINK).map((row) => row.kind)).toEqual([
      "bot",
    ]);
  });
});

describe("F-115: what a bot's file row says on iPhone", () => {
  const view = (phase: BotFilePhase, over: Partial<ChatFile> = {}, canLoad = true) =>
    botFileView(file(over), phase, canLoad);

  it("F-115: before Save, it offers Save and says nothing; while reading it says so and a second press does nothing; and while the sheet is up", () => {
    expect(view({ status: "ready" })).toEqual({
      state: "ready",
      note: null,
      action: "save",
      busy: false,
    });
    expect(view({ status: "reading" })).toEqual({
      state: "reading",
      note: W.reading,
      action: "save",
      busy: true,
    });
    // The sheet says the rest while it is open.
    // The native side settles the sheet exactly once, every way it ends.
    expect(view({ status: "sharing" })).toMatchObject({ note: null, action: "save", busy: true });
  });

  it("F-115: once the sheet closed it says where the file went, and Save stays to save it again", () => {
    expect(view({ status: "saved" })).toMatchObject({ note: W.saved, action: "save", busy: false });
    expect(view({ status: "shared" })).toMatchObject({ note: W.shared, action: "save" });
  });

  it("F-115: a failed read says why in core's words and offers Try again", () => {
    const why = "This file was listed elsewhere, so it wasn't read. Look again, then try again.";
    expect(view({ status: "failed", message: why, retryable: true })).toEqual({
      state: "failed",
      note: `Couldn't save it. ${why}`,
      action: "try-again",
      busy: false,
    });
  });

  it("F-115: a file the gateway didn't hand over, a recording without an id, and one too large keep their row with no button", () => {
    expect(view({ status: "ready" }, { artifactId: null })).toEqual({
      state: "unreadable",
      note: W.unreadable,
      action: null,
      busy: false,
    });
    expect(
      view({ status: "ready" }, { artifactId: null, name: "voice.m4a", mimeType: "audio/mp4" }),
    ).toMatchObject({ state: "unreadable", action: null });
    expect(view({ status: "ready" }, { sizeBytes: MAX_CHAT_FILE_BYTES + 1 })).toMatchObject({
      state: "too-large",
      note: W.tooLarge,
      action: null,
    });
    expect(view({ status: "ready" }, { sizeBytes: MAX_CHAT_FILE_BYTES })).toMatchObject({
      state: "ready",
    });
    // Too large by the bytes the gateway sent, though its size said otherwise.
    expect(view({ status: "too-large" })).toMatchObject({ state: "too-large", action: null });
  });

  it("F-115: at an address that isn't https, it says this connection can't load it and what can", () => {
    expect(view({ status: "ready" }, {}, false)).toEqual({
      state: "cannot-load",
      note: W.cannotLoad,
      action: null,
      busy: false,
    });
    expect(canLoadFiles("wss://gateway.example")).toBe(true);
    for (const url of ["ws://127.0.0.1:18789", "ws://gateway.example", "", null])
      expect(canLoadFiles(url)).toBe(false);
  });

  it("loads on the engine over its own socket, whatever its address; a gateway at ws:// can't", () => {
    expect(canLoadHere(true, "ws://127.0.0.1:41234/ws")).toBe(true);
    expect(canLoadHere(false, "ws://127.0.0.1:18789")).toBe(false);
    expect(canLoadHere(false, "ws://gateway.example")).toBe(false);
    expect(canLoadHere(false, "wss://gateway.example")).toBe(true);
  });

  it("F-115: says what the desktop says where both do the same", () => {
    const desktop = readFileSync(
      join(import.meta.dirname, "../../../packages/ui/src/BotFiles.tsx"),
      "utf8",
    );
    expect(desktop).toContain(JSON.stringify(W.unreadable));
    expect(desktop).toContain("`Too large to save here: Clawtrate saves files up to ${LIMIT}.`");
    expect(W.tooLarge).toBe("Too large to save here: Clawtrate saves files up to 5 MB.");
    expect(desktop).toContain("`Couldn't save it. ${phase.message}`");
    expect(W.failed("Why.")).toBe("Couldn't save it. Why.");
    expect(desktop).toContain("aria-label={`Save ${file.name}`}");
  });
});

describe("F-115: Save on iPhone", () => {
  it("F-115: Save reads the file through core for the row's connection and offers its exact bytes, under its name, in the share sheet", async () => {
    const { send, source, drawnOn, sent } = reading();
    const sheet = sheetThatCloses("saved");
    const phases: BotFilePhase[] = [];
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file(),
      sheet.share,
      (p) => phases.push(p),
      here(),
      (text) => text,
    );
    expect(sent).toMatchObject([
      { type: "readChatFile", key: KEY, artifactId: PDF, stamp: { gatewayId: "gateway-1" } },
    ]);
    expect(phases).toEqual([{ status: "reading" }, { status: "sharing" }, { status: "saved" }]);
    expect(sheet.offered).toEqual([{ name: "reviews-draft.pdf", bytes: BYTES }]);
  });

  it("F-115: an empty file saves", async () => {
    const { send, source, drawnOn } = reading(new Uint8Array(0));
    const sheet = sheetThatCloses("shared");
    const phases: BotFilePhase[] = [];
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file({ sizeBytes: 0 }),
      sheet.share,
      (p) => phases.push(p),
      here(),
      (text) => text,
    );
    expect(phases.at(-1)).toEqual({ status: "shared" });
    expect(sheet.offered.map((each) => each.bytes.length)).toEqual([0]);
  });

  it("F-115: a closed sheet goes back to ready, and a file the gateway didn't hand over reads nothing", async () => {
    const { send, source, drawnOn, sent } = reading();
    const phases: BotFilePhase[] = [];
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file(),
      sheetThatCloses("dismissed").share,
      (p) => phases.push(p),
      here(),
      (text) => text,
    );
    expect(phases.at(-1)).toEqual({ status: "ready" });
    const before = sent.length;
    const none: BotFilePhase[] = [];
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file({ artifactId: null }),
      sheetThatCloses().share,
      (p) => none.push(p),
      here(),
      (text) => text,
    );
    expect(none).toEqual([]);
    expect(sent).toHaveLength(before);
  });
});

describe("F-115: a row that has left the screen", () => {
  type Sent = BridgeCommand;
  const drawnOn: ShownStamp = { gatewayId: "gateway-1", target: 1, connectedAt: 1 };
  const connection = { gatewayId: "gateway-1", target: 1, connectedAt: 1 } as ConnectionState;
  const source = {
    getState: () => ({ connection }) as ClawtrateState,
    subscribe: () => () => {},
  };

  function stubSend(read: BridgeResultFor<Extract<BridgeCommand, { type: "readChatFile" }>>) {
    const sent: Sent[] = [];
    const send = (async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "readChatFile") return read;
      if (command.type === "readFileChunk") return { data: "" };
      return undefined;
    }) as <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;
    return { send, sent };
  }

  it("#8326: Save offers Try again for a failed read only when the file may still be there", async () => {
    const sheet = sheetThatCloses();
    for (const gone of [true, false]) {
      const message = gone ? "This file is gone." : "The file didn't load.";
      const { send } = stubSend({ status: "failed", message, ...(gone && { gone: true }) });
      const phases: BotFilePhase[] = [];
      await saveBotFile(
        send,
        source,
        drawnOn,
        KEY,
        file(),
        sheet.share,
        (phase) => phases.push(phase),
        here(),
        (text) => text,
      );
      expect(botFileView(file(), phases.at(-1)!, true, true)).toMatchObject({
        note: `Couldn't save it. ${message}`,
        action: gone ? null : "try-again",
      });
    }
    expect(sheet.offered).toEqual([]);
  });

  it("F-115: one gone before the read asks for nothing", async () => {
    const { send, sent } = stubSend({ status: "failed", message: "unused" });
    const sheet = sheetThatCloses();
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file(),
      sheet.share,
      () => {},
      away(),
      (text) => text,
    );
    expect(sent).toEqual([]);
    expect(sheet.offered).toEqual([]);
  });

  it("F-115: one gone while the file was read lets its transfer go and opens no sheet", async () => {
    const { send, sent } = stubSend({
      status: "content",
      mimeType: "application/pdf",
      bytes: 2,
      transfer: { id: "transfer-1", chunks: 2, data: "AA==" },
    });
    const viewer = createViewer();
    const sheet = sheetThatCloses();
    const tracking = (async (command: BridgeCommand) => {
      const answer = await send(command);
      if (command.type === "readChatFile") viewer.leave();
      return answer;
    }) as typeof send;
    await saveBotFile(
      tracking,
      source,
      drawnOn,
      KEY,
      file(),
      sheet.share,
      () => {},
      viewer,
      (text) => text,
    );
    expect(sent.map((command) => command.type)).toEqual(["readChatFile", "releaseFile"]);
    expect(sent[1]).toEqual({ type: "releaseFile", id: "transfer-1" });
    expect(sheet.offered).toEqual([]);
  });

  it("F-115: one gone between the parts of its file asks for no more of them and lets the transfer go", async () => {
    const { send, sent } = stubSend({
      status: "content",
      mimeType: "application/pdf",
      bytes: 3,
      transfer: { id: "transfer-2", chunks: 3, data: "AA==" },
    });
    const viewer = createViewer();
    const sheet = sheetThatCloses();
    const phases: BotFilePhase[] = [];
    const tracking = (async (command: BridgeCommand) => {
      const answer = await send(command);
      // The person goes Back while the second part is on its way.
      if (command.type === "readFileChunk") viewer.leave();
      return answer;
    }) as typeof send;
    await saveBotFile(
      tracking,
      source,
      drawnOn,
      KEY,
      file(),
      sheet.share,
      (p) => phases.push(p),
      viewer,
      (text) => text,
    );
    expect(sent.map((command) => command.type)).toEqual([
      "readChatFile",
      "readFileChunk",
      "releaseFile",
    ]);
    expect(sent.at(-1)).toEqual({ type: "releaseFile", id: "transfer-2" });
    expect(sheet.offered).toEqual([]);
    // Nothing is said for a row that has gone.
    expect(phases.at(-1)).toEqual({ status: "reading" });
  });

  it("F-115: the share step is handed the row itself, so it knows at once when the row has gone", async () => {
    const { send } = stubSend({
      status: "content",
      mimeType: "application/pdf",
      bytes: BYTES.length,
      transfer: { id: null, chunks: 1, data: toBase64(BYTES) },
    });
    const viewer = createViewer();
    let given: Viewer | null = null;
    const share: ShareFile = async (_name, _bytes, row) => {
      given = row;
      return "dismissed";
    };
    await saveBotFile(
      send,
      source,
      drawnOn,
      KEY,
      file(),
      share,
      () => {},
      viewer,
      (t) => t,
    );
    expect(given).toBe(viewer);
  });
});

describe("F-115: why a Save failed, on iPhone", () => {
  it("F-115: a gateway error that echoes this device's token is shown and read out with it scrubbed", async () => {
    const TOKEN = "device-token-0123456789";
    const connection = { gatewayId: "gateway-1", target: 1, connectedAt: 1 } as ConnectionState;
    const source = {
      getState: () => ({ connection }) as ClawtrateState,
      subscribe: () => () => {},
    };
    const send = (async (command: BridgeCommand) =>
      command.type === "readChatFile"
        ? { status: "failed", message: `The gateway didn't give this file: bad token ${TOKEN}` }
        : undefined) as <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;
    const phases: BotFilePhase[] = [];
    await saveBotFile(
      send,
      source,
      { gatewayId: "gateway-1", target: 1, connectedAt: 1 },
      KEY,
      file(),
      sheetThatCloses().share,
      (p) => phases.push(p),
      here(),
      (text) => text.replaceAll(TOKEN, "[hidden]"),
    );
    const last = phases.at(-1)!;
    expect(last).toEqual({
      status: "failed",
      message: "The gateway didn't give this file: bad token [hidden]",
      retryable: true,
    });
    expect(JSON.stringify(phases)).not.toContain(TOKEN);
    expect(botFileView(file(), last, true).note).not.toContain(TOKEN);
  });
});

describe("F-115: which read drew a task's history", () => {
  type Shape = Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">;
  function store(connection: Shape, items: TranscriptItem[]) {
    let state = { connection, transcripts: { [KEY]: { items } } } as unknown as ClawtrateState;
    const listeners = new Set<(s: ClawtrateState) => void>();
    return {
      getState: () => state,
      subscribe: (listener: (s: ClawtrateState) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      set(next: { connection?: Shape; items?: TranscriptItem[] }) {
        state = {
          connection: next.connection ?? state.connection,
          transcripts: { [KEY]: { items: next.items ?? state.transcripts[KEY]!.items } },
        } as unknown as ClawtrateState;
        for (const listener of listeners) listener(state);
      },
    };
  }

  it("F-115: a row keeps the stamp of the read that drew it across a reconnect, and takes the new one once history is read again", () => {
    const first: TranscriptItem[] = [];
    const before = { gatewayId: "gateway-1", target: 1, connectedAt: 100 };
    const source = store(before, first);
    const reads = historyStamps(source);
    expect(reads.of(first)).toEqual(shownStamp(before));
    const after = { gatewayId: "gateway-2", target: 2, connectedAt: 200 };
    source.set({ connection: after });
    // Not read again: still the first gateway's, which core then refuses.
    expect(reads.of(first)).toEqual(shownStamp(before));
    const again: TranscriptItem[] = [];
    source.set({ items: again });
    expect(reads.of(again)).toEqual(shownStamp(after));
    // History no read drew is stamped with no connection at all.
    expect(reads.of([]).target).toBe(-1);
    reads.stop();
  });
});

describe("F-115: the share step", () => {
  /**
   * A stand-in for the cache and the native sheet. Each sheet is held until `end` settles it,
   * unless `ends` settles every one at once; `cancel` before it settles presents nothing.
   */
  function fakeSystem(ends?: SheetEnd) {
    const log: string[] = [];
    const later: Array<() => void> = [];
    const folders = new Set<string>();
    const open = new Map<string, (end: SheetEnd) => void>();
    const cancelled = new Set<string>();
    let made = 0;
    let failRemoves = 0;
    const system: ShareSystem = {
      newName: () => `folder-${(made += 1)}`,
      list: () => [...folders],
      write: async (folder, name, bytes) => {
        folders.add(folder);
        log.push(`write ${folder}/${name} ${bytes.length}`);
        return `file:///cache/clawtrate-share/${folder}/${encodeURIComponent(name)}`;
      },
      remove: (folder) => {
        log.push(`remove ${folder}`);
        if (failRemoves > 0) {
          failRemoves -= 1;
          throw new Error("busy");
        }
        folders.delete(folder);
      },
      sheet: (id) =>
        new Promise((resolve) => {
          // The native side checks for a cancel just before it presents.
          if (cancelled.has(id)) return resolve({ end: "not-presented" });
          log.push(`sheet ${id}`);
          if (ends) return resolve(ends);
          open.set(id, resolve);
        }),
      cancel: (id) => {
        log.push(`cancel ${id}`);
        cancelled.add(id);
      },
      later: (work) => void later.push(work),
      photosOff: () => false,
    };
    return {
      system,
      log,
      folders,
      end: (id: string, end: SheetEnd) => {
        open.get(id)!(end);
        open.delete(id);
      },
      opened: (id: string) => open.has(id),
      runLater: () => later.splice(0).forEach((work) => work()),
      failNextRemove: () => void (failRemoves += 1),
      leftOver: (name: string) => folders.add(name),
    };
  }
  const saved: SheetEnd = { end: "completed", activityType: SAVE_TO_FILES };

  it("F-115: the file is written to a folder of its own under core's cleaned name, offered, and deleted once the sheet is done with", async () => {
    const { system, log, folders } = fakeSystem(saved);
    const { share } = createSharing(system);
    const name = `${"a".repeat(300)}.pdf`;
    expect(await share(name, BYTES, here())).toBe("saved");
    expect(log).toEqual([
      `write folder-1/${cleanFileName(name)} ${BYTES.length}`,
      "sheet folder-1",
      "remove folder-1",
    ]);
    expect(folders.size).toBe(0);
    expect(new TextEncoder().encode(cleanFileName(name)).length).toBeLessThanOrEqual(255);
    expect(cleanFileName(name).endsWith(".pdf")).toBe(true);
  });

  it("F-115: what an earlier run left is swept when the app starts and before each file, but never a folder in use", async () => {
    const fake = fakeSystem();
    const { share, sweep } = createSharing(fake.system);
    fake.leftOver("from-a-force-quit");
    sweep();
    expect(fake.folders.has("from-a-force-quit")).toBe(false);
    fake.leftOver("left-again");
    const first = share("a.pdf", BYTES, here());
    await until(() => fake.opened("folder-1"));
    expect(fake.folders.has("left-again")).toBe(false);
    // A sweep while the sheet is up spares the file iOS is offering.
    sweep();
    expect(fake.folders.has("folder-1")).toBe(true);
    fake.end("folder-1", { end: "dismissed", activityType: null });
    expect(await first).toBe("dismissed");
    expect(fake.folders.size).toBe(0);
  });

  it("F-115: a sweep tried again later, while another file is being shared, still spares that file", async () => {
    const fake = fakeSystem();
    const { share, sweep } = createSharing(fake.system);
    // The share starts first, so its own sweep has nothing to take.
    const sharing = share("a.pdf", BYTES, here());
    await until(() => fake.opened("folder-1"));
    // Then a sweep fails on what an earlier run left: only its delayed retry can delete it.
    fake.leftOver("stale");
    fake.failNextRemove();
    sweep();
    expect(fake.folders.has("stale")).toBe(true);
    fake.runLater();
    expect(fake.folders.has("stale")).toBe(false);
    expect(fake.folders.has("folder-1")).toBe(true);
    fake.end("folder-1", saved);
    expect(await sharing).toBe("saved");
  });

  it("F-115: a sheet slow to come on screen keeps its file, and says nothing has failed, until it settles", async () => {
    const fake = fakeSystem();
    const { share } = createSharing(fake.system);
    let outcome: string | null = null;
    const sharing = share("a.pdf", BYTES, here()).then(
      (end) => (outcome = end),
      (error: Error) => (outcome = error.message),
    );
    await until(() => fake.opened("folder-1"));
    // However long the present takes to attach, the file stays and nothing is said.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outcome).toBeNull();
    expect(fake.folders.has("folder-1")).toBe(true);
    expect(fake.log.some((line) => line.startsWith("remove"))).toBe(false);
    fake.end("folder-1", saved);
    await sharing;
    expect(outcome).toBe("saved");
    expect(fake.folders.size).toBe(0);
  });

  it("F-115: a second Save while a sheet is up is refused with words that say so, and the first file stays until its sheet is done", async () => {
    const fake = fakeSystem();
    const { share } = createSharing(fake.system);
    const first = share("a.pdf", BYTES, here());
    await until(() => fake.opened("folder-1"));
    await expect(share("b.pdf", BYTES, here())).rejects.toThrow(SHARE_WORDS.busy);
    expect(fake.folders.has("folder-1")).toBe(true);
    expect(fake.log.some((line) => line.startsWith("write folder-2"))).toBe(false);
    fake.end("folder-1", saved);
    expect(await first).toBe("saved");
    // Once it is done, the next Save goes ahead.
    const second = share("b.pdf", BYTES, here());
    await until(() => fake.opened("folder-2"));
    fake.end("folder-2", { end: "completed", activityType: "com.apple.UIKit.activity.AirDrop" });
    expect(await second).toBe("shared");
  });

  it("F-115: two Saves in a row, the second pressed before the first's file was written, never touch the first's file", async () => {
    const fake = fakeSystem();
    const { share } = createSharing(fake.system);
    const first = share("a.pdf", BYTES, here());
    const second = share("b.pdf", BYTES, here());
    await expect(second).rejects.toThrow(SHARE_WORDS.busy);
    await until(() => fake.opened("folder-1"));
    expect(fake.log.filter((line) => line.startsWith("remove"))).toEqual([]);
    fake.end("folder-1", saved);
    expect(await first).toBe("saved");
  });

  it("F-115: every way the sheet ends deletes the file: closed, an activity chosen and then cancelled, another activity, a failed activity, no screen to open on", async () => {
    for (const [end, outcome] of [
      [{ end: "dismissed", activityType: null }, "dismissed"],
      // Save to Files picked, then its picker cancelled.
      [{ end: "dismissed", activityType: SAVE_TO_FILES }, "dismissed"],
      [{ end: "completed", activityType: "com.apple.UIKit.activity.AirDrop" }, "shared"],
    ] as const) {
      const { system, log } = fakeSystem(end);
      expect(await createSharing(system).share("a.pdf", BYTES, here())).toBe(outcome);
      expect(log.at(-1)).toBe("remove folder-1");
    }
    for (const [end, words] of [
      [{ end: "failed", activityType: null }, SHARE_WORDS.activityFailed],
      [{ end: "no-screen" }, SHARE_WORDS.noSheet],
    ] as const) {
      const { system, log } = fakeSystem(end);
      await expect(createSharing(system).share("a.pdf", BYTES, here())).rejects.toThrow(words);
      expect(log.at(-1)).toBe("remove folder-1");
    }
  });

  it("#1936: a failed Save Image says when Photos access is off, or that the picture wasn't saved, and every other app keeps its words", async () => {
    const saveImage = "com.apple.UIKit.activity.SaveToCameraRoll";
    for (const [activityType, photosOff, words] of [
      // iOS has adding to Photos refused or restricted for the app.
      [saveImage, true, "Photos access is off for Clawtrate. Turn it on in Settings."],
      [saveImage, false, "The picture couldn't be saved to Photos."],
      [
        "com.apple.UIKit.activity.CopyToPasteboard",
        true,
        "The app you chose couldn't take the file.",
      ],
    ] as const) {
      const { system, log } = fakeSystem({ end: "failed", activityType });
      const sharing = createSharing({ ...system, photosOff: () => photosOff });
      await expect(sharing.share("a.png", BYTES, here())).rejects.toThrow(words);
      expect(log.at(-1)).toBe("remove folder-1");
    }
  });

  it("F-115: a row gone while its file was written opens no sheet, and the file is deleted", async () => {
    const fake = fakeSystem(saved);
    const viewer = createViewer();
    let asked = 0;
    const system: ShareSystem = {
      ...fake.system,
      // The person goes Back once the write has begun.
      write: async (folder, name, bytes) => {
        const uri = fake.system.write(folder, name, bytes);
        viewer.leave();
        return uri;
      },
      sheet: (id, uri) => {
        asked += 1;
        return fake.system.sheet(id, uri);
      },
    };
    expect(await createSharing(system).share("a.pdf", BYTES, viewer)).toBe("dismissed");
    // Stopped by the share step itself, after the write: the native side is never asked.
    expect(asked).toBe(0);
    expect(fake.log).not.toContain("cancel folder-1");
    expect(fake.log.at(-1)).toBe("remove folder-1");
    expect(fake.folders.size).toBe(0);
  });

  it("F-115: a row gone between the check and the native present is cancelled there: nothing is presented and the file is deleted", async () => {
    const fake = fakeSystem(saved);
    const viewer = createViewer();
    const system: ShareSystem = {
      ...fake.system,
      // The person goes Back just as the present is handed to the native side.
      sheet: (id, uri) => {
        viewer.leave();
        return fake.system.sheet(id, uri);
      },
    };
    expect(await createSharing(system).share("a.pdf", BYTES, viewer)).toBe("dismissed");
    expect(fake.log).toContain("cancel folder-1");
    expect(fake.log.some((line) => line.startsWith("sheet"))).toBe(false);
    expect(fake.log.at(-1)).toBe("remove folder-1");
  });

  it("F-115: a delete that fails is tried again later", async () => {
    const fake = fakeSystem(saved);
    const { share } = createSharing(fake.system);
    fake.failNextRemove();
    expect(await share("a.pdf", BYTES, here())).toBe("saved");
    expect(fake.folders.has("folder-1")).toBe(true);
    fake.runLater();
    expect(fake.folders.has("folder-1")).toBe(false);
  });

  it("F-115: a file that can't be written is said plainly, and its folder still goes", async () => {
    const fake = fakeSystem(saved);
    const failing: ShareSystem = {
      ...fake.system,
      write: async (folder) => {
        fake.folders.add(folder);
        throw new Error("ENOSPC");
      },
    };
    await expect(createSharing(failing).share("a.pdf", BYTES, here())).rejects.toThrow(
      SHARE_WORDS.notWritten,
    );
    expect(fake.folders.size).toBe(0);
  });
});
