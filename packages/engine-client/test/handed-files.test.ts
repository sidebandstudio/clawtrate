// The files a bot hands over in a task, against a real engine in this process: its scripted agent's
// turn waits while the test calls the engine's `send_file` tool as that turn, then the client folds
// them, reads them back and lists them for "Sent in chat", as a gateway's are.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  chatDocument,
  DOCUMENT_ID_CHARS,
  MAX_DOCUMENT_NAME_CHARS,
  fromBase64,
  CHANGED_WHILE_CHOOSING,
  type ChatFile,
  type ChatPicture,
  type FileTransferStart,
} from "@clawtrate/core";
import type { HandedFile, Message } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import type { EngineClient } from "../src/client.ts";
import { HANDED_COMMANDS, handedForSave } from "../src/commands/handed.ts";
import { EngineRefusal } from "../src/requests.ts";
import type { Viewer } from "../src/session.ts";
import { bigPicture } from "../../core/test/big-picture-fixture.ts";
import { isHandedPicture } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { entryName, sentEntries, sentList } from "../../ui/src/work/sent-in-chat.ts";

/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const TEXT = Buffer.from("Beds: tomatoes, beans.\n");
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>',
);

/**
 * A task whose bot hands over `files` (paths in its folder) in its first turn, then finishes; with
 * `page`, a task opened holds only its newest `page` messages; `documents` names the document a
 * path is a format of.
 */
async function handedOver(
  files: Record<string, Buffer>,
  page?: number,
  documents: Record<string, string> = {},
) {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const { address, agent } = await engine([[{ type: "pause", ms: 1 }]], {
    agent: { clock: { sleep: () => waiting } },
  });
  const me = await peer(address, {
    ...(page === undefined
      ? {}
      : {
          rewrite: (frame: Record<string, unknown>) => {
            if (frame.t === "follow" && frame.stream === "task") frame.limit = page;
          },
        }),
  });
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Report" });
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "Make it", mode: "auto", attachmentIds: [] });
  const opened = await vi.waitFor(() => {
    const session = agent.opened.at(-1);
    if (session?.toolServer === undefined) throw new Error("no turn yet");
    return { cwd: session.cwd, ...session.toolServer };
  });
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(opened.cwd, path)), { recursive: true });
    writeFileSync(join(opened.cwd, path), bytes);
    // The turn's own call of the tool, as its agent makes it.
    const answer = await fetch(opened.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opened.bearerToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "send_file",
          arguments: { path, ...(documents[path] && { document: documents[path] }) },
        },
      }),
    });
    const { result } = (await answer.json()) as { result: { isError?: boolean } };
    expect(result.isError, path).not.toBe(true);
  }
  release();
  const count = Object.keys(files).length;
  await until(me.client, (state) => {
    const items = state.transcripts[key]?.items ?? [];
    const handed = items.flatMap((item) => [...(item.pictures ?? []), ...(item.files ?? [])]);
    return handed.length === count;
  });
  return { me, key };
}

const items = (me: Peer, key: string) => me.client.state.transcripts[key]?.items ?? [];
const pictures = (me: Peer, key: string): ChatPicture[] =>
  items(me, key).flatMap((item) => item.pictures ?? []);
const files = (me: Peer, key: string): ChatFile[] =>
  items(me, key).flatMap((item) => item.files ?? []);
const bytesOf = (transfer: FileTransferStart) => Buffer.from(fromBase64(transfer.data)!);
const fileReads = (me: Peer) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "task.file");

