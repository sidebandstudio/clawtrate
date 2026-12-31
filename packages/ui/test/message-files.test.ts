// The files a person sees as one message, and saving them from its menu (#4313): which of a
// conversation's files each menu saves, what it says, and how a save of several ended.

import type {
  ChatFile,
  ChatPicture,
  ClawtrateBridge,
  HandedFilesSaveResult,
  TranscriptItem,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filesNow,
  messageFiles,
  savedFilesWords,
  saveFilesWord,
  saveMessageFiles,
  type DrawnConversation,
} from "../src/message-files.ts";
import { failVersion, goneVersion, startVersion } from "../src/work/page-edits.ts";
import { chatDocuments } from "../src/work/sent-in-chat.ts";

const file = (id: string, more: Partial<ChatFile> = {}): ChatFile => ({
  artifactId: id,
  name: `${id}.pdf`,
  mimeType: "application/pdf",
  sizeBytes: 10,
  messageId: `m-${id}`,
  ...more,
});
/** A message of the bot's as the engine's record folds it: its words, and one file at most. */
const said = (id: string, text: string, more: Partial<TranscriptItem> = {}): TranscriptItem => ({
  id,
  role: "assistant",
  timestamp: 1,
  blocks: [{ kind: "text", text, messageId: id }],
  model: null,
  messageId: id,
  runId: "turn-1",
  ...more,
});
const handed = (name: string, text = "", more: Partial<TranscriptItem> = {}) =>
  said(`m-${name}`, text, { files: [file(name)], ...more });
const asked = (id: string): TranscriptItem => ({ ...said(id, "Send it."), role: "user" });

const read = (items: TranscriptItem[], more: Partial<DrawnConversation> = {}) =>
  messageFiles(items, {
    documents: chatDocuments(items),
    hidden: new Set(),
    restarts: new Set(),
    ...more,
  }).map(({ key, alone, files }) => ({ key, alone, files: files.map((each) => each.artifactId) }));

describe("the files of one message", () => {
  it("#4313: a reply holds its own file and those handed over under it in its turn", () => {
    expect(read([asked("u"), handed("a", "Here."), handed("b"), handed("c")])).toEqual([
      { key: "m-a", alone: false, files: ["a", "b", "c"] },
    ]);
    // Its words first, each linked file a message after them.
    expect(read([said("words", "All three."), handed("a"), handed("b")])).toEqual([
      { key: "words", alone: false, files: ["a", "b"] },
    ]);
  });

  it("#4313: a turn's next words begin another message, and its next turn another still", () => {
    const next = { runId: "turn-2" };
    expect(
      read([handed("a", "First."), handed("b", "Second."), handed("c"), handed("d", "", next)]),
    ).toEqual([
      { key: "m-a", alone: false, files: ["a"] },
      { key: "m-b", alone: false, files: ["b", "c"] },
      { key: "m-d", alone: true, files: ["d"] },
    ]);
    expect(read([handed("a"), asked("u"), handed("b")])).toEqual([
      { key: "m-a", alone: true, files: ["a"] },
      { key: "m-b", alone: true, files: ["b"] },
    ]);
  });

  it("#4313: files with no words above them are one message of their own, before the words under them", () => {
    expect(read([handed("a"), handed("b"), said("words", "Done."), handed("c")])).toEqual([
      { key: "m-a", alone: true, files: ["a", "b"] },
      { key: "words", alone: false, files: ["c"] },
    ]);
  });

  it("#4313: a picture counts, one the bot only looked at and one never kept do not", () => {
    const picture = (id: string, more: Partial<ChatPicture> = {}): ChatPicture => ({
      artifactId: id,
      alt: `${id}.png`,
      prompt: null,
      mimeType: "image/png",
      width: null,
      height: null,
      sizeBytes: 5,
      ...more,
    });
    expect(
      read([
        said("words", "Here.", {
          pictures: [picture("p"), picture("looked", { lookedAt: true })],
          files: [file("a"), { ...file("lost"), artifactId: null }],
        }),
      ]),
    ).toEqual([{ key: "words", alone: false, files: ["p", "a"] }]);
    expect(
      read([said("words", "Here.", { files: [{ ...file("lost"), artifactId: null }] })]),
    ).toEqual([]);
  });

  it("#4313: a document in several formats counts each format, where its card is", () => {
    const document = { id: "doc", name: "Plan" };
    const format = (id: string, text = "") =>
      said(`m-${id}`, text, { files: [file(id, { document })] });
    expect(read([format("pdf", "Here."), handed("a"), format("word", "And in Word.")])).toEqual([
      { key: "m-pdf", alone: false, files: ["pdf", "word", "a"] },
    ]);
    // With nowhere to open them each is its own card, where it came.
    expect(
      read([format("pdf", "Here."), format("word", "And in Word.")], { documents: null }),
    ).toEqual([
      { key: "m-pdf", alone: false, files: ["pdf"] },
      { key: "m-word", alone: false, files: ["word"] },
    ]);
  });

  it("#4313: what isn't drawn has no part, and a turn's new attempt begins another message", () => {
    const items = [said("words", "Here."), said("note", "On it."), handed("a"), handed("b")];
    expect(read(items, { hidden: new Set(["note", "m-a"]) })).toEqual([
      { key: "words", alone: false, files: ["b"] },
    ]);
    expect(read(items, { restarts: new Set(["m-a"]) })).toEqual([
      { key: "m-a", alone: true, files: ["a", "b"] },
    ]);
  });

  it("#4313: a page counts once, where it is drawn, and is saved as the version drawn", () => {
    const page = (id: string, updates?: string) =>
      said(`m-${id}`, "Here.", {
        files: [
          file(id, { mimeType: "application/vnd.clawtrate.page", ...(updates && { updates }) }),
        ],
      });
    const items = [page("one"), asked("u"), page("two", "one")];
    expect(read(items)).toEqual([{ key: "m-one", alone: false, files: ["one"] }]);
    const [message] = messageFiles(items, {
      documents: null,
      hidden: new Set(),
      restarts: new Set(),
    });
    const saved = () => filesNow(message!.files, items).map((each) => each.artifactId);
    expect(saved()).toEqual(["two"]);
    // The engine no longer has the latest: the one before it is drawn, and saved.
    goneVersion("two");
    expect(saved()).toEqual(["one"]);
    goneVersion("two", false);
    expect(saved()).toEqual(["two"]);
  });
});

