// The gateway's list of the files a bot handed over in a task (F-635): what it
// asks, and every field of the answer read as untrusted text with a bound.

import { describe, expect, it } from "vitest";
import {
  handedFileEntry,
  handedFileList,
  listHandedFiles,
  MAX_FILE_NAME_BYTES,
  MAX_HANDED_FILES,
  type FileReaderContext,
} from "../src/index.ts";
import { utf8Length } from "../src/encoding.ts";

const entry = (seq: number, title: string, extra: Record<string, unknown> = {}) => ({
  id: `artifact_managed_media_${seq}-${title.replace(/\W/g, "")}`,
  type: "file",
  title,
  mimeType: "text/plain",
  sizeBytes: 42,
  sessionKey: "agent:otto:disk-space",
  runId: "run-1",
  messageSeq: seq,
  source: "session-transcript",
  download: { mode: "bytes" },
  ...extra,
});

describe("F-635: the gateway's list of a task's handed-over files", () => {
  it("F-635: asks only artifacts.list for the task's bot messages, a read a read-only connection can make", async () => {
    const asked: Array<[string, unknown]> = [];
    const ctx = {
      request: async (method: string, params: unknown) => {
        asked.push([method, params]);
        return { artifacts: [entry(3, "report.md"), entry(1, "notes.txt")] };
      },
      transfers: {} as never,
      owner: {},
      now: () => 0,
    } as unknown as FileReaderContext;
    const list = await listHandedFiles(ctx, "agent:otto:disk-space");
    expect(asked).toEqual([
      ["artifacts.list", { sessionKey: "agent:otto:disk-space", messageRole: "assistant" }],
    ]);
    expect(list.files.map((file) => file.name)).toEqual(["report.md", "notes.txt"]);
  });

  it("F-635: newest message first, each message's files in their order", () => {
    const list = handedFileList({
      artifacts: [entry(1, "a.txt"), entry(5, "b.txt"), entry(5, "c.txt"), entry(3, "d.txt")],
    });
    expect(list.files.map((file) => file.name)).toEqual(["b.txt", "c.txt", "d.txt", "a.txt"]);
    expect(list.total).toBe(4);
  });

  it("F-635: every field is untrusted: an id, kind, source, place, type or size that isn't one is left out or dropped", () => {
    expect(handedFileEntry(entry(1, "ok.txt"))).toMatchObject({ name: "ok.txt", seq: 1 });
    // Not a file this list opens.
    for (const bad of [
      { id: 7 },
      { id: "has space" },
      { id: "x".repeat(257) },
      { id: "preview_artifact_1" },
      { type: "image" },
      { type: "script" },
      { source: "session-transcript-preview" },
      { messageSeq: 0 },
      { messageSeq: 1.5 },
      { messageSeq: "3" },
    ])
      expect(handedFileEntry(entry(1, "x.txt", bad))).toBeNull();
    expect(handedFileEntry(null)).toBeNull();
    expect(handedFileEntry(["a"])).toBeNull();
    // A type or size that isn't one is dropped; the file stays.
    expect(handedFileEntry(entry(1, "x.txt", { mimeType: "<b>bold</b>" }))?.mimeType).toBeNull();
    expect(handedFileEntry(entry(1, "x.txt", { mimeType: "Text/Plain" }))?.mimeType).toBe(
      "text/plain",
    );
    expect(handedFileEntry(entry(1, "x.txt", { sizeBytes: -1 }))?.sizeBytes).toBeNull();
    expect(handedFileEntry(entry(1, "x.txt", { sizeBytes: "9" }))?.sizeBytes).toBeNull();
    // A name is the file's name alone, without folders or control characters, and bounded.
    expect(handedFileEntry(entry(1, "../../etc/pass\u0000wd"))?.name).toBe("passwd");
    expect(handedFileEntry(entry(1, "x", { title: 5 }))?.name).toBe("File");
    const long = handedFileEntry(
      entry(1, `${"a".repeat(2000)}.pdf`, { id: "artifact_long" }),
    )!.name;
    expect(utf8Length(long)).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(long.endsWith("….pdf")).toBe(true);
    // An answer that isn't a list lists nothing.
    expect(handedFileList("nope")).toEqual({ files: [], total: 0 });
    expect(handedFileList({ artifacts: "nope" })).toEqual({ files: [], total: 0 });
  });

  it("F-635: at most 200 files, the newest, with the count of all; and only what fits the viewer's channel", () => {
    const many = Array.from({ length: 340 }, (_, at) => entry(at + 1, `f${at + 1}.txt`));
    const list = handedFileList({ artifacts: many });
    expect(MAX_HANDED_FILES).toBe(200);
    expect(list.files).toHaveLength(200);
    expect(list.files[0]!.name).toBe("f340.txt");
    expect(list.total).toBe(340);
    const narrow = handedFileList({ artifacts: many }, 4_096 + 1_000);
    expect(narrow.files.length).toBeGreaterThan(0);
    expect(narrow.files.length).toBeLessThan(20);
    expect(narrow.total).toBe(340);
  });
});
