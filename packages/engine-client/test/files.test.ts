// A person's files on a message, from the host's attachment store to the engine and back, against
// a real engine in this process.
import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  AttachmentTooLargeError,
  validateAttachmentMeta,
  type BridgeSession,
  type SendLimits,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  MAX_MESSAGE_FILES,
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
} from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { fileStopped, fileTooLarge } from "../src/commands/files.ts";
import { handedForSave } from "../src/commands/handed.ts";
import {
  createEngineSession,
  ENGINE_ATTACHMENTS,
  ENGINE_SEND_LIMITS,
  RETRY_MAX_MS,
} from "../src/index.ts";
import { bigPicture } from "../../core/test/big-picture-fixture.ts";
import { team } from "./team.ts";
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
async function task(
  rewrite?: (frame: Record<string, unknown>) => void,
  store: AttachmentStore = new HostStore(),
  fileLimits?: SendLimits,
) {
  const turns = Array.from({ length: 4 }, () => [{ type: "say" as const, pieces: ["Got it."] }]);
  const { address } = await engine(turns);
  const me = await peer(address, {
    ...(rewrite === undefined ? {} : { rewrite }),
    ...(fileLimits === undefined ? {} : { fileLimits }),
  });
  const botId = await bot(me);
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
      {
        fileId: persons(me, key)[0]!.files[0]!.id,
        fileName: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: notes.byteLength,
      },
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

  it("#8423: a PDF sent with a picture's name opens as the PDF the engine recognized", async () => {
    const { me, store, session, key } = await task();
    const bytes = Buffer.from("%PDF-1.4\nMap\n%%EOF");
    await send(session, key, "Map", [hold(store, "photo.jpg", "image/jpeg", bytes)]);
    const file = (await sentItem(me, key)).attachments![0]!;
    expect(file).toMatchObject({ fileId: expect.any(String), mimeType: "application/pdf" });
    const read = await session.apply({
      type: "readChatFile",
      key,
      artifactId: file.fileId!,
      stamp: stamp(me.client),
    });
    expect(read.status === "content" && Buffer.from(read.transfer.data, "base64")).toEqual(bytes);
  });

  it("#9549: a video, a recording, an iPhone photo and a drawing you sent are read back whole", async () => {
    const { me, store, session, key } = await task();
    const sent = [
      ["clip.mp4", "video/mp4", "\0\0\0\x18ftypisom"],
      ["voice.m4a", "audio/mp4", "\0\0\0\x18ftypM4A "],
      ["IMG_1.heic", "image/heic", "\0\0\0\x18ftypheic"],
      ["drawing.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ].map(([name, type, bytes]) => ({ name: name!, type: type!, bytes: Buffer.from(bytes!) }));
    await send(
      session,
      key,
      "From the walk",
      sent.map(({ name, type, bytes }) => hold(store, name, type, bytes)),
    );
    const { attachments } = await sentItem(me, key);
    for (const [at, { name, bytes }] of sent.entries()) {
      const file = attachments![at]!;
      expect(file).toMatchObject({ fileName: name, fileId: expect.any(String) });
      const read = await session.apply({
        type: "readChatFile",
        key,
        artifactId: file.fileId!,
        stamp: stamp(me.client),
      });
      expect(read.status === "content" && Buffer.from(read.transfer.data, "base64")).toEqual(bytes);
    }
  });

  it("#8423: opens each sent document by its own id even when names and sizes match", async () => {
    const { me, store, session, key, address } = await task();
    const copies = [Buffer.from("East"), Buffer.from("West")];
    await send(
      session,
      key,
      "Maps",
      copies.map((bytes) => hold(store, "map.csv", "text/plain", bytes)),
    );
    const { attachments } = await sentItem(me, key);
    // A citation lookup on a device that hasn't loaded the message must find both copies too.
    const answer = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    const other = await peer(address, {
      rewrite(frame) {
        if (frame.t === "follow" && frame.stream === "task") frame.limit = 1;
      },
    });
    await other.apply({ type: "openSession", key });
    await until(other.client, (state) => state.transcripts[key]?.hasMore);
    const named = await other.apply({
      type: "listHandedFiles",
      key,
      stamp: stamp(other.client),
      named: { title: "map.csv", before: answer.id },
    });
    expect(named.files).toMatchObject(
      attachments!.map(({ fileId }) => ({ artifactId: fileId, own: true })),
    );
    for (const [index, bytes] of copies.entries()) {
      const artifactId = attachments![index]!.fileId!;
      expect(artifactId).toBe(persons(me, key)[0]!.files[index]!.id);
      for (const viewer of [{ session, client: me.client }, other]) {
        const read = await viewer.session.apply({
          type: "readChatFile",
          key,
          artifactId,
          stamp: stamp(viewer.client),
        });
        expect(read.status === "content" && Buffer.from(read.transfer.data, "base64")).toEqual(
          bytes,
        );
      }
    }
  });

  it("#8423: a teammate's document and one still queued keep their plain rows", async () => {
    const { owner, sam, key } = await team(true, "manager");
    const store = new HostStore();
    const session = createEngineSession(owner.client, { attachments: store });
    await session.apply({ type: "openSession", key });
    await sam.apply({ type: "openSession", key });
    const notes = () => hold(store, "notes.txt", "text/plain", Buffer.from("Notes"));
    await send(session, key, "Now", [notes()]);
    const fileId = (await sentItem(owner, key)).attachments![0]!.fileId!;
    expect(fileId).toBeTruthy();
    expect((await sentItem(sam, key)).attachments![0]).not.toHaveProperty("fileId");
    expect(
      await sam.apply({ type: "readChatFile", key, artifactId: fileId, stamp: stamp(sam.client) }),
    ).toMatchObject({ status: "failed" });
    const { messageId } = await session.apply({
      type: "sendMessage",
      key,
      text: "Later",
      mode: "queue",
      attachmentIds: [notes()],
    });
    const queued = await until(owner.client, (state) =>
      state.transcripts[key]?.outbox.find((item) => item.id === messageId),
    );
    expect(queued.attachments[0]).not.toHaveProperty("fileId");
  });

  it("#9549: a video or a drawing someone else sent in a shared chat can't be opened from their message", async () => {
    const { owner, sam, key } = await team(true, "manager");
    const store = new HostStore();
    const session = createEngineSession(owner.client, { attachments: store });
    await session.apply({ type: "openSession", key });
    await sam.apply({ type: "openSession", key });
    const script = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    await send(session, key, "Now", [
      hold(store, "clip.mp4", "video/mp4", Buffer.from("\0\0\0\x18ftypisom")),
      hold(store, "drawing.svg", "image/svg+xml", Buffer.from(script)),
    ]);
    const mine = (await sentItem(owner, key)).attachments!;
    const theirs = (await sentItem(sam, key)).attachments!;
    for (const at of [0, 1]) {
      const artifactId = mine[at]!.fileId!;
      expect(artifactId).toBeTruthy();
      expect(theirs[at]).not.toHaveProperty("fileId");
      expect(
        await sam.apply({ type: "readChatFile", key, artifactId, stamp: stamp(sam.client) }),
      ).toMatchObject({ status: "failed" });
    }
  });

  it("F-781 reads a picture by the quote's key after the message arrives", async () => {
    const { me, store, session, key } = await task();
    await send(session, key, "Start", []);
    const answer = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    await session.apply({
      type: "sendMessage",
      key,
      text: "",
      mode: "auto",
      quotes: [{ messageId: answer.messageId!, at: 0, text: "Got it", comment: "" }],
      attachmentIds: [hold(store, "bed.png", "image/png", PNG)],
    });
    const item = await sentItem(me, key);
    const messageKey = item.idempotencyKey ?? item.messageId!;
    expect(
      await session.apply({ type: "readSentPicture", key, messageKey, index: 0 }),
    ).toMatchObject({ status: "content" });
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
      {
        fileId: persons(me, key)[0]!.files[0]!.id,
        fileName: "plan.bin",
        mimeType: "application/octet-stream",
        sizeBytes: big.byteLength,
      },
    ]);
    const pieces = sentFrames(me, "file.put.piece").map((frame) => frame.payload as Payload);
    let next = 0;
    for (const { offset, bytes } of pieces) {
      expect(offset).toBe(next);
      const { length } = Buffer.from(bytes as string, "base64");
      expect(length).toBeLessThanOrEqual(MAX_PUT_PIECE_BYTES);
      next += length;
    }
    expect(next).toBe(big.byteLength);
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
      {
        fileId: persons(me, key)[0]!.files[0]!.id,
        fileName: "list.md",
        mimeType: "text/plain",
        sizeBytes: 7,
      },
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

  it.each(["expired", "disconnected"])(
    "#7590: a routine asks for its file again after an interrupted upload (%s)",
    async (why) => {
      const { me, session, store, key } = await task((frame) => {
        if (why === "expired" && frame.kind === "file.put.piece") {
          (frame.payload as Payload).uploadId = "gone";
        }
      });
      if (why === "disconnected") me.cut.after = (frame) => frame.kind === "file.put.piece";
      const attachmentId = hold(store, "notes.txt", "text/plain", Buffer.from("notes"));
      await expect(
        session.apply({ type: "addRoutineFile", key, attachmentId, stamp: stamp(me.client) }),
      ).rejects.toThrow("Couldn't finish adding notes.txt. Choose the file again.");
      expect(store.missing([attachmentId])).toEqual([attachmentId]);
      expect(sentFrames(me, "message.send")).toEqual([]);
    },
  );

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
      frame.kind === "file.put.piece" && (frame.payload as Payload).offset !== 0;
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

describe("the engine's file limits", () => {
  it("are the connection's send limits when the host gives them, one object however often it folds", async () => {
    const { me, store, session, key } = await task(undefined, undefined, ENGINE_SEND_LIMITS);
    const limits = me.client.state.connection.sendLimits;
    expect(limits).toEqual({
      imageBytes: MAX_SENT_FILE_BYTES,
      fileBytes: MAX_SENT_FILE_BYTES,
      payloadBytes: Number.MAX_SAFE_INTEGER,
      files: MAX_MESSAGE_FILES,
    });
    await send(session, key, "Notes", [hold(store, "notes.txt", "text/plain", Buffer.from("n"))]);
    await sentItem(me, key);
    expect(me.client.state.connection.sendLimits).toBe(limits);
  });

  it("leave the send limits unset for a host that doesn't give them", async () => {
    const { me } = await task();
    expect(me.client.state.connection.status).toBe("connected");
    expect(me.client.state.connection.sendLimits).toBeNull();
  });

  it("sends a 7 MB picture whole, past the gateway's picture ceiling", async () => {
    const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
    const { me, session, key } = await task(undefined, store);
    const picture = Buffer.alloc(7 * MB, 7);
    PNG.copy(picture);
    await send(session, key, "", [hold(store, "garden.png", "image/png", picture)]);
    const item = await sentItem(me, key);
    const fileId = persons(me, key)[0]!.files[0]!.id;
    expect(item.attachments).toEqual([
      { fileName: "garden.png", mimeType: "image/png", sizeBytes: 7 * MB, fileId },
    ]);
    expect((await served(me, key, fileId)).equals(picture)).toBe(true);
  });

  it("drops a file whose put answer was lost, once connected again, and sends nothing", async () => {
    const { me, store, session, key } = await task();
    // The engine has the whole file and answers its end; the connection drops before that arrives.
    const socket = me.sockets.at(-1)!.socket;
    const deliver = socket.onmessage!;
    let lost: string | null = null;
    socket.onmessage = (event: WebSocket.MessageEvent) => {
      const frame = JSON.parse(String(event.data)) as { t: string; value?: { fileId?: string } };
      if (frame.t !== "answer" || frame.value?.fileId === undefined) return deliver(event);
      lost = frame.value.fileId;
      socket.terminate();
    };
    const id = hold(store, "notes.txt", "text/plain", Buffer.from("notes"));
    await expect(send(session, key, "Notes", [id])).rejects.toThrow(fileStopped("notes.txt"));
    expect(typeof lost).toBe("string");
    expect(sentFrames(me, "message.send")).toEqual([]);
    expect(persons(me, key)).toEqual([]);

    me.clock.advance(RETRY_MAX_MS);
    await connected(me.client);
    await expect
      .poll(() =>
        served(me, key, lost!).then(
          () => "kept",
          (error: Error) => error.message,
        ),
      )
      .toBe("That file is not in the task.");
    expect(sentFrames(me, "file.drop").map((frame) => (frame.payload as Payload).fileId)).toEqual([
      lost,
    ]);
    await expect(
      me.client.command("message.send", { taskId: key, text: "Again", files: [lost!] }),
    ).rejects.toThrow("That file is not in this task.");
    expect(persons(me, key)).toEqual([]);
  });
});

describe("a lost answer to a file's put, on another engine", () => {
  it("is never asked again of an engine the upload didn't go to", async () => {
    const { me, store, session, key } = await task();
    const other = await engine([]);
    // The engine answers the file's end; the answer never arrives, and the client moves on.
    const socket = me.sockets.at(-1)!.socket;
    const deliver = socket.onmessage!;
    socket.onmessage = (event: WebSocket.MessageEvent) => {
      const frame = JSON.parse(String(event.data)) as { t: string; value?: { fileId?: string } };
      if (frame.t !== "answer" || frame.value?.fileId === undefined) deliver(event);
    };
    const id = hold(store, "notes.txt", "text/plain", Buffer.from("notes"));
    const outcome = send(session, key, "Notes", [id]).then(
      () => "sent",
      (error: Error) => error.message,
    );
    await expect.poll(() => sentFrames(me, "file.put.end").length).toBe(1);
    const before = me.sockets.length;
    await me.client.connect({ url: other.address });
    expect(await outcome).toBe(fileStopped("notes.txt"));
    await until(me.client, (state) => state.connection.gatewayId === other.engineId);
    expect(me.client.state.connection.status).toBe("connected");
    const after = me.sockets.slice(before).flatMap((each) => each.sent);
    expect(after.filter((frame) => frame.kind === "file.put.end")).toEqual([]);
    expect(sentFrames(me, "message.send")).toEqual([]);
  });
});

describe("the engine host's attachment store", () => {
  const engineStore = () => new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
  const add = (store: AttachmentStore, name: string, type: string, bytes: number) =>
    store.add({ fileName: name, mimeType: type }, bytes, () => "");
  /** What a call is refused with: its error's class and words, exactly. */
  const refusal = (call: () => unknown) => {
    try {
      call();
    } catch (error) {
      return [(error as Error).name, (error as Error).message];
    }
    return null;
  };

  it("takes any file up to 32 MB, refuses one byte more in the engine's words", () => {
    const store = engineStore();
    expect(add(store, "film.mov", "video/quicktime", MAX_SENT_FILE_BYTES).sizeBytes).toBe(
      MAX_SENT_FILE_BYTES,
    );
    const over = () => add(store, "big.png", "image/png", MAX_SENT_FILE_BYTES + 1);
    expect(over).toThrow(AttachmentTooLargeError);
    expect(refusal(over)).toEqual([
      "AttachmentTooLargeError",
      "big.png is too large. Files can be up to 32 MB.",
    ]);
  });

  it("#9550: four files of 30 MB wait and the fifth is refused, or 64 and the next, each naming both limits", () => {
    const full =
      "Up to 64 files and 128 MB can wait to be sent, in all chats together. Send or remove some first.";
    for (const [count, size] of [
      [4, 30 * MB],
      [64, 1],
    ] as const) {
      const store = engineStore();
      for (let n = 0; n < count; n += 1) add(store, `part-${n}.bin`, "application/zip", size);
      expect(refusal(() => add(store, "more.bin", "application/zip", size))).toEqual([
        "Error",
        full,
      ]);
    }
  });

  it("#6052: a page that still shows a file has it kept past its time, and hears of one that is gone", async () => {
    let now = 0;
    const clock = () => now;
    const store = new AttachmentStore({ newId: randomUUID, now: clock, ...ENGINE_ATTACHMENTS });
    const { session, key, me } = await task(undefined, store);
    const notes = Buffer.from("Water the roses on Tuesday.\n");
    const [id, off] = [
      hold(store, "notes.txt", "text/plain", notes),
      hold(store, "beds.txt", "text/plain", notes),
    ];
    store.release([off]);
    for (const minutes of [10, 20, 30]) {
      now = minutes * 60_000;
      const asked = { type: "keepAttachments" as const, attachmentIds: [id, off] };
      expect(await session.apply(asked)).toEqual([off]);
    }
    const { messageId } = await send(session, key, "The notes", [id]);
    await sentItem(me, key);
    const file = persons(me, key).find((each) => each.id === messageId)!.files[0]!;
    expect(await served(me, key, file.id)).toEqual(notes);
  });

  it("keeps the gateway's ceilings and words without the engine's options", () => {
    const store = new AttachmentStore({ newId: randomUUID });
    expect(refusal(() => add(store, "big.png", "image/png", 7 * MB))).toEqual([
      "AttachmentTooLargeError",
      `big.png is ${7 * MB} bytes; the gateway accepts at most 6291456 bytes for this kind of file.`,
    ]);
    for (const n of [1, 2]) add(store, `part-${n}.bin`, "application/zip", 15 * MB);
    expect(refusal(() => add(store, "part-3.bin", "application/zip", 15 * MB))).toEqual([
      "Error",
      "Too many files are waiting to be sent.",
    ]);
  });
});

type Payload = Record<string, unknown>;

describe("a picture you send over what a viewer is handed whole", () => {
  it("#3358: is read back a piece at a time, each piece in turn, and the pieces are its own bytes", async () => {
    const { session, store, key, me } = await task();
    const hike = Buffer.from(bigPicture("large"));
    const { messageId } = await send(session, key, "The view", [
      hold(store, "hike.png", "image/png", hike),
    ]);
    await sentItem(me, key);
    const parts: Buffer[] = [];
    for (let offset = 0; ;) {
      const read = await session.apply({
        type: "readSentPicture",
        key,
        messageKey: messageId,
        index: 0,
        ...(offset === 0 ? {} : { offset }),
      });
      if (read.status !== "piece") throw new Error(`not a piece: ${read.status}`);
      expect(read).toMatchObject({ mimeType: "image/png", bytes: hike.byteLength, offset });
      parts.push(Buffer.from(read.data, "base64"));
      offset += parts.at(-1)!.byteLength;
      if (read.done) break;
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(Buffer.concat(parts).equals(hike)).toBe(true);
    // The engine keeps the picture as sent: the bot is given these bytes, as before.
    const file = persons(me, key).find((each) => each.id === messageId)!.files[0]!;
    expect(file.size).toBe(hike.byteLength);
    expect((await served(me, key, file.id)).equals(hike)).toBe(true);
  });

  it("#7131: is saved whole by the id its message names, which a picture held whole has none of", async () => {
    const { session, store, key, me } = await task();
    const hike = Buffer.from(bigPicture("large"));
    await send(session, key, "The view", [
      hold(store, "hike.png", "image/png", hike),
      hold(store, "dot.png", "image/png", PNG),
    ]);
    const [large, small] = (await sentItem(me, key)).attachments!;
    expect(large).toMatchObject({ fileName: "hike.png", sizeBytes: hike.byteLength });
    expect(small).not.toHaveProperty("fileId");
    const file = handedForSave(me.client, stamp(me.client), key, large!.fileId!);
    expect(file).toMatchObject({ name: "hike.png", size: hike.byteLength });
    const pieces: Uint8Array[] = [];
    for await (const piece of file.pieces()) pieces.push(piece);
    expect(Buffer.concat(pieces).equals(hike)).toBe(true);
    // Only for a save: no read of the page's takes a file the person gave for a bot's.
    const read = { key, artifactId: large!.fileId!, stamp: stamp(me.client) };
    expect(await session.apply({ type: "readChatPicture", ...read })).toMatchObject({
      status: "failed",
    });
  });

  it("#3358: is no picture when its bytes aren't the picture it is named as", async () => {
    const { session, store, key, me } = await task();
    const named = Buffer.alloc(6 * MB, 7);
    const { messageId } = await send(session, key, "Odd", [
      hold(store, "odd.png", "image/png", named),
    ]);
    await sentItem(me, key);
    expect(
      await session.apply({ type: "readSentPicture", key, messageKey: messageId, index: 0 }),
    ).toEqual({ status: "not-a-picture" });
  });
});