describe("saving a message's files", () => {
  const SHOWN = { gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const three = [file("plan"), file("notes"), file("costs")];
  /** The Mac app's host: its save of several answers `result`; what it was given is kept. */
  function mac(result: HandedFilesSaveResult | Error) {
    const given: unknown[] = [];
    const answer = (what: unknown) => async (request: unknown) => {
      given.push(request);
      if (what instanceof Error) throw what;
      return what;
    };
    const bridge = {
      save: async () => ({ status: "cancelled" }),
      saveHanded: answer({ status: "saved", name: "plan 2.pdf" }),
      saveHandedFiles: answer(result),
    } as unknown as ClawtrateBridge;
    return { bridge, given };
  }
  /** How it ended, in words. */
  const ends = async (...given: Parameters<typeof saveMessageFiles>) =>
    (await saveMessageFiles(...given))?.words ?? null;
  const saved = (name: string) => ({ status: "saved" as const, name });
  const failed = { status: "failed" as const, message: "There isn't enough room on the disk." };
  afterEach(() => vi.unstubAllGlobals());

  it("#7133: Save file and saving several keep the last page that worked when a revision fails", async () => {
    const page = (id: string, updates?: string) =>
      file(id, { mimeType: "application/vnd.clawtrate.page", ...(updates && { updates }) });
    const first = page("first");
    const items = [
      said("m-first", "Here.", { files: [first] }),
      said("m-middle", "Changed.", { files: [page("middle", "first")] }),
      said("m-last", "Again.", { files: [page("last", "middle")] }),
    ];
    startVersion("first");
    // Both revisions came while the chat was closed. The middle one never started.
    failVersion("last");
    const { bridge, given } = mac({ status: "done", files: [saved("first"), saved("notes")] });
    await saveMessageFiles(bridge, "task-1", filesNow([first], items), SHOWN);
    await saveMessageFiles(bridge, "task-1", filesNow([first, file("notes")], items), SHOWN);
    expect(given).toMatchObject([{ fileId: "first" }, { fileIds: ["first", "notes"] }]);
  });

  it("#4313: the menu's words, for one file and for several", () => {
    expect(saveFilesWord(1)).toBe("Save file");
    expect(saveFilesWord(10)).toBe("Save 10 files");
  });

  it("#4313: how a save of several ended is said file by file", () => {
    expect(savedFilesWords(3, [], "Saved")).toBe("Saved 3 files");
    const not = (name: string, why = "The disk is full.") => ({ name, why });
    expect(savedFilesWords(3, [not("plan.pdf")], "Saved")).toBe(
      "Saved 2 of 3 files. Couldn't save plan.pdf. The disk is full.",
    );
    expect(
      savedFilesWords(
        5,
        ["plan.pdf", "a", "b"].map((name) => not(name)),
        "Saved",
      ),
    ).toBe("Saved 2 of 5 files. Couldn't save plan.pdf and 2 more. The disk is full.");
    expect(savedFilesWords(2, [not("a"), not("b")], "Saved")).toBe(
      "Couldn't save a and 1 more. The disk is full.",
    );
    // One reason isn't said for a file that has another.
    expect(savedFilesWords(3, [not("a"), not("b", "It didn't load.")], "Saved")).toBe(
      "Saved 1 of 3 files. Couldn't save a and 1 more. Save them one at a time to see why.",
    );
    expect(savedFilesWords(3, [], "Downloaded")).toBe("Downloaded 3 files");
  });

  it("#4313: several go to the host in one call by their ids alone, with no name", async () => {
    const { bridge, given } = mac({
      status: "done",
      files: [saved("plan.pdf"), failed, saved("costs.pdf")],
    });
    expect(await ends(bridge, "task-1", three, SHOWN)).toBe(
      "Saved 2 of 3 files. Couldn't save notes.pdf. There isn't enough room on the disk.",
    );
    expect(given).toEqual([
      {
        taskId: "task-1",
        fileIds: ["plan", "notes", "costs"],
        stamp: { gatewayId: "engine-a", target: 1 },
      },
    ]);
  });

  it("#4313: a closed picker says nothing, a save still running says so, a refused one that none was saved", async () => {
    const ended = (result: HandedFilesSaveResult | Error) =>
      ends(mac(result).bridge, "task-1", three, SHOWN);
    expect(await ended({ status: "cancelled" })).toBeNull();
    expect(await ended({ status: "busy", message: "This file is already being saved." })).toBe(
      "This file is already being saved.",
    );
    expect(await ended(new Error("EACCES: /Volumes/Away"))).toBe(
      "Couldn't save the files. Try again.",
    );
  });

  it("#7129: the message menu distinguishes an identical copy from a different file", async () => {
    const save = (target: "saved-anyway" | "unchanged" | "unknown") => {
      const { bridge } = mac({ status: "cancelled" });
      return ends(
        {
          ...bridge,
          saveHanded: async () => ({ status: "failed", message: "The file changed.", target }),
        },
        "task-1",
        three.slice(0, 1),
        SHOWN,
      );
    };
    expect(await save("saved-anyway")).toBe("The file already there has the same contents.");
    expect(await save("unchanged")).toBe(
      "Couldn't save plan.pdf. The file changed. The file that was there is unchanged.",
    );
    expect(await save("unknown")).toBe(
      "Couldn't save plan.pdf. The file changed. The file there may be incomplete.",
    );
  });

  it("#4313: one file is saved as its row saves it, under the name it took", async () => {
    const { bridge, given } = mac({ status: "cancelled" });
    expect(await ends(bridge, "task-1", three.slice(0, 1), SHOWN)).toBe("Saved plan 2.pdf");
    expect(given).toEqual([
      {
        taskId: "task-1",
        fileId: "plan",
        name: "plan.pdf",
        stamp: { gatewayId: "engine-a", target: 1 },
      },
    ]);
  });

  it("#4313: in a browser each file is a download of its own, and one that can't be read is named", async () => {
    const downloads: string[] = [];
    vi.stubGlobal("document", {
      body: { appendChild: () => {} },
      createElement: () => ({
        download: "",
        style: {},
        click() {
          downloads.push(this.download);
        },
        remove: () => {},
      }),
    });
    vi.stubGlobal(
      "URL",
      Object.assign(class {}, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }),
    );
    const browser = (missing: string | null) =>
      ({
        invoke: async ({ artifactId }: { artifactId: string }) =>
          artifactId === missing
            ? { status: "failed", message: "The file didn't load." }
            : {
                status: "content",
                mimeType: "application/pdf",
                bytes: 2,
                transfer: { id: null, chunks: 1, data: "aGk=" },
              },
        send: async () => {},
      }) as unknown as ClawtrateBridge;
    expect(await ends(browser(null), "task-1", three, SHOWN)).toBe("Downloaded 3 files");
    expect(downloads).toEqual(["plan.pdf", "notes.pdf", "costs.pdf"]);
    expect(await ends(browser("notes"), "task-1", three, SHOWN)).toBe(
      "Downloaded 2 of 3 files. Couldn't save notes.pdf. The file didn't load.",
    );
    expect(await ends(browser("plan"), "task-1", three.slice(0, 1), SHOWN)).toBe(
      "Couldn't save plan.pdf. The file didn't load.",
    );
  });
});