describe("a file a bot hands over, on the engine", () => {
  it("folds a picture into its message and reads back the same bytes", async () => {
    const { me, key } = await handedOver({ "out/chart.png": PNG });
    expect(pictures(me, key)).toEqual([
      expect.objectContaining({ alt: "chart.png", mimeType: "image/png", sizeBytes: PNG.length }),
    ]);
    expect(files(me, key)).toEqual([]);
    const [picture] = pictures(me, key);
    const read = await me.apply({
      type: "readChatPicture",
      key,
      artifactId: picture!.artifactId,
      stamp: stamp(me.client),
    });
    expect(read).toMatchObject({ status: "content", kind: "image", mimeType: "image/png" });
    if (read.status !== "content") throw new Error(read.status);
    expect(bytesOf(read.transfer)).toEqual(PNG);
  });

  it("folds a text file into a file of its message and reads back the same bytes", async () => {
    const { me, key } = await handedOver({ "notes.txt": TEXT });
    expect(files(me, key)).toEqual([
      expect.objectContaining({
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: TEXT.length,
      }),
    ]);
    const [file] = files(me, key);
    const read = await me.apply({
      type: "readChatFile",
      key,
      artifactId: file!.artifactId!,
      stamp: stamp(me.client),
    });
    expect(read).toMatchObject({ status: "content", mimeType: "text/plain", bytes: TEXT.length });
    if (read.status !== "content") throw new Error("not read");
    expect(bytesOf(read.transfer)).toEqual(TEXT);
  });

  it("folds the document a bot named into each of its formats' files, and none into another", async () => {
    const { me, key } = await handedOver(
      { "report.pdf": Buffer.from("%PDF-1.4"), "report.md": TEXT, "rota.md": TEXT },
      undefined,
      { "report.pdf": "Trail report", "report.md": "Trail report" },
    );
    const [pdf, md, rota] = files(me, key);
    expect(pdf!.document).toEqual({ id: expect.any(String), name: "Trail report" });
    expect(md!.document).toEqual(pdf!.document);
    expect(rota).not.toHaveProperty("document");
  });

  it("F-635: Sent in chat lists pictures and other files newest first, with SVG kept as text", async () => {
    const { me, key } = await handedOver({
      "chart.png": PNG,
      "notes.txt": TEXT,
      "plan.svg": SVG,
    });
    expect(pictures(me, key).map((picture) => picture.alt)).toEqual(["chart.png"]);
    expect(files(me, key).map((file) => [file.name, file.mimeType])).toEqual([
      ["notes.txt", "text/plain"],
      ["plan.svg", "text/plain"],
    ]);
    const svg = files(me, key)[1]!;
    const asPicture = await me.apply({
      type: "readChatPicture",
      key,
      artifactId: svg.artifactId!,
      stamp: stamp(me.client),
    });
    expect(asPicture.status).toBe("failed");
    const listed = await me.apply({ type: "listHandedFiles", key, stamp: stamp(me.client) });
    expect(listed.total).toBe(3);
    expect(listed.files.map((entry) => [entry.name, entry.artifactId])).toEqual([
      ["plan.svg", svg.artifactId],
      ["notes.txt", files(me, key)[0]!.artifactId],
      ["chart.png", pictures(me, key)[0]!.artifactId],
    ]);
  });

  it("refuses a read held to an earlier engine, and reads nothing", async () => {
    const { me, key } = await handedOver({ "notes.txt": TEXT, "chart.png": PNG });
    const earlier = { ...stamp(me.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    const before = fileReads(me).length;
    const [file] = files(me, key);
    const [picture] = pictures(me, key);
    await expect(
      me.apply({ type: "readChatFile", key, artifactId: file!.artifactId!, stamp: earlier }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await expect(
      me.apply({ type: "readChatPicture", key, artifactId: picture!.artifactId, stamp: earlier }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await expect(me.apply({ type: "listHandedFiles", key, stamp: earlier })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(fileReads(me).length).toBe(before);
  });

  it("reads no picture without the stamp of the engine it was drawn from", async () => {
    const { me, key } = await handedOver({ "chart.png": PNG });
    const before = fileReads(me).length;
    const [picture] = pictures(me, key);
    const read = await me.apply({ type: "readChatPicture", key, artifactId: picture!.artifactId });
    expect(read.status).toBe("failed");
    expect(fileReads(me).length).toBe(before);
  });

  it("refuses a picture drawn on one engine once the client is on another, and reads nothing", async () => {
    const { me, key } = await handedOver({ "chart.png": PNG });
    const drawn = stamp(me.client);
    const [picture] = pictures(me, key);
    const second = await engine([]);
    void me.client.connect({ url: second.address });
    await until(
      me.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayId !== drawn.gatewayId,
    );
    const before = fileReads(me).length;
    await expect(
      me.apply({ type: "readChatPicture", key, artifactId: picture!.artifactId, stamp: drawn }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(fileReads(me).length).toBe(before);
  });

  it("gives Sent in chat the same list while the task's messages are the same", async () => {
    const { me, key } = await handedOver({ "notes.txt": TEXT });
    const list = () => me.apply({ type: "listHandedFiles", key, stamp: stamp(me.client) });
    const first = await list();
    expect(await list()).toBe(first);
    await me.apply({ type: "sendMessage", key, text: "Thanks", mode: "auto", attachmentIds: [] });
    await until(me.client, () =>
      (me.client.record(key)?.messages ?? []).some((message) => message.text === "Thanks"),
    );
    const next = await list();
    expect(next).not.toBe(first);
    expect(next).toEqual(first);
  });

  it("lists in Sent in chat, and reads, a file of a message older than the ones held", async () => {
    const { me, key } = await handedOver({ "notes.txt": TEXT }, 2);
    for (const text of ["Thanks", "And again"]) {
      await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    }
    await until(me.client, () =>
      me.client
        .record(key)
        ?.turns.every((turn) => turn.status !== "running" && turn.status !== "queued"),
    );
    // Opened again, the task holds only its newest messages: not the one with the file.
    await me.apply({ type: "closeSession", key });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => (me.client.record(key)?.messages.length ?? 0) > 0);
    expect(files(me, key)).toEqual([]);
    const listed = await me.apply({ type: "listHandedFiles", key, stamp: stamp(me.client) });
    expect([listed.total, listed.files.map((entry) => entry.name)]).toEqual([1, ["notes.txt"]]);
    const read = await me.apply({
      type: "readChatFile",
      key,
      artifactId: listed.files[0]!.artifactId,
      stamp: stamp(me.client),
    });
    if (read.status !== "content") throw new Error("not read");
    expect(bytesOf(read.transfer)).toEqual(TEXT);
  });
});

/** The task's messages, all turns ended, then opened again: it holds only its newest page. */
async function reopened(me: Peer, key: string, after: string[]) {
  for (const text of after) {
    await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  }
  await until(me.client, () =>
    me.client
      .record(key)
      ?.turns.every((turn) => turn.status !== "running" && turn.status !== "queued"),
  );
  await me.apply({ type: "closeSession", key });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => (me.client.record(key)?.messages.length ?? 0) > 0);
}

/** What the Library lists for the task: a document by its name, a file by its own. */
async function libraryNames(me: Peer, key: string) {
  const listed = await me.apply({ type: "listHandedFiles", key, stamp: stamp(me.client) });
  return sentEntries(sentList(me.client.state.transcripts[key], listed).rows).map(entryName);
}

describe("a document a bot sent in several formats, in Sent in chat", () => {
  const REPORT = { "report.pdf": Buffer.from("%PDF-1.4"), "report.md": TEXT };
  const NAMED = { "report.pdf": "Trail report", "report.md": "Trail report" };

  it("stays one document when its messages are older than the ones held", async () => {
    const { me, key } = await handedOver(REPORT, 2, NAMED);
    expect(
      sentEntries(sentList(me.client.state.transcripts[key], null).rows).map(entryName),
    ).toEqual(["Trail report"]);
    await reopened(me, key, ["Thanks", "And again"]);
    expect(files(me, key)).toEqual([]);
    expect(await libraryNames(me, key)).toEqual(["Trail report"]);
  });

  it("stays one document when one format is held and the other is older", async () => {
    const { me, key } = await handedOver(REPORT, 1, NAMED);
    await reopened(me, key, []);
    expect(files(me, key).map((file) => file.name)).toEqual(["report.md"]);
    expect(await libraryNames(me, key)).toEqual(["Trail report"]);
  });

  it("keeps a picture that is one of its formats in the document, drawn as any picture", async () => {
    const { me, key } = await handedOver(
      { "chart.pdf": Buffer.from("%PDF-1.4"), "chart.png": PNG },
      undefined,
      { "chart.pdf": "My chart", "chart.png": "My chart" },
    );
    expect(pictures(me, key)).toEqual([
      expect.objectContaining({
        alt: "chart.png",
        document: expect.objectContaining({ name: "My chart" }),
      }),
    ]);
    expect(await libraryNames(me, key)).toEqual(["My chart"]);
  });

  it("keeps only a document of the engine's shape: an id of its size and a name of at most 120", () => {
    const id = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
    expect(chatDocument({ id, name: "Report" })).toEqual({ id, name: "Report" });
    expect(chatDocument({ id, name: "x".repeat(500) })?.name).toHaveLength(MAX_DOCUMENT_NAME_CHARS);
    expect(chatDocument({ id: "x".repeat(DOCUMENT_ID_CHARS), name: "Report" })).toBeUndefined();
    expect(chatDocument({ id: `${id}0`, name: "Report" })).toBeUndefined();
    expect(chatDocument({ id, name: "" })).toBeUndefined();
    expect(chatDocument("Report")).toBeUndefined();
  });
});

describe("Sent in chat before a task's record arrives", () => {
  it("F-635: lists each task's own files, and a task's newer ones once its record arrives", async () => {
    const connection = { gatewayId: "engine-a", target: 1 };
    const file = (id: string, name: string, ordinal: number): HandedFile => ({
      id,
      name,
      type: "text/plain",
      size: 6,
      at: ordinal,
      ordinal,
    });
    const handed: Record<string, HandedFile[]> = {
      t1: [file("f1", "beds.txt", 1)],
      t2: [file("f2", "seeds.txt", 1)],
    };
    const records = new Map<string, { messages: Message[] }>();
    const client = {
      state: { connection },
      record: (key: string) => records.get(key),
      read: async (_kind: string, { taskId }: { taskId: string }) => ({
        files: handed[taskId],
        next: null,
      }),
    } as unknown as EngineClient;
    const viewer = { client, mine: (key: string) => key } as unknown as Viewer;
    const list = async (key: string) => {
      const command = { type: "listHandedFiles" as const, key, stamp: { ...connection } };
      return (await HANDED_COMMANDS.listHandedFiles(command, viewer)).files.map(
        (entry) => entry.name,
      );
    };

    expect(await list("t1")).toEqual(["beds.txt"]);
    expect(await list("t2")).toEqual(["seeds.txt"]);
    // t1's record arrives; then each task's bot hands over one more file.
    records.set("t1", { messages: [] });
    handed.t1!.unshift(file("f3", "plan.txt", 2));
    handed.t2!.unshift(file("f4", "rows.txt", 2));
    expect(await list("t1")).toEqual(["plan.txt", "beds.txt"]);
    expect(await list("t2")).toEqual(["rows.txt", "seeds.txt"]);
  });
});

describe("a handed file read for a save, a piece at a time", () => {
  /** Every piece of a save's read, in order. */
  const all = async (pieces: AsyncGenerator<Uint8Array>) => {
    const got: Uint8Array[] = [];
    for await (const piece of pieces) got.push(piece);
    return got;
  };

  it("reads each piece from where the last ended, to the last, and the bytes are the file's", async () => {
    // Two whole pieces of the engine's and a short last one.
    const big = Buffer.from(
      Array.from({ length: 1024 * 1024 + 4321 }, (_, i) => (i * 31 + 7) & 255),
    );
    const { me, key } = await handedOver({ "out/report.bin": big });
    const [file] = files(me, key);
    const before = fileReads(me).length;
    const save = handedForSave(me.client, stamp(me.client), key, file!.artifactId!);
    expect(save).toMatchObject({ name: file!.name, size: big.length });
    const got = await all(save.pieces());
    expect(got.map((piece) => piece.length)).toEqual([512 * 1024, 512 * 1024, 4321]);
    expect(Buffer.concat(got)).toEqual(big);
    const offsets = fileReads(me)
      .slice(before)
      .map((frame) => (frame.payload as { offset: number }).offset);
    expect(offsets).toEqual([0, 512 * 1024, 1024 * 1024]);
  });

  it("refuses a file held to an earlier engine, or not in the task, before any read", async () => {
    const { me, key } = await handedOver({ "notes.txt": TEXT });
    const [file] = files(me, key);
    const before = fileReads(me).length;
    const earlier = { ...stamp(me.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    expect(() => handedForSave(me.client, earlier, key, file!.artifactId!)).toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(() => handedForSave(me.client, stamp(me.client), key, "no-such-file")).toThrow(
      "The file didn't load.",
    );
    expect(fileReads(me).length).toBe(before);
  });

  /** A client that holds one handed file of 6 bytes, and answers each read with the next of `reads`. */
  function holding(reads: Array<Record<string, unknown> | Error>) {
    const connection = { gatewayId: "engine-a", target: 1 };
    const asked: unknown[] = [];
    const client = {
      state: { connection },
      record: () => ({
        messages: [
          { role: "bot", ordinal: 1, file: { id: "f1", name: "a.bin", type: "", size: 6 } },
        ],
      }),
      read: async (kind: string, payload: unknown) => {
        asked.push({ kind, payload });
        const next = reads.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
    } as unknown as EngineClient;
    return {
      client,
      connection,
      asked,
      save: handedForSave(client, { ...connection }, "t1", "f1"),
    };
  }
  const piece = (offset: number, bytes: number[], done: boolean) => ({
    offset,
    bytes: Buffer.from(bytes).toString("base64"),
    done,
  });

  it("stops with the engine's own refusal", async () => {
    const { save } = holding([
      piece(0, [1, 2, 3], false),
      new EngineRefusal("That file is not in the task."),
    ]);
    await expect(all(save.pieces())).rejects.toThrow("That file is not in the task.");
  });

  it("stops on a piece that isn't where the last one ended", async () => {
    const { save } = holding([piece(0, [1, 2, 3], false), piece(2, [3, 4, 5, 6], true)]);
    await expect(all(save.pieces())).rejects.toThrow("The file didn't load.");
  });

  it("reads nothing more once another engine is connected", async () => {
    const { save, connection, asked } = holding([piece(0, [1, 2, 3], false), piece(3, [4], true)]);
    const pieces = save.pieces();
    expect((await pieces.next()).value).toEqual(Uint8Array.from([1, 2, 3]));
    connection.gatewayId = "engine-b";
    await expect(pieces.next()).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(asked).toHaveLength(1);
  });
});

describe("a picture a bot hands over that is larger than a viewer is handed whole", () => {
  it("#3358: is folded as a picture, never a file, and read back a piece at a time as its own bytes", async () => {
    const banner = Buffer.from(bigPicture("small"));
    const { me, key } = await handedOver({ "out/banner.png": banner });
    expect(files(me, key)).toEqual([]);
    const [picture] = pictures(me, key);
    expect(picture).toMatchObject({ mimeType: "image/png", sizeBytes: banner.length });
    const parts: Buffer[] = [];
    for (let offset = 0; ;) {
      const read = await me.apply({
        type: "readChatPicture",
        key,
        artifactId: picture!.artifactId,
        stamp: stamp(me.client),
        ...(offset === 0 ? {} : { offset }),
      });
      if (read.status !== "piece") throw new Error(`not a piece: ${read.status}`);
      expect(read).toMatchObject({ bytes: banner.length, offset });
      parts.push(Buffer.from(read.data, "base64"));
      offset += parts.at(-1)!.byteLength;
      if (read.done) break;
    }
    expect(Buffer.concat(parts)).toEqual(banner);
  });

  it("#3358: is a picture up to the most a person can send, and a file past it", () => {
    const at = (size: number) => isHandedPicture({ type: "image/png", size } as never);
    expect(at(5 * 1024 * 1024)).toBe(true);
    expect(at(32 * 1024 * 1024)).toBe(true);
    expect(at(32 * 1024 * 1024 + 1)).toBe(false);
  });
});
