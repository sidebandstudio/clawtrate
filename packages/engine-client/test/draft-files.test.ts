// The files of a message that goes back to the composer, taken back to edit or refused (#4791): the
// engine keeps them with its draft, named by its ids, and a send from a new window or after a
// restart carries them. Against a real engine in this process.
import { randomUUID } from "node:crypto";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  FILE_NOT_KEPT,
  refusedFiles,
  type AttachmentInfo,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { FILE_SENT } from "../src/commands/files.ts";
import { createEngineSession, ENGINE_ATTACHMENTS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/**
 * A bot's open task whose first turn never ends, unless `first` is another, and a window whose host
 * keeps `store`.
 */
async function setUp(
  rewrite: (frame: Record<string, unknown>) => void = () => {},
  first: ScriptStep[] = [{ type: "pause", ms: 1 }],
) {
  const turns: ScriptStep[][] = [first];
  const running = await engine(turns, { agent: { clock: { sleep: () => new Promise(() => {}) } } });
  const me = await peer(running.address, { rewrite });
  const botId = await bot(me);
  let now = 0;
  const store = new AttachmentStore({
    newId: randomUUID,
    now: () => now,
    ...ENGINE_ATTACHMENTS,
  });
  /** A window of its own on the task, as the app opened again has. */
  const window = async (key: string) => {
    const session = createEngineSession(me.client, { attachments: store });
    await session.apply({ type: "openSession", key });
    return session;
  };
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
  await session.apply({ type: "openSession", key });
  await send(session, key, "Please wait");
  /** A file the window handed the host. */
  const hold = (name: string) =>
    store.add({ fileName: name, mimeType: "text/plain" }, name.length, () =>
      Buffer.from(name).toString("base64"),
    ).id;
  /** A message waiting with a file of each name, taken back with Edit. */
  const takenBack = async (...names: string[]): Promise<AttachmentInfo[]> => {
    const { messageId } = await send(session, key, "Then this", names.map(hold));
    await until(me.client, () => message(me, key, messageId));
    const back = await session.apply({ type: "takeBackMessage", key, messageId });
    await until(me.client, () => message(me, key, messageId) === undefined);
    return back.attachments;
  };
  const later = (ms: number) => {
    now += ms;
    running.clock.advance(ms);
  };
  return { me, botId, key, first: session, store, window, hold, takenBack, later };
}

/** A send as the composer makes it: `files` are the engine's, kept with the draft. */
const send = (
  session: BridgeSession,
  key: string,
  text: string,
  attachmentIds: string[] = [],
  files: AttachmentInfo[] = [],
) =>
  session.apply({
    type: "sendMessage",
    key,
    text,
    mode: "queue",
    attachmentIds: [...attachmentIds, ...files.map((file) => file.id)],
    engineFiles: files,
  });

const message = (me: Peer, key: string, id: string) =>
  me.client.record(key)?.messages.find((each) => each.id === id);
const texts = (me: Peer, key: string) =>
  me.client.record(key)?.messages.map((each) => each.text) ?? [];
const frames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
/** A refused send's words, and what became of its files. */
const refused = (sending: Promise<unknown>) =>
  sending.then(
    () => Promise.reject(new Error("It was sent.")),
    (error: Error) => ({ words: error.message, files: refusedFiles(error) }),
  );
/** Changes the next `message.send` so the engine refuses it, once its files are there. */
const refuseOnce = () => {
  let next = false;
  return {
    refuse: () => (next = true),
    rewrite(frame: Record<string, unknown>) {
      if (!next || frame.kind !== "message.send") return;
      next = false;
      (frame.payload as Record<string, unknown>).replyTo = "no-such-message";
    },
  };
};

describe("#4791: a message taken back to edit", () => {
  it("#4791: goes with all its files a day later, from a window opened since, put once", async () => {
    const t = await setUp();
    const files = await t.takenBack("seeds.txt", "beds.txt");
    const puts = frames(t.me, "file.put.begin").length;
    t.later(DAY);
    const { messageId } = await send(await t.window(t.key), t.key, "Then this", [], files);
    const sent = await until(t.me.client, () => message(t.me, t.key, messageId));
    expect(sent.files.map((file) => file.id)).toEqual(files.map((file) => file.id));
    expect(frames(t.me, "file.put.begin")).toHaveLength(puts);
  });

  it("#4791: is refused whole when one of its files is gone, which is named, and the other stays", async () => {
    const t = await setUp();
    const [seeds, beds] = await t.takenBack("seeds.txt", "beds.txt");
    // One file removed on the engine, as by another device.
    await t.me.client.call("file.drop", { fileId: seeds!.id });
    const before = texts(t.me, t.key);
    const window = await t.window(t.key);
    const { files } = await refused(send(window, t.key, "Then this", [], [seeds!, beds!]));
    expect(files).toEqual({ kept: [], missing: [{ id: seeds!.id, why: "gone" }] });
    expect(texts(t.me, t.key)).toEqual(before);
    // Added again, both go.
    const again = t.hold("seeds.txt");
    const { messageId } = await send(window, t.key, "Then this", [again], [beds!]);
    const sent = await until(t.me.client, () => message(t.me, t.key, messageId));
    expect(sent.files.map((file) => file.name)).toEqual(["seeds.txt", "beds.txt"]);
  });

  it("#4791: names every file once 30 days have passed", async () => {
    const t = await setUp();
    const files = await t.takenBack("seeds.txt", "beds.txt");
    t.later(31 * DAY);
    const answer = await refused(send(await t.window(t.key), t.key, "Then this", [], files));
    expect(answer.files?.missing).toEqual(files.map(({ id }) => ({ id, why: "gone" })));
  });

  it("#4791: sent from one window, its file never goes again from another that still shows it", async () => {
    const t = await setUp();
    const [seeds] = await t.takenBack("seeds.txt");
    const other = await t.window(t.key);
    const { messageId } = await send(t.first, t.key, "Then this", [], [seeds!]);
    await until(t.me.client, () => message(t.me, t.key, messageId));
    const answer = await refused(send(other, t.key, "Then this", [], [seeds!]));
    expect(answer).toEqual({
      words: FILE_SENT,
      files: { kept: [], missing: [{ id: seeds!.id, why: "sent" }] },
    });
    expect(texts(t.me, t.key).filter((text) => text === "Then this")).toHaveLength(1);
    // Taking its chip off there leaves the sent message whole.
    await other.apply({ type: "releaseAttachments", attachmentIds: [seeds!.id] });
    expect(message(t.me, t.key, messageId)?.files).toHaveLength(1);
    await t.me.client.read("task.file", { taskId: t.key, fileId: seeds!.id });
  });

  it("#4791: a file taken off it goes from the engine, also from a window opened since", async () => {
    const t = await setUp();
    const [seeds] = await t.takenBack("seeds.txt");
    const window = await t.window(t.key);
    await window.apply({ type: "releaseAttachments", attachmentIds: [seeds!.id] });
    await expect
      .poll(() =>
        t.me.client.read("task.file", { taskId: t.key, fileId: seeds!.id }).then(
          () => "there",
          (error: Error) => error.message,
        ),
      )
      .toBe("That file is not in the task.");
  });
});

describe("#4791: a message the engine refuses", () => {
  it("#4791: leaves its files on the engine for the draft, sent days later without going up again", async () => {
    const once = refuseOnce();
    const t = await setUp(once.rewrite);
    const [beds] = await t.takenBack("beds.txt");
    const id = t.hold("seeds.txt");
    once.refuse();
    const { files } = await refused(send(t.first, t.key, "Then this", [id], [beds!]));
    expect(files).toEqual({
      kept: [
        {
          id,
          file: {
            id: expect.any(String),
            fileName: "seeds.txt",
            mimeType: "text/plain",
            sizeBytes: 9,
          },
        },
      ],
      missing: [],
    });
    // The host's own copy is let go: only the engine's is left.
    expect(t.store.missing([id])).toEqual([id]);
    const puts = frames(t.me, "file.put.begin").length;
    // The file taken back is kept from the refusal too, not from the day it came back.
    t.later(20 * DAY);
    once.refuse();
    const kept = [files!.kept[0]!.file, beds!];
    expect((await refused(send(t.first, t.key, "Then this", [], kept))).files?.missing).toEqual([]);
    t.later(20 * DAY);
    const { messageId } = await send(await t.window(t.key), t.key, "Then this", [], kept);
    const sent = await until(t.me.client, () => message(t.me, t.key, messageId));
    expect(sent.files.map((file) => file.name)).toEqual(["seeds.txt", "beds.txt"]);
    expect(frames(t.me, "file.put.begin")).toHaveLength(puts);
  });

  it("#4791: keeps its files through a bot's weekly limit, and it goes with them once the week is over", async () => {
    const tokens = { read: 2000, reread: 0, written: 0 };
    const t = await setUp(() => {}, [{ type: "usage", of: "turn", count: { tokens } }]);
    await until(t.me.client, () =>
      t.me.client.record(t.key)?.turns.some((turn) => turn.status === "finished"),
    );
    const weekLimit = { tokens: 1000, pause: true, once: false };
    await t.me.client.command("bot.update", { botId: t.botId, weekLimit });
    const id = t.hold("seeds.txt");
    const { words, files } = await refused(send(t.first, t.key, "Then this", [id]));
    expect(words).toContain("has used its 1,000 tokens this week");
    expect(files).toMatchObject({ kept: [{ id, file: { fileName: "seeds.txt" } }], missing: [] });
    const puts = frames(t.me, "file.put.begin").length;

    t.later(8 * DAY);
    const kept = files!.kept.map(({ file }) => file);
    const { messageId } = await send(await t.window(t.key), t.key, "Then this", [], kept);
    const sent = await until(t.me.client, () => message(t.me, t.key, messageId));
    expect(sent.files.map((file) => file.name)).toEqual(["seeds.txt"]);
    expect(frames(t.me, "file.put.begin")).toHaveLength(puts);
  });

  it("#4791: on an engine from before, keeps the host's copies as ever, and still names a file gone", async () => {
    const once = refuseOnce();
    // Such an engine knows no `file.keep`.
    const t = await setUp((frame) => {
      once.rewrite(frame);
      if (frame.kind === "file.keep") frame.kind = "file.keep.unknown";
    });
    const [beds] = await t.takenBack("beds.txt");
    await t.me.client.call("file.drop", { fileId: beds!.id });
    const id = t.hold("seeds.txt");
    once.refuse();
    const { files } = await refused(send(t.first, t.key, "Then this", [id], [beds!]));
    expect(files).toEqual({ kept: [], missing: [{ id: beds!.id, why: "gone" }] });
    expect(t.store.missing([id])).toEqual([]);
    const { messageId } = await send(t.first, t.key, "Then this", [id]);
    const sent = await until(t.me.client, () => message(t.me, t.key, messageId));
    expect(sent.files.map((file) => file.name)).toEqual(["seeds.txt"]);
  });

  it("#4791: names a file only picked that the host let go, and sends nothing", async () => {
    const t = await setUp();
    const id = t.hold("seeds.txt");
    t.later(HOUR);
    const before = texts(t.me, t.key);
    expect(await refused(send(t.first, t.key, "Then this", [id]))).toEqual({
      words: FILE_NOT_KEPT,
      files: { kept: [], missing: [{ id, why: "gone" }] },
    });
    expect(texts(t.me, t.key)).toEqual(before);
  });
});
