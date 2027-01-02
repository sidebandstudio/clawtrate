// "Sent in chat" in the Files tab (F-635): the files the bot handed over in this
// task, newest first, from the conversation the pane holds and, for its part not
// loaded, the gateway's list; each opens in the reader, Previous and Next follow
// the group, and nothing of another task or gateway is listed.

import {
  MAX_CHAT_FILE_BYTES,
  MAX_HANDED_FILES,
  type ChatFile,
  type ClawtrateBridge,
  type HandedFileList,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BotFiles, hostReadsSave } from "../src/BotFiles.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { markGone } from "../src/work/cited-place.ts";
import { compareChoices } from "../src/work/compare.ts";
import { filesToCompare } from "../src/work/FilesTab.tsx";
import { WorkLinksContext, type WorkLinks } from "../src/work/links.tsx";
import { noteRow, placeIn, placeOf, rowOf } from "../src/work/reader-steps.ts";
import { NO_FILTER, type LibraryFilter } from "../src/work/library.ts";
import {
  chatDocuments,
  deliveryParts,
  entryName,
  placedParts,
  isDocument,
  sentCut,
  sentEntries,
  sentList,
  sentPlace,
  sentRowKey,
  shownSent,
  type SentDocument,
  type SentEntry,
  type SentList,
} from "../src/work/sent-in-chat.ts";
import { SentInChat } from "../src/work/SentInChat.tsx";
import { listedHere, type Read } from "../src/work/useSentInChat.ts";

const KEY = "agent:otto:disk-space";
const NOW = Date.UTC(2026, 10, 30, 22, 0);
const file = (name: string, messageId: string, extra: Partial<ChatFile> = {}): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType: "text/plain",
  sizeBytes: 2_048,
  messageId,
  ...extra,
});
const item = (id: string, at: number, files: ChatFile[]): TranscriptItem => ({
  id,
  role: "assistant",
  timestamp: at,
  blocks: [],
  model: null,
  files,
});
const transcript = (items: TranscriptItem[], hasMore = false, key = KEY) =>
  ({ sessionKey: key, items, hasMore }) as unknown as Transcript;

const report = file("report.md", "m1");
const script = file("disk_sizes.py", "m2");
const missing = file("gps-track.bin", "m2", { artifactId: null, sizeBytes: null });
const huge = file("trail-photos.zip", "m3", { sizeBytes: MAX_CHAT_FILE_BYTES + 1 });
const memo = file("memo.txt", "m3");
const TASK = transcript([
  item("t1", NOW - 3_600_000, [report]),
  item("t2", NOW - 1_800_000, [script, missing]),
  item("t3", NOW - 60_000, [huge, memo]),
]);

const html = (list: SentList, rows = list.rows) =>
  renderToStaticMarkup(createElement(SentInChat, { list, rows, now: NOW, onOpen: () => {} }));

const gateway = (names: Array<[string, number]>, total = names.length): HandedFileList => ({
  files: names.map(([name, seq]) => ({
    artifactId: `artifact_managed_media_${name}`,
    name,
    mimeType: "text/plain",
    sizeBytes: 100,
    seq,
  })),
  total,
});

