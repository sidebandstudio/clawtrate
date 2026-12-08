// A person's files on a message, from the host's attachment store to the engine and back, against
// a real engine in this process.
import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  validateAttachmentMeta,
  type BridgeSession,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { fileStopped, fileTooLarge } from "../src/commands/files.ts";
import { createEngineSession } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const MB = 1024 * 1024;

/** The host's store, holding a file past the gateway's ceilings as the engine takes larger ones. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 64 * MB });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** A file the window handed the host, as the desktop app's attach handler keeps it. */
const hold = (store: AttachmentStore, name: string, type: string, bytes: Buffer) =>
  store.add({ fileName: name, mimeType: type }, bytes.byteLength, () => bytes.toString("base64"))
    .id;

/** A bot's open task, on a session whose host keeps `store`. */
async function task(rewrite?: (frame: Record<string, unknown>) => void) {
  const turns = Array.from({ length: 4 }, () => [{ type: "say" as const, pieces: ["Got it."] }]);
  const { address } = await engine(turns);
  const me = await peer(address, rewrite === undefined ? {} : { rewrite });
  const botId = await bot(me);
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: null });
  await session.apply({ type: "openSession", key });
  return { me, store, session, key, address };
}

const send = (session: BridgeSession, key: string, text: string, attachmentIds: string[]) =>
  session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds });

const sentItem = (me: Peer, key: string) =>
  until(me.client, (state) => state.transcripts[key]?.items.find((item) => item.attachments));

/** A file's bytes as the engine serves them with `task.file`. */
async function served(me: Peer, taskId: string, fileId: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (let offset = 0; ;) {
    const read = (await me.client.read("task.file", { taskId, fileId, offset })) as {
      bytes: string;
      done: boolean;
    };
    parts.push(Buffer.from(read.bytes, "base64"));
    offset += parts.at(-1)!.byteLength;
    if (read.done) return Buffer.concat(parts);
  }
}

const sentFrames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];

