// The files a bot hands over in a task, against a real engine in this process: its scripted agent's
// turn waits while the test calls the engine's `send_file` tool as that turn, then the client folds
// them, reads them back and lists them for "Sent in chat", as a gateway's are.
import { mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type AgentAdapter, ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import {
  chatDocument,
  DOCUMENT_ID_CHARS,
  MAX_DOCUMENT_NAME_CHARS,
  fromBase64,
  parseBridgeCommand,
  CHANGED_WHILE_CHOOSING,
  type ChatFile,
  type ChatPicture,
  type FileTransferStart,
} from "@clawtrate/core";
import {
  FILE_GONE,
  type FilesRefused,
  type HandedFile,
  type Message,
} from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import type { EngineClient } from "../src/client.ts";
import { MAX_SHOWN_FILES } from "../src/commands/exchange.ts";
import { HANDED_COMMANDS, handedForSave } from "../src/commands/handed.ts";
import { filesRefusedLine } from "../src/fold/files-refused.ts";
import { EngineRefusal } from "../src/requests.ts";
import type { Viewer } from "../src/session.ts";
import { bigPicture } from "../../core/test/big-picture-fixture.ts";
import { isHandedPicture } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { pressChoice } from "../../ui/src/work/cited-place.ts";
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

describe("the files of one name sent before a message", () => {
  const KEY = "t1";
  const at = (ordinal: number, name = `note-${ordinal}.txt`): HandedFile => ({
    id: `f${ordinal}`,
    name,
    type: "text/csv",
    size: 6,
    at: ordinal,
    ordinal,
  });
  const connection = { gatewayId: "engine-a", target: 1 };
  /**
   * An engine that holds the files `all`, as it pages them, and a client that holds two messages: the
   * question at `ordinal` and its answer at 900.
   */
  const engineOf = (all: HandedFile[], ordinal: number, endless = false) => {
    const newest = all.toSorted((a, b) => b.ordinal - a.ordinal);
    const client = {
      state: { connection },
      record: () => ({
        messages: [
          { id: "asked", ordinal },
          { id: "answer", ordinal: 900 },
        ],
      }),
      read: async (
        _kind: string,
        { after, limit = 200 }: { after?: number | null; limit?: number },
      ) => {
        const before = after ?? Infinity;
        const left = newest.filter((file) => file.ordinal < before);
        const files = left.slice(0, limit);
        const next = endless ? before - 1 : left.length > limit ? files.at(-1)!.ordinal : null;
        return { files, next, total: newest.length };
      },
    } as unknown as EngineClient;
    return client;
  };
  const list = (client: EngineClient, named?: { title: string; before: string; until?: string }) =>
    HANDED_COMMANDS.listHandedFiles(
      { type: "listHandedFiles", key: KEY, stamp: { ...connection }, ...(named && { named }) },
      { client, mine: (key: string) => key } as unknown as Viewer,
    );
  const REPORT = { title: "report.csv", before: "asked" };
  /** The ids of the files named report.csv before the message at `ordinal`. */
  const listed = async (all: HandedFile[], ordinal: number, endless = false, until?: string) => {
    const client = engineOf(all, ordinal, endless);
    const { files, total } = await list(client, { ...REPORT, ...(until && { until }) });
    // Each says when it was sent, as the line that asks which one is meant shows it.
    expect(files.map((entry) => entry.at)).toEqual(files.map((entry) => entry.seq));
    return [total, files.map((entry) => entry.artifactId)];
  };
  const notes = Array.from({ length: 450 }, (_, index) => at(index + 2));

  it("#8192: Sent in chat reads one page per request past 200 files and keeps earlier pages available for Save", async () => {
    const client = engineOf(notes, 600);
    const read = vi.spyOn(client, "read");
    const viewer = { client, mine: (key: string) => key } as unknown as Viewer;
    const command = { type: "listHandedFiles" as const, key: KEY, stamp: connection };
    const ids: string[] = [];
    let after: number | null = null;
    do {
      const request = { ...command, after };
      expect(parseBridgeCommand(request)).toEqual(request);
      const page = await HANDED_COMMANDS.listHandedFiles(request, viewer);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockClear();
      ids.push(...page.files.map((file) => file.artifactId));
      after = page.next ?? null;
    } while (after !== null);
    expect(ids).toEqual(notes.map((file) => file.id).reverse());
    for (const id of [ids[0]!, ids.at(-1)!]) {
      expect(handedForSave(client, connection, KEY, id).name).toBe(`note-${id.slice(1)}.txt`);
    }
    expect(() => parseBridgeCommand({ ...command, after: 0 })).toThrow("invalid place");
  });

  it("#8192: a listed file can still be saved after thousands of others were listed", async () => {
    const client = engineOf(
      Array.from({ length: MAX_SHOWN_FILES + 1 }, (_, i) => at(i + 1)),
      600,
    );
    await list(client);
    expect(handedForSave(client, connection, KEY, "f1").name).toBe("note-1.txt");
  });

  it("#4223: finds an older file of the name past the newest 200 the chat's list shows", async () => {
    const files = [at(1, "report.csv"), ...notes, at(500, "report.csv")];
    expect(await listed(files, 600)).toEqual([2, ["f500", "f1"]]);
  });

  it("#4223: a file sent after the question, as during the press, isn't one of them", async () => {
    expect(await listed([at(1, "report.csv"), at(601, "report.csv")], 600)).toEqual([1, ["f1"]]);
    expect(await listed([at(601, "report.csv")], 600)).toEqual([0, []]);
  });

  it("#5262: one sent during the answer is there beside the older one, past more files than a page holds", async () => {
    const files = [
      at(1, "report.csv"),
      at(3, "report.csv"),
      ...notes.slice(2),
      at(950, "report.csv"),
    ];
    // Asked before the second one came: none sent once the answer was there.
    expect(await listed(files, 2, false, "answer")).toEqual([2, ["f3", "f1"]]);
    // Alone it isn't the one asked about.
    expect(await listed(files.slice(1), 2, false, "answer")).toEqual([0, []]);
    expect(await listed(files, 2)).toEqual([1, ["f1"]]);
    // An answer that is no message held here: the files before the question, never a refusal.
    expect(await listed(files, 2, false, "elsewhere")).toEqual([1, ["f1"]]);
  });

  it("#5262: a file found by its name can be saved at once, and those listed before still can", async () => {
    const client = engineOf([at(1, "report.csv"), ...notes], 600);
    const save = (id: string) => handedForSave(client, connection, KEY, id).name;
    expect(() => save("f1")).toThrow("The file didn't load.");
    await list(client, REPORT);
    expect(save("f1")).toBe("report.csv");
    await list(client);
    await list(client, REPORT);
    expect([save("f1"), save("f300")]).toEqual(["report.csv", "note-300.txt"]);
  });

  it("#8499: Open at page asks which PDF when an older one from you shares the bot's file name", async () => {
    const name = "report.pdf";
    const type = "application/pdf";
    const client = engineOf([{ ...at(2, name), type }], 3);
    const held = client.record(KEY)!;
    client.record = () => ({ ...held, earlier: true, turns: [] });
    const read = client.read;
    client.read = async (kind, payload) => {
      if (kind !== "task.history") return read(kind, payload);
      expect(payload).toMatchObject({ taskId: KEY, before: "asked", steps: false });
      return {
        earlier: false,
        turns: [],
        messages: [
          {
            id: "sent",
            ordinal: 1,
            createdAt: 1,
            role: "person",
            fromBot: null,
            checkInId: null,
            files: [{ id: "mine", name, type, size: 8 }],
          },
        ],
      };
    };
    const matches = await list(client, { title: name, before: "asked", until: "answer" });
    expect(matches.total).toBe(2);
    const handed = {
      file: { artifactId: "f2", name, mimeType: type, sizeBytes: 6 },
      sentAt: 2,
    };
    expect(
      pressChoice(
        {
          kind: "open",
          name,
          at: { page: 4 },
          handed,
          check: true,
          before: "asked",
        },
        matches,
      ),
    ).toMatchObject({
      many: [handed, { file: { artifactId: "mine" }, sender: null }],
    });
  });

  it("#8423: with an unreadable gap even a bot's match cannot establish which file was quoted", async () => {
    const client = engineOf([at(1, "report.csv")], 600);
    const held = client.record(KEY)!;
    client.record = () =>
      ({ ...held, turns: [], earlier: true, skipped: [{ tooLarge: true }] }) as never;
    const read = vi.spyOn(client, "read");
    await expect(list(client, REPORT)).rejects.toThrow("The files didn't load.");
    expect(read.mock.calls.map(([kind]) => kind)).toEqual(["task.handed"]);
    await expect(list(client, { ...REPORT, title: "mine.csv" })).rejects.toThrow(
      "The files didn't load.",
    );
  });

  it("#4223: a list that can't be read to its end is refused, never taken for all", async () => {
    await expect(listed([at(1, "report.csv")], 60_000, true)).rejects.toThrow(
      "The files didn't load.",
    );
  });
});

describe("#4325: the files of a message between bots", () => {
  const PLAN = Buffer.from("Beds: tomatoes, beans.\n");
  /**
   * Ada asks to send June each list of `calls`, files of her folder, in a message of its own; `me` has Ada's task open, and shows files when `showsFiles`.
   */
  async function asking(
    permissions: "ask" | "full",
    {
      calls = [["out/plan.txt", "bed.png"]],
      showsFiles = true,
      agents,
      prepare,
    }: {
      calls?: string[][];
      showsFiles?: boolean;
      agents?: (turns: ScriptStep[][]) => ReadonlyMap<string, AgentAdapter>;
      prepare?: (home: string, ada: string, june: string) => void;
    } = {},
  ) {
    const turns: ScriptStep[][] = [
      calls.map((files, n) => ({
        type: "tool" as const,
        id: `send-${n}`,
        tool: "message_bot",
        input: { bot: "June", message: "Plant these.", files },
      })),
    ];
    const { address, home } = await engine(turns, agents && { agents: agents(turns) });
    const me = await peer(address, { showsFiles });
    const ada = await bot(me, "Ada", undefined, permissions === "full" ? "full" : undefined);
    const june = await bot(me, "June");
    const folder = join(home, "bots", ada);
    mkdirSync(join(folder, "out"), { recursive: true });
    for (const path of calls.flat()) writeFileSync(join(folder, path), PLAN);
    writeFileSync(join(folder, "bed.png"), PNG);
    prepare?.(home, ada, june);
    const { key } = await me.apply({
      type: "createTask",
      botId: ada,
      text: "Tell June",
      label: null,
    });
    await me.apply({ type: "openSession", key });
    return { me, address, june, key };
  }
  const messaged = (me: Peer, key: string) =>
    me.client.state.transcripts[key]?.runs.flatMap((run) => run.steps).find((step) => step.messaged)
      ?.messaged;
  const listed = [
    { artifactId: expect.any(String), name: "plan.txt", mimeType: "text/plain", sizeBytes: 23 },
    {
      artifactId: expect.any(String),
      name: "bed.png",
      mimeType: "image/png",
      sizeBytes: PNG.length,
    },
  ];
  /** The first file of `sent`, read and saved from the task `key`. */
  async function opens(me: Peer, key: string, artifactId: string) {
    const read = await me.apply({ type: "readChatFile", key, artifactId, stamp: stamp(me.client) });
    if (read.status !== "content") throw new Error(read.status);
    expect(bytesOf(read.transfer)).toEqual(PLAN);
    const save = handedForSave(me.client, stamp(me.client), key, artifactId);
    const got: Uint8Array[] = [];
    for await (const piece of save.pieces()) got.push(piece);
    expect(save.size).toBe(PLAN.length);
    expect(Buffer.concat(got)).toEqual(PLAN);
  }

  it("#4325: both bots' cards list them, live and read again, and open and save each from their own task", async () => {
    const { me, address, june, key } = await asking("full");
    const sent = await until(me.client, () => {
      const card = messaged(me, key);
      return card?.taskId === undefined || card.files?.[0]?.artifactId == null ? undefined : card;
    });
    expect(sent).toMatchObject({ botId: june, asked: "Plant these.", files: listed });
    await opens(me, key, sent.files![0]!.artifactId!);

    const later = await peer(address);
    await later.apply({ type: "openSession", key });
    expect((await until(later.client, () => messaged(later, key))).files).toEqual(sent.files);

    await me.apply({ type: "openSession", key: sent.taskId! });
    const received = await until(
      me.client,
      (state) => state.transcripts[sent.taskId!]?.interSession[0],
    );
    expect(received.files).toEqual(sent.files);
    await opens(me, sent.taskId!, received.files![0]!.artifactId!);
  });

  it("#4325: the full exchange lists a message's files as its card does, and each opens and saves from either, with the other bot's task not open", async () => {
    const { me, june, key } = await asking("full", { calls: [["out/plan.txt", "bed.png"]] });
    const { taskId = "", files = [] } = await until(me.client, () => {
      const card = messaged(me, key);
      return card?.files?.[0]?.artifactId == null ? undefined : card;
    });
    const asked = async () => {
      const command = { type: "readExchange" as const, key, botId: june, stamp: stamp(me.client) };
      const page = await me.apply(command);
      if (page.status !== "page") throw new Error(page.status);
      return page.messages[0]!;
    };
    const message = await asked();
    expect(message.taskKey).toBe(taskId);
    expect(message.files.map(({ sentAt: _, ...file }) => file)).toEqual(files);
    expect(me.session.openTasks().has(taskId)).toBe(false);
    for (const from of [key, message.taskKey]) await opens(me, from, files[0]!.artifactId!);
    const picture = await me.apply({
      type: "readChatPicture",
      key: message.taskKey,
      artifactId: files[1]!.artifactId!,
      stamp: stamp(me.client),
    });
    expect(picture.status).toBe("content");

    // Gone with June's task, they are only their names.
    await me.apply({ type: "deleteTask", key: taskId, stamp: stamp(me.client) });
    expect((await asked()).files).toMatchObject([
      { artifactId: null, name: "plan.txt", sizeBytes: null },
      { artifactId: null, name: "bed.png", sizeBytes: null },
    ]);
  });

  it("#4325: the card that asks lists each by name and size, with nothing to open yet", async () => {
    const { me, address, key } = await asking("ask");
    const card = (peer: Peer) =>
      until(peer.client, (state) => state.transcripts[key]?.approvals[0]?.plugin);
    const asked = await card(me);
    expect(asked.title).toBe("Message June with 2 files: Plant these.");
    expect(asked.files).toEqual([
      { artifactId: null, name: "plan.txt", mimeType: null, sizeBytes: 23 },
      { artifactId: null, name: "bed.png", mimeType: null, sizeBytes: PNG.length },
    ]);
    const later = await peer(address, { showsFiles: true });
    await later.apply({ type: "openSession", key });
    expect(await card(later)).toEqual(asked);
  });

  it("#4325: an app that doesn't say it lists files is sent their names and sizes in words, and no yes when they don't fit", async () => {
    const approval = (peer: Peer, key: string) =>
      until(peer.client, (state) => state.transcripts[key]?.approvals[0]);
    const few = await asking("ask", { showsFiles: false });
    const asked = await approval(few.me, few.key);
    expect(asked.plugin?.title).toBe(
      'Files to send: "plan.txt" (1 KB), "bed.png" (1 KB). ' +
        "Message June with 2 files: Plant these.",
    );
    expect(asked.plugin).not.toHaveProperty("files");
    expect(asked.allowedDecisions).toEqual(["allow-once", "deny"]);

    const names = Array.from({ length: 10 }, (_, n) => `${n}${"x".repeat(240)}.md`);
    const many = await asking("ask", { calls: [names], showsFiles: false });
    expect((await approval(many.me, many.key)).allowedDecisions).toEqual(["deny"]);
    const lists = await peer(many.address, { showsFiles: true });
    await lists.apply({ type: "openSession", key: many.key });
    const whole = await approval(lists, many.key);
    expect(whole.allowedDecisions).toEqual(["allow-once", "deny"]);
    expect(whole.plugin?.files?.map(({ name }) => name)).toEqual(names);
  });

  it("#4325: a character of a name that wouldn't show is its code on the card, in the list and in words", async () => {
    const { me, address, key } = await asking("ask", { calls: [["plan\u3164.txt"]] });
    const plugin = (peer: Peer) =>
      until(peer.client, (state) => state.transcripts[key]?.approvals[0]?.plugin);
    expect((await plugin(me)).files).toMatchObject([{ name: "plan[U+3164].txt" }]);
    const words = await peer(address);
    await words.apply({ type: "openSession", key });
    expect((await plugin(words)).title).toContain('Files to send: "plan[U+3164].txt" (1 KB).');
  });

  /** What each refused call's card says to the person, and what the bot was told. */
  const refusals = (me: Peer, key: string, count: number) =>
    until(me.client, (state) => {
      const steps = state.transcripts[key]?.runs.flatMap((run) => run.steps) ?? [];
      const refused = steps.filter((step) => step.messaged?.outcome === "refused");
      return refused.length < count
        ? undefined
        : refused.map((step) => ({ person: step.messaged!.refusal, bot: step.result?.text }));
    });

  it("#4325: a refused message says why to the person in words of their own, by the engine's mark, live and read again", async () => {
    const many = Array.from({ length: 11 }, (_, n) => `f${n}.txt`);
    const { me, address, key } = await asking("full", {
      calls: [
        ["gone.txt"],
        ["../notes.txt"],
        many,
        ["bed.png", "bed.png"],
        ["film.mov"],
        ["to\u202Egnp.txt"],
      ],
      prepare(home, ada) {
        rmSync(join(home, "bots", ada, "gone.txt"));
        truncateSync(join(home, "bots", ada, "film.mov"), 32 * 1024 * 1024 + 1);
      },
    });
    const said = await refusals(me, key, 6);
    expect(said.map(({ person }) => person)).toEqual([
      "gone.txt isn't in Ada's folder, so nothing was sent.",
      "Ada can only send files from its own folder or ones you gave it, so nothing was sent.",
      "A message can carry 10 files at most, so nothing was sent.",
      "bed.png is listed twice, so nothing was sent.",
      "film.mov is too big to send, so nothing was sent.",
      "to[U+202E]gnp.txt has a name that can't be sent, so nothing was sent.",
    ]);
    expect(said[0]!.bot).toBe("gone.txt isn't in your folder. Nothing was sent.");
    const later = await peer(address);
    await later.apply({ type: "openSession", key });
    expect(await refusals(later, key, 6)).toEqual(said);
  });

  it("#4325: a message to a bot that can't be given files says so by that bot's name", async () => {
    const blocked = await asking("full", {
      prepare: (home, _ada, june) => writeFileSync(join(home, "bots", june, "received"), "mine"),
    });
    expect(await refusals(blocked.me, blocked.key, 1)).toMatchObject([
      { person: "Files can't be put in June's folder, so nothing was sent." },
    ]);
  });

  it("#4325: a bot whose program asks by its own settings sends no files", async () => {
    const { me, key } = await asking("full", {
      agents: (turns) => {
        const scripted = new ScriptedAgent({ turns });
        const asksItself: AgentAdapter = {
          kind: "codex",
          capabilities: () => ({ ...scripted.capabilities(), ownPermissions: true }),
          openSession: (input) => scripted.openSession(input),
        };
        return new Map([["codex", asksItself]]);
      },
    });
    expect(await refusals(me, key, 1)).toEqual([
      {
        person: "Files can't go with a message from this bot yet.",
        bot: "Files can't go with a message from this bot yet. Nothing was sent.",
      },
    ]);
  });

  it("#4325: every reason has its sentence, a long name is cut, and one this app doesn't know has none", () => {
    const say = (why: string, name = "budget.xlsx") =>
      filesRefusedLine({ why, name } as FilesRefused, { from: "Otto", to: "Fern" });
    expect(say("changed")).toBe("budget.xlsx changed after you were asked, so nothing was sent.");
    expect(say("given-changed")).toBe(
      "budget.xlsx changed since you gave it to Otto, so nothing was sent.",
    );
    expect(say("too-big-together")).toBe(
      "These files are too big to send together, so nothing was sent.",
    );
    expect(say("from-elsewhere")).toBe(
      "Otto works on another computer. Files can't go with a message from there yet.",
    );
    expect(say("changed", `${"é".repeat(200)}.pdf`)).toMatch(/^é+…\.pdf changed after/u);
    expect(say("to-elsewhere")).toBe(
      "Fern works on another computer. Files can't go with a message there yet.",
    );
    expect(say("some-later-reason")).toBeUndefined();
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
    expect(Buffer.concat(got).equals(big)).toBe(true);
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

  /** A client whose task holds one email card with a file of 6 bytes, the card as `card` says. */
  function mailCard(card: { status: string; answer?: unknown; state: string }) {
    const connection = { gatewayId: "engine-a", target: 1 };
    const asked: unknown[] = [];
    const file = { id: "m1", name: "Disk use.csv", type: "text/csv", size: 6 };
    const request = {
      id: "mail-1",
      status: card.status,
      answer: card.answer ?? null,
      action: { kind: "access", mail: { state: card.state, files: [file] } },
    };
    const client = {
      state: { connection },
      record: () => ({ messages: [], requests: [request] }),
      read: async (kind: string, payload: unknown) => {
        asked.push({ kind, payload });
        return piece(0, [1, 2, 3, 4, 5, 6], true);
      },
    } as unknown as EngineClient;
    return { client, connection, asked };
  }

  it.each([
    ["waiting for an answer", { status: "open", state: "waiting" }],
    [
      "answered Send, its email not yet on its way",
      { status: "answered", answer: { optionId: "send" }, state: "waiting" },
    ],
    ["sent", { status: "answered", answer: { optionId: "send" }, state: "sent" }],
    ["not confirmed", { status: "answered", answer: { optionId: "send" }, state: "unconfirmed" }],
  ])(
    "#4176: an email's file on a card %s is saved whole from the engine's copy",
    async (_, card) => {
      const { client, connection, asked } = mailCard(card);
      const save = handedForSave(client, { ...connection }, "t1", "m1");
      expect(save).toMatchObject({ name: "Disk use.csv", size: 6 });
      expect(Buffer.concat(await all(save.pieces()))).toEqual(Buffer.from([1, 2, 3, 4, 5, 6]));
      expect(asked).toHaveLength(1);
    },
  );

  it.each([
    ["just declined", { status: "answered", answer: { optionId: "decline" }, state: "waiting" }],
    ["declined", { status: "answered", answer: { optionId: "decline" }, state: "declined" }],
    ["not sent", { status: "answered", answer: { optionId: "send" }, state: "not-sent" }],
    [
      "that can't be sent any more",
      { status: "answered", answer: { optionId: "send" }, state: "voided" },
    ],
    ["closed with its run", { status: "closed", state: "waiting" }],
  ])(
    "#4176: an email's file on a card %s says the file is gone, and nothing is read",
    (_, card) => {
      const { client, connection, asked } = mailCard(card);
      expect(() => handedForSave(client, { ...connection }, "t1", "m1")).toThrow(FILE_GONE);
      expect(asked).toHaveLength(0);
    },
  );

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
    expect(Buffer.concat(parts).equals(banner)).toBe(true);
  });

  it("#3358: is a picture up to the most a person can send, and a file past it", () => {
    const at = (size: number) => isHandedPicture({ type: "image/png", size } as never);
    expect(at(5 * 1024 * 1024)).toBe(true);
    expect(at(32 * 1024 * 1024)).toBe(true);
    expect(at(32 * 1024 * 1024 + 1)).toBe(false);
  });
});
