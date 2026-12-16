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
import { BotFiles, hostReadsSave } from "../src/BotFiles.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { noteRow, placeIn, placeOf, rowOf } from "../src/work/reader-steps.ts";
import { sentCut, sentList, sentRowKey, type SentList } from "../src/work/sent-in-chat.ts";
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
    expect(sentRowKey(report)).toBe("sent:m1:artifact_managed_media_report.md");
    expect(sentRowKey(missing)).toBe("sent:m2:name:gps-track.bin");
    expect(html(sentList(TASK, null))).toContain(
      'data-row="sent:m1:artifact_managed_media_report.md"',
    );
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