describe("F-635: the Files tab lists what the bot handed over in this task", () => {
  it("#1583: Compare offers older handovers once, with untimed choices last in the order Sent in chat gives", () => {
    const open = file("report.md", "latest", { artifactId: "latest" });
    const copy = file("report.md", "previous", { artifactId: "previous" });
    const chat = transcript(
      [item("previous", NOW - 1, [copy, memo]), item("latest", NOW, [open])],
      true,
    );
    const listed = gateway([
      ["memo.txt", 8],
      ["report.md", 7],
      ["zebra.txt", 6],
      ["table.csv", 5],
      ["apple.txt", 4],
    ]);
    const { rows } = sentList(chat, listed);
    const request = { taskKey: KEY, file: open };
    const choices = compareChoices(open.name, filesToCompare(chat, rows, request, "text"));
    expect(choices.named.map(({ file }) => file.artifactId)).toEqual([
      "previous",
      report.artifactId,
    ]);
    expect(choices.rest.map(({ file, sentAt }) => [file.name, sentAt])).toEqual([
      ["memo.txt", NOW - 1],
      ["zebra.txt", null],
      ["apple.txt", null],
    ]);
    expect(filesToCompare(chat, rows, { ...request, taskKey: "other" }, "text")).toEqual([]);
  });

  it("#1583: Compare excludes the open file after its message loads and skips files confirmed gone", () => {
    const other = file("report.md", "other", { artifactId: "other-report" });
    const opened = sentList(transcript([], true), gateway([["report.md", 1]])).rows[0]!.file;
    const gone = file("gone-report.txt", "gone");
    const chat = transcript([item("m1", NOW, [report, other, gone])]);
    markGone(gone);
    const choices = filesToCompare(
      chat,
      sentList(chat, null).rows,
      { taskKey: KEY, file: opened },
      "text",
    );
    expect(choices.map(({ file }) => file)).toEqual([other]);
  });

  it("#1583: Compare keeps loaded files beyond the Sent in chat limit", () => {
    const files = Array.from({ length: MAX_HANDED_FILES + 1 }, (_, at) =>
      file(`file-${at}.txt`, "many"),
    );
    const chat = transcript([item("many", NOW, files)], true);
    const { rows } = sentList(chat, null);
    const choices = filesToCompare(chat, rows, { taskKey: KEY, file: files[0]! }, "text");
    expect(choices.map(({ file }) => file)).toEqual(files.slice(1));
  });

  it("F-635: the group lists the task's handed-over files newest first, each message's files in order, with when they were sent", () => {
    const list = sentList(TASK, null);
    expect(list.rows.map((row) => row.file.name)).toEqual([
      "trail-photos.zip",
      "memo.txt",
      "disk_sizes.py",
      "gps-track.bin",
      "report.md",
    ]);
    expect(list.rows[1]!.sentAt).toBe(NOW - 60_000);
    const drawn = html(list);
    expect(drawn).toContain("<h3>Sent in chat</h3>");
    expect(drawn.indexOf("memo.txt")).toBeLessThan(drawn.indexOf("report.md"));
    // Its kind in words and its size, from the one decision of a file's kind (`kindOf`).
    expect(drawn).toContain("Markdown · 2 KB");
    expect(drawn).toContain("Code · 2 KB");
  });

  it("F-635: a task with none shows no group, no empty heading", () => {
    const none = sentList(transcript([item("t1", NOW, [])]), null);
    expect(none.rows).toEqual([]);
    expect(html(none)).toBe("");
    expect(sentList(undefined, null)).toEqual({ rows: [], total: 0 });
  });

  it("F-635: the conversation's older part, not loaded, comes from the gateway's list: older than the rest, with no time, still opening", () => {
    const held = transcript([item("t9", NOW, [memo])], true);
    const list = sentList(
      held,
      gateway([
        ["memo.txt", 40],
        ["old-plan.md", 12],
        ["older.txt", 3],
      ]),
    );
    expect(list.rows.map((row) => [row.file.name, row.sentAt, row.opens])).toEqual([
      ["memo.txt", NOW, true],
      ["old-plan.md", null, true],
      ["older.txt", null, true],
    ]);
    // No time is made up for them.
    expect(html(list)).not.toMatch(/old-plan\.md[^"]*, sent/);
    // With the whole conversation loaded, it holds every file itself and the list adds nothing.
    expect(
      sentList(transcript([item("t9", NOW, [memo])]), gateway([["old.md", 1]])).rows,
    ).toHaveLength(1);
  });

  it("F-635: a row's key is the file's own, for Back to come back to it", () => {
    expect(sentRowKey(report)).toBe("sent:id:artifact_managed_media_report.md");
    expect(sentRowKey(missing)).toBe("sent:m2:name:gps-track.bin");
    expect(html(sentList(TASK, null))).toContain(
      'data-row="sent:id:artifact_managed_media_report.md"',
    );
  });

  it("#1540: a listed file keeps its place by id when two messages send the same name", () => {
    const another = file("report.md", "later", { artifactId: "another-report" });
    const held = item("later", NOW, [another]);
    const listed = gateway([["report.md", 1]]);
    const opened = sentList(transcript([held], true), listed).rows[1]!.file;
    const loaded = sentList(transcript([item("m1", NOW - 1, [report]), held]), null);
    expect(sentPlace(loaded.rows, opened)?.previous?.file).toBe(another);
    expect(sentRowKey(opened)).toBe(sentRowKey(report));
    expect(sentRowKey(opened)).not.toBe(sentRowKey(another));
  });

  it("F-635: Next from the group opens the row below, the next older file; from the conversation, the one below in the conversation", () => {
    const list = sentList(TASK, null);
    const place = placeIn(list.rows, memo)!;
    expect(place.next?.file.name).toBe("disk_sizes.py");
    expect(place.previous).toBeNull();
    const fromChat = placeOf(TASK, { taskKey: KEY, file: memo })!;
    expect(fromChat.previous?.file.name).toBe("disk_sizes.py");
    expect(fromChat.next).toBeNull();
  });

  it("F-635: a file the gateway never handed over, or one over the size limit, is listed with its reason and not counted by Previous and Next", () => {
    const list = sentList(TASK, null);
    const drawn = html(list);
    expect(drawn).toContain(
      "The gateway didn&#x27;t hand this file over, so it can&#x27;t be saved.",
    );
    expect(drawn).toContain("Too large to save here: Clawtrate saves files up to");
    expect(list.rows.filter((row) => !row.opens).map((row) => row.file.name)).toEqual([
      "trail-photos.zip",
      "gps-track.bin",
    ]);
    // Three files open: report, script and memo; the others are passed by.
    const place = placeIn(list.rows, script)!;
    expect(place.count).toBe(3);
    expect(place.previous?.file.name).toBe("memo.txt");
    expect(place.next?.file.name).toBe("report.md");
    expect(placeOf(TASK, { taskKey: KEY, file: script })?.count).toBe(3);
  });

  it("F-635: another task's or another gateway's list is never used, and it is dropped on another gateway or connection", () => {
    // The pane's transcript of another task gives no rows (useSentInChat reads only the open task's).
    const read: Read = { taskKey: KEY, gatewayId: "gateway-a", target: 1, at: 5 };
    const list = gateway([["old.md", 1]]);
    expect(listedHere({ read, list }, read)).toBe(list);
    expect(listedHere({ read, list }, { ...read, taskKey: "agent:otto:other" })).toBeNull();
    expect(listedHere({ read, list }, { ...read, gatewayId: "gateway-b" })).toBeNull();
    expect(listedHere({ read, list }, { ...read, target: 2 })).toBeNull();
    expect(listedHere({ read, list }, { ...read, at: 6 })).toBeNull();
    expect(
      listedHere({ read: { ...read, gatewayId: null }, list }, { ...read, gatewayId: null }),
    ).toBeNull();
    expect(listedHere(null, read)).toBeNull();
  });

  it("F-635: at most 200 rows, and one line saying how many of how many", () => {
    expect(MAX_HANDED_FILES).toBe(200);
    const items = Array.from({ length: 250 }, (_, at) =>
      item(`t${at}`, NOW - (250 - at) * 1000, [file(`f${at}.txt`, `m${at}`)]),
    );
    const list = sentList(transcript(items), null);
    expect(list.rows).toHaveLength(200);
    expect(list.total).toBe(250);
    expect(list.rows[0]!.file.name).toBe("f249.txt");
    expect(sentCut(list)).toBe("The newest 200 of 250 files sent in chat are listed here.");
    expect(html(list)).toContain("The newest 200 of 250 files sent in chat are listed here.");
    expect(sentCut(sentList(TASK, null))).toBeNull();
  });

  it("#1540: loading more than the newest 200 files counts each file once, including new arrivals", () => {
    const files = Array.from({ length: 220 }, (_, at) => file(`note-${at}.txt`, `m${at}`));
    const items = files.map((each, at) => item(`t${at}`, NOW - 220 + at, [each]));
    const listed: HandedFileList = {
      files: files
        .slice(-MAX_HANDED_FILES)
        .reverse()
        .map((each, index) => ({
          ...each,
          artifactId: each.artifactId!,
          seq: 250 - index,
        })),
      total: 250,
    };
    const numbered = items.map((each, at) => ({ ...each, handedOrdinal: 31 + at }));
    for (const loaded of [items, numbered]) {
      const list = sentList(transcript(loaded, true), listed);
      expect(sentCut(list)).toBe("The newest 200 of 250 files sent in chat are listed here.");
    }
    const arrived = item("new", NOW, [memo]);
    for (const loaded of [[], items.slice(-3), items]) {
      const next = sentList(transcript([...loaded, arrived], true), listed);
      expect(next.rows[0]!.file).toBe(memo);
      expect(next.total).toBe(251);
    }
  });

  it("#1540: a file sent after Send now counts even when its turn puts it below a listed file", () => {
    const listed = gateway(
      Array.from({ length: MAX_HANDED_FILES }, (_, i) => [
        `note-${i}.txt`,
        i === 0 ? 252 : 250 - i,
      ]),
      250,
    );
    const empty = fromSnapshot({
      t: "task.snapshot",
      taskId: KEY,
      sequence: 0,
      task: null,
      messages: [],
      turns: [],
      items: [],
      requests: [],
      earlier: true,
    });
    const event = (sequence: number, kind: string, payload: Record<string, unknown>) => ({
      sequence,
      eventId: `e${sequence}`,
      commandId: `c${sequence}`,
      taskId: KEY,
      kind,
      occurredAt: NOW,
      payload: { messageId: `m${sequence}`, ordinal: 249 + sequence, ...payload },
    });
    // The second request ran first. Both replies have the same time.
    const first = listed.files[0]!;
    const held = applyEvents(empty, [
      event(1, "message.sent", { role: "person", startsTurn: "a" }),
      event(2, "message.sent", { role: "person", startsTurn: "b" }),
      event(3, "file.sent", {
        turnId: "b",
        file: { id: first.artifactId, name: first.name, type: "text/plain", size: 100 },
      }),
    ]);
    for (const [name, type] of [
      ["chart.png", "image/png"],
      ["notes.txt", "text/plain"],
    ]) {
      const arrived = applyEvents(held, [
        event(4, "file.sent", { turnId: "a", file: { id: "new", name, type, size: 100 } }),
      ]);
      const list = sentList(transcriptOf(KEY, arrived, NOW), listed);
      expect(list.rows.slice(0, 2).map((row) => row.file.name)).toEqual([first.name, name]);
      expect(list.total).toBe(251);
    }
  });

  it("F-635: a name that looks like markup is drawn as its text", () => {
    const sly = file('<img src=x onerror="alert(1)">.pdf', "m9");
    const drawn = html(sentList(transcript([item("t1", NOW, [sly])]), null));
    expect(drawn).not.toContain("<img");
    expect(drawn).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("on the engine, where the host saves a file by its ids, a file over 5 MB has no size line, and its row in the conversation offers Save", () => {
    // The desktop host on the engine, as the conversation's row reads it.
    const bridge = {
      getState: () => ({
        connection: { gatewayId: "engine-a", target: 1, connectedAt: 1, engine: true },
      }),
      saveHanded: async () => ({ status: "cancelled" }),
    } as unknown as ClawtrateBridge;
    const hostReads = hostReadsSave(bridge, true);
    expect(hostReads).toBe(true);
    const list = sentList(transcript([item("t3", NOW - 60_000, [huge])]), null);
    const onEngine = renderToStaticMarkup(
      createElement(SentInChat, { list, rows: list.rows, now: NOW, hostReads, onOpen: () => {} }),
    );
    expect(onEngine).not.toContain("Too large to save here");
    expect(onEngine).toContain("trail-photos.zip");
    const row = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(BotFiles, { taskKey: KEY, files: [huge] }),
      }),
    );
    expect(row).toContain('aria-label="Save trail-photos.zip"');
    // On a gateway the line is as it was.
    expect(html(list)).toContain("Too large to save here: Clawtrate saves files up to 5 MB.");
  });

  it("F-635: a picture is listed at its own sent time, as the same file each time, so Show in chat finds its row", () => {
    const picture = {
      artifactId: "artifact_managed_media_chart",
      alt: "chart.png",
      prompt: null,
      mimeType: "image/png",
      width: 640,
      height: 480,
      sizeBytes: 40_960,
      sentAt: NOW - 30_000,
    };
    const run = { ...item("t4", NOW - 600_000, []), pictures: [picture] };
    const first = sentList(transcript([run]), null).rows[0]!;
    expect(first.sentAt).toBe(NOW - 30_000);
    expect(first.file.name).toBe("chart.png");
    noteRow(first.file, "picture-r1");
    expect(rowOf(sentList(transcript([run]), null).rows[0]!.file)).toBe("picture-r1");
  });
});

describe("a document the bot sent in several formats, as the record says", () => {
  const doc = { id: "document-1", name: "Trail report" };
  const pdf = file("trail-report.pdf", "d1", { mimeType: "application/pdf", document: doc });
  const word = file("trail-report.docx", "d2", { mimeType: null, document: doc });
  const alike = file("trail-report.md", "d3");
  // One message per format, as the engine hands them: the PDF first.
  const SENT = transcript([
    item("a", NOW - 120_000, [pdf]),
    item("b", NOW - 110_000, [word]),
    item("c", NOW - 100_000, [alike]),
  ]);
  const entries = () => sentEntries(sentList(SENT, null).rows);
  const shape = (all: SentEntry[]) =>
    all.map((entry) =>
      isDocument(entry)
        ? { document: entry.name, formats: entry.shown.map((row) => row.file.name) }
        : entry.file.name,
    );

  it("groups only the files whose record names one document, in the order sent, at the newest's place", () => {
    expect(shape(entries())).toEqual([
      "trail-report.md",
      { document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] },
    ]);
    const [, grouped] = entries();
    expect((grouped as SentDocument).sentAt).toBe(NOW - 110_000);
  });

  it("groups nothing by a name: like names with no document, or a document named on one file alone, stay files", () => {
    const alone = file("notes.pdf", "e1", { document: { id: "document-2", name: "Notes" } });
    const plain = transcript([
      item("a", NOW - 3, [file("report.pdf", "e2")]),
      item("b", NOW - 2, [file("report.docx", "e3")]),
      item("c", NOW - 1, [alone]),
    ]);
    expect(shape(sentEntries(sentList(plain, null).rows))).toEqual([
      "notes.pdf",
      "report.docx",
      "report.pdf",
    ]);
  });

  it("keeps a document whole when one format is held and the other only listed, older", () => {
    const held = transcript([item("b", NOW - 110_000, [word])], true);
    const listed: HandedFileList = {
      files: [
        { ...gateway([["trail-report.docx", 2]]).files[0]!, artifactId: word.artifactId! },
        {
          ...gateway([["trail-report.pdf", 1]]).files[0]!,
          artifactId: pdf.artifactId!,
          document: doc,
        },
      ],
      total: 2,
    };
    expect(shape(sentEntries(sentList(held, listed).rows))).toEqual([
      { document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] },
    ]);
  });

  it("keeps a message's formats in their order when one message carries them", () => {
    const one = transcript([
      item(
        "a",
        NOW - 1,
        [pdf, word, alike].map((each) => ({ ...each, messageId: "m" })),
      ),
    ]);
    expect(shape(sentEntries(sentList(one, null).rows))).toEqual([
      { document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] },
      "trail-report.md",
    ]);
  });

  it("a kind filter keeps the document while a format matches, showing only those; search reads its name and each file's", () => {
    const by = (kind: LibraryFilter["kind"], query = "") =>
      shape(shownSent(entries(), { ...NO_FILTER, kind, query }));
    expect(by("pdf")).toEqual([{ document: "Trail report", formats: ["trail-report.pdf"] }]);
    expect(by("word")).toEqual([{ document: "Trail report", formats: ["trail-report.docx"] }]);
    expect(by("markdown")).toEqual(["trail-report.md"]);
    expect(by("all", "TRAIL REPORT")).toEqual([
      { document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] },
    ]);
    expect(by("all", "report.docx")).toEqual([
      { document: "Trail report", formats: ["trail-report.docx"] },
    ]);
    expect(by("all", ".md")).toEqual(["trail-report.md"]);
  });

  it("#9390: search finds a name whose accents stand apart from their letters, as a Mac saves one", () => {
    const resume = { ...pdf, name: "Résumé.pdf".normalize("NFD") };
    const rows = sentEntries(sentList(transcript([item("a", NOW - 1, [resume])]), null).rows);
    expect(shownSent(rows, { ...NO_FILTER, query: "résumé".normalize("NFC") })).toHaveLength(1);
  });

  it("orders by the document's name with the name order", () => {
    const sorted = shownSent(entries(), { ...NO_FILTER, sort: "name" });
    expect(sorted.map(entryName)).toEqual(["Trail report", "trail-report.md"]);
  });

  it("draws one row: the cover kept from the keyboard, the name, a chip per format and one pin", () => {
    const list = sentList(SENT, null);
    const markup = renderToStaticMarkup(
      createElement(SentInChat, {
        list,
        rows: entries(),
        now: NOW,
        onOpen: () => {},
        pinFor: (entry) => ({
          key: isDocument(entry) ? "doc" : "file",
          pinned: false,
          onPin: () => {},
        }),
      }),
    );
    const row = markup.slice(markup.indexOf('data-document="document-1"'));
    expect(row).toContain(
      'class="file-jacket" tabindex="-1" aria-label="Preview trail-report.pdf"',
    );
    const order = [
      ">Trail report</button>",
      'aria-label="Open trail-report.pdf"',
      'aria-label="Open trail-report.docx"',
      'aria-label="Pin Trail report"',
    ].map((part) => row.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup.match(/class="icon-button file-pin"/g)).toHaveLength(2);
  });

  it("draws a document sent before today compactly: its name, a chip per format and one pin, never one file alone", () => {
    const old = transcript([
      item("a", NOW - 3 * 86_400_000, [pdf]),
      item("b", NOW - 3 * 86_400_000 + 1, [word]),
      item("c", NOW - 60_000, [alike]),
    ]);
    const list = sentList(old, null);
    const markup = renderToStaticMarkup(
      createElement(SentInChat, {
        list,
        rows: sentEntries(list.rows),
        now: NOW,
        onOpen: () => {},
        grouped: true,
        earlierOpen: true,
        pinFor: () => ({ key: "doc", pinned: true, onPin: () => {} }),
      }),
    );
    expect(markup).not.toContain("file-jacket");
    expect(markup).toContain('data-compact="true"');
    expect(markup).toContain(">Trail report</button>");
    expect(markup).toContain('aria-label="Open trail-report.pdf"');
    expect(markup).toContain('aria-label="Open trail-report.docx"');
    expect(markup.match(/aria-label="Unpin Trail report"/g)).toHaveLength(1);
    // The Word chip carries Word's mark, as the conversation's card does.
    expect(markup).toContain('data-kind="word"');
    expect(markup).toContain("1 earlier file");
  });

  describe("in the conversation, one message's formats are one card", () => {
    const parts = (files: ChatFile[]) =>
      deliveryParts(files).map((part) =>
        "document" in part
          ? { document: part.document.name, formats: part.files.map((each) => each.name) }
          : part.file.name,
      );
    const rota = file("crew-rota.docx", "m");
    const inOne = [pdf, rota, word].map((each) => ({ ...each, messageId: "m" }));

    it("groups by the record's document only, at the first format's place, in the order sent", () => {
      expect(parts(inOne)).toEqual([
        { document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] },
        "crew-rota.docx",
      ]);
    });

    it("leaves a document named on one file alone, and like names with no document, as files", () => {
      expect(parts([pdf, alike])).toEqual(["trail-report.pdf", "trail-report.md"]);
      expect(parts([file("report.pdf", "m"), file("report.docx", "m")])).toEqual([
        "report.pdf",
        "report.docx",
      ]);
    });

    const draw = (files: ChatFile[], links: WorkLinks | null) =>
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: {
            getState: () => ({ connection: { gatewayId: "engine-a", target: 1, engine: true } }),
          } as unknown as ClawtrateBridge,
          children: createElement(WorkLinksContext.Provider, {
            value: links,
            children: createElement(BotFiles, { taskKey: KEY, files }),
          }),
        }),
      );

    it("draws the cover kept from the keyboard, the name, a chip per format with its size, and the chevron; no Save", () => {
      const markup = draw(inOne, { openArtifact: () => {} } as unknown as WorkLinks);
      const card = markup.slice(
        markup.indexOf('data-testid="bot-document"'),
        markup.indexOf('data-testid="bot-file"'),
      );
      const order = [
        'tabindex="-1" aria-label="Preview Trail report"',
        ">Trail report</button>",
        'aria-label="Preview trail-report.pdf from chat" title="2 KB"',
        'aria-label="Preview trail-report.docx from chat" title="2 KB"',
        'aria-label="Open Trail report in the panel"',
      ].map((part) => card.indexOf(part));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(card).toContain('data-kind="word"');
      expect(card).not.toContain("Save");
      // The file of no document keeps its own card, Save included.
      expect(markup.match(/data-testid="bot-file"/g)).toHaveLength(1);
      expect(markup).toContain('aria-label="Save crew-rota.docx"');
    });

    describe("across a turn's messages, as the engine hands each format over", () => {
      // One message a format, as the engine keeps each `send_file`, in one turn.
      const sent = (id: string, run: string | undefined, files: ChatFile[]): TranscriptItem => ({
        ...item(id, NOW, files),
        ...(run !== undefined && { runId: run }),
      });
      const drawn = (items: TranscriptItem[]) => {
        const documents = chatDocuments(items);
        return items.map((each) =>
          placedParts(each.files ?? [], documents).map((part) =>
            "document" in part
              ? { document: part.document.name, formats: part.files.map((one) => one.name) }
              : part.file.name,
          ),
        );
      };

      it("draws the card where the first format came, with every format; the later message draws none", () => {
        expect(
          drawn([sent("a", "t1", [pdf]), sent("b", "t1", [rota]), sent("c", "t1", [word])]),
        ).toEqual([
          [{ document: "Trail report", formats: ["trail-report.pdf", "trail-report.docx"] }],
          ["crew-rota.docx"],
          [],
        ]);
      });

      it("never joins another turn's formats, nor another message's with no turn", () => {
        expect(drawn([sent("a", "t1", [pdf]), sent("b", "t2", [word])])).toEqual([
          ["trail-report.pdf"],
          ["trail-report.docx"],
        ]);
        expect(drawn([sent("a", undefined, [pdf]), sent("b", undefined, [word])])).toEqual([
          ["trail-report.pdf"],
          ["trail-report.docx"],
        ]);
      });

      it("shows the formats loaded; one on an earlier page joins once it loads, the card moving to it", () => {
        const later = sent("b", "t1", [word]);
        expect(drawn([later])).toEqual([["trail-report.docx"]]);
        const third = file("trail-report.odt", "d4", { document: doc });
        expect(drawn([later, sent("c", "t1", [third])])).toEqual([
          [{ document: "Trail report", formats: ["trail-report.docx", "trail-report.odt"] }],
          [],
        ]);
        expect(drawn([sent("a", "t1", [pdf]), later, sent("c", "t1", [third])])).toEqual([
          [
            {
              document: "Trail report",
              formats: ["trail-report.pdf", "trail-report.docx", "trail-report.odt"],
            },
          ],
          [],
          [],
        ]);
      });
    });

    it("with no Work pane to open them in, each format keeps its own card and Save", () => {
      const markup = draw(inOne, null);
      expect(markup).not.toContain("bot-document");
      expect(markup.match(/data-testid="bot-file"/g)).toHaveLength(3);
    });
  });
});