describe("files on a message, on the engine", () => {
  it("sends a text file and a picture with words; each arrives as sent, and reads back the same", async () => {
    const { me, store, session, key } = await task();
    const notes = Buffer.from("Water the roses on Tuesday.\n");
    const ids = [
      hold(store, "notes.txt", "text/plain", notes),
      hold(store, "bed.png", "image/png", PNG),
    ];
    const { messageId } = await send(session, key, "Here is the bed", ids);

    const item: TranscriptItem = await sentItem(me, key);
    expect(item.messageId).toBe(messageId);
    expect(item.blocks).toEqual([{ kind: "text", text: "Here is the bed" }]);
    expect(item.attachments).toEqual([
      { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: notes.byteLength },
      { fileName: "bed.png", mimeType: "image/png", sizeBytes: PNG.byteLength },
    ]);
    const files = me.client.record(key)!.messages.find((each) => each.id === messageId)!.files;
    expect(await served(me, key, files[0]!.id)).toEqual(notes);
    expect(await served(me, key, files[1]!.id)).toEqual(PNG);
    // The picture is read back as the screen reads one, through `task.file`; the text is no picture.
    const picture = await session.apply({
      type: "readSentPicture",
      key,
      messageKey: messageId,
      index: 1,
    });
    expect(picture).toMatchObject({
      status: "content",
      mimeType: "image/png",
      bytes: PNG.byteLength,
    });
    expect(picture.status === "content" && Buffer.from(picture.transfer.data, "base64")).toEqual(
      PNG,
    );
    expect(
      await session.apply({ type: "readSentPicture", key, messageKey: messageId, index: 0 }),
    ).toEqual({ status: "not-a-picture" });
    // The message took the host's copies.
    expect(() => store.get(ids)).toThrow("A file is no longer available; add it again.");
  });

  it("sends a file over 1 MB in pieces, in order, and it arrives whole", async () => {
    const { me, store, session, key } = await task();
    const big = Buffer.alloc(Math.floor(2.5 * MB));
    for (let at = 0; at < big.byteLength; at += 1) big[at] = (at * 7) % 251;
    await send(session, key, "The plan", [
      hold(store, "plan.bin", "application/octet-stream", big),
    ]);

    const item = await sentItem(me, key);
    expect(item.attachments).toEqual([
      { fileName: "plan.bin", mimeType: "application/octet-stream", sizeBytes: big.byteLength },
    ]);
    const pieces = sentFrames(me, "file.put.piece").map((frame) => frame.payload as Payload);
    expect(pieces.map((piece) => piece.offset)).toEqual([0, 1_048_575, 2_097_150]);
    const fileId = persons(me, key)[0]!.files[0]!.id;
    expect((await served(me, key, fileId)).equals(big)).toBe(true);
  });

  it("sends a message of files alone, shown as its files", async () => {
    const { me, store, session, key } = await task();
    await send(session, key, "", [hold(store, "list.md", "text/markdown", Buffer.from("- seeds"))]);
    const item = await sentItem(me, key);
    expect(item.role).toBe("user");
    expect(item.blocks).toEqual([{ kind: "text", text: "" }]);
    expect(item.attachments).toEqual([
      { fileName: "list.md", mimeType: "text/plain", sizeBytes: 7 },
    ]);
  });

  it("refuses a file over 32 MB in words that name it, and sends nothing", async () => {
    const { me, store, session, key } = await task();
    const id = hold(store, "film.mov", "video/quicktime", Buffer.alloc(32 * MB + 1));
    await expect(send(session, key, "Look", [id])).rejects.toThrow(fileTooLarge("film.mov"));
    expect(fileTooLarge("film.mov")).toBe("film.mov is too large. Files can be up to 32 MB.");
    expect(sentFrames(me, "file.put.piece")).toEqual([]);
    expect(sentFrames(me, "message.send")).toEqual([]);
    expect(persons(me, key)).toEqual([]);
    // The host keeps it, so the composer can put it back.
    expect(store.get([id])).toHaveLength(1);
  });

  it("sends nothing when one of two files is refused, and removes the one put", async () => {
    const { me, store, session, key } = await task();
    const ids = [
      hold(store, "notes.txt", "text/plain", Buffer.from("notes")),
      hold(store, "film.mov", "video/quicktime", Buffer.alloc(32 * MB + 1)),
    ];
    await expect(send(session, key, "Both", ids)).rejects.toThrow(fileTooLarge("film.mov"));
    expect(sentFrames(me, "message.send")).toEqual([]);
    expect(persons(me, key)).toEqual([]);
    const [dropped] = sentFrames(me, "file.drop").map((frame) => (frame.payload as Payload).fileId);
    expect(typeof dropped).toBe("string");
    await expect(served(me, key, dropped as string)).rejects.toThrow(
      "That file is not in the task.",
    );
    expect(store.get(ids)).toHaveLength(2);
  });

  it("removes a file put for a message when the host lets its file go", async () => {
    let session: BridgeSession | null = null;
    let first: string | null = null;
    let begun = 0;
    // The first file is put; as the second begins, the person removes the first.
    const {
      me,
      store,
      session: made,
      key,
    } = await task((frame) => {
      if (frame.kind !== "file.put.begin" || ++begun !== 2) return;
      void session!.apply({ type: "releaseAttachments", attachmentIds: [first!] });
    });
    session = made;
    first = hold(store, "notes.txt", "text/plain", Buffer.from("notes"));
    const second = hold(store, "more.txt", "text/plain", Buffer.from("more"));

    await expect(send(session, key, "Both", [first, second])).rejects.toThrow(
      "That file is not in this task.",
    );
    const dropped = new Set(
      sentFrames(me, "file.drop").map((frame) => (frame.payload as Payload).fileId),
    );
    expect(dropped.size).toBe(2);
    for (const fileId of dropped) {
      await expect(served(me, key, fileId as string)).rejects.toThrow(
        "That file is not in the task.",
      );
    }
    expect(persons(me, key)).toEqual([]);
    expect(() => store.get([first])).toThrow("A file is no longer available; add it again.");
    expect(store.get([second])).toHaveLength(1);
  });

  it("says a file's upload stopped when the engine no longer has it", async () => {
    const { session, store, key } = await task((frame) => {
      if (frame.kind === "file.put.piece") (frame.payload as Payload).uploadId = "gone";
    });
    const id = hold(store, "notes.txt", "text/plain", Buffer.from("notes"));
    await expect(send(session, key, "Notes", [id])).rejects.toThrow(
      "notes.txt stopped part way. Send the message again.",
    );
  });

  it("says which file stopped when the connection drops while it goes up, and sends nothing", async () => {
    const { me, store, session, key } = await task();
    const ids = [
      hold(store, "notes.txt", "text/plain", Buffer.from("notes")),
      hold(store, "plan.bin", "application/octet-stream", Buffer.alloc(2 * MB)),
    ];
    me.cut.after = (frame) =>
      frame.kind === "file.put.piece" && (frame.payload as Payload).offset === 1_048_575;
    await expect(send(session, key, "Both", ids)).rejects.toThrow(fileStopped("plan.bin"));
    expect(sentFrames(me, "message.send")).toEqual([]);
    expect(persons(me, key)).toEqual([]);
    expect(store.get(ids)).toHaveLength(2);
  });

  it("reads a sent picture only on the connection its message was drawn on", async () => {
    const { me, store, session, key, address } = await task();
    const { messageId } = await send(session, key, "", [hold(store, "bed.png", "image/png", PNG)]);
    await sentItem(me, key);
    const drawn = stamp(me.client);
    const read = { type: "readSentPicture", key, messageKey: messageId, index: 0 } as const;
    expect(await session.apply({ ...read, stamp: drawn })).toMatchObject({ status: "content" });

    await me.client.connect({ url: address });
    await connected(me.client);
    const reads = sentFrames(me, "task.file").length;
    expect(await session.apply({ ...read, stamp: drawn })).toEqual({ status: "gone" });
    expect(sentFrames(me, "task.file")).toHaveLength(reads);
    const now = await session.apply({ ...read, stamp: stamp(me.client) });
    expect(now).toMatchObject({ status: "content", mimeType: "image/png" });
  });
});

type Payload = Record<string, unknown>;
