import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type ScriptStep,
  type TurnFile,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  MAX_CONNECTION_UPLOADS,
  MAX_FILE_NAME_CHARS,
  MAX_MESSAGE_FILES,
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
  PUT_FILE_KEEP_MINUTES,
  READ_SCOPES,
  startEngine,
  UPLOAD_OPEN_MINUTES,
} from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const MINUTE = 60_000;
/** The first bytes of a PNG, and a few more: a made-up picture. */
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
const TEXT = Buffer.from("made-up notes for a test\n");
const SAY: ScriptStep[] = [{ type: "say", pieces: ["Got it"] }];

/** What each turn of the scripted agent was given, with each file's bytes as they were then. */
interface Given {
  text: string;
  files: (TurnFile & { bytes: string | null })[];
}

/** An engine in a new home with the scripted agent as `codex`. */
async function engine(
  options: {
    home?: string;
    turns?: ScriptStep[][];
    capabilities?: Partial<AgentCapabilities>;
  } = {},
) {
  const home = options.home ?? join(tempDir("engine-files-"), "home");
  const clock = manualClock();
  let released = false;
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: options.turns ?? Array.from({ length: 10 }, () => SAY),
    capabilities: options.capabilities ?? {},
    clock: {
      sleep: () =>
        released ? Promise.resolve() : new Promise<void>((resolve) => held.push(resolve)),
    },
  });
  const given: Given[] = [];
  const steered: Given[] = [];
  const seen = (text: string, files: readonly TurnFile[] = []): Given => ({
    text,
    files: files.map((file) => ({
      ...file,
      bytes: existsSync(file.path) ? readFileSync(file.path).toString("base64") : null,
    })),
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (given.push(seen(turn.text, turn.files)), session.startTurn(turn)),
        steerTurn: (steer) => (steered.push(seen(steer.text)), session.steerTurn(steer)),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock,
  });
  onTestFinished(() => started.close());
  const release = () => {
    released = true;
    for (const resolve of held.splice(0)) resolve();
  };
  return { home, clock, engine: started, given, steered, release };
}

/** The next frame `match` takes; the others are skipped. */
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
/** A command's result frame. */
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** A read's or a call's answer frame. */
async function ask(peer: Peer, t: "read" | "call", kind: string, payload: Frame): Promise<Frame> {
  const id = `a-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.t === "answer" && frame.id === id);
}

const call = (peer: Peer, kind: string, payload: Frame) => ask(peer, "call", kind, payload);

/** A bot made over the socket and ready, and a task of it. */
async function botAndTask(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const bot = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const botId = (bot.made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  return { botId, taskId: await newTask(peer, botId) };
}

async function newTask(peer: Peer, botId: string, title = "Plan"): Promise<string> {
  const task = await command(peer, "task.create", { botId, title });
  return (task.made as string[])[0] as string;
}

/** Begins an upload of `bytes`, sends it in `pieces` pieces and ends it; the end's answer. */
async function put(
  peer: Peer,
  taskId: string,
  name: string,
  bytes: Buffer,
  options: { pieces?: number; type?: string } = {},
): Promise<Frame> {
  const begun = await call(peer, "file.put.begin", {
    taskId,
    name,
    size: bytes.byteLength,
    ...(options.type === undefined ? {} : { type: options.type }),
  });
  expect(begun).toMatchObject({ ok: true });
  const { uploadId } = begun.value as { uploadId: string };
  const pieces = options.pieces ?? 1;
  const each = Math.ceil(bytes.byteLength / pieces);
  for (let offset = 0; offset < bytes.byteLength; offset += each) {
    const piece = bytes.subarray(offset, offset + each).toString("base64");
    const answer = await call(peer, "file.put.piece", { uploadId, offset, bytes: piece });
    expect(answer).toMatchObject({ ok: true });
  }
  return call(peer, "file.put.end", { uploadId });
}

/** A file put and ready to send: its id. */
async function putFile(peer: Peer, taskId: string, name: string, bytes: Buffer): Promise<string> {
  const ended = await put(peer, taskId, name, bytes);
  expect(ended).toMatchObject({ ok: true });
  return (ended.value as { fileId: string }).fileId;
}

/** All of a file's bytes, read with `task.file`. */
async function readAll(peer: Peer, taskId: string, fileId: string): Promise<Frame> {
  const chunks: Buffer[] = [];
  for (let offset = 0; ;) {
    const answer = await ask(peer, "read", "task.file", { taskId, fileId, offset });
    if (answer.ok !== true) return answer;
    const value = answer.value as { bytes: string; done: boolean; type: string; name: string };
    const chunk = Buffer.from(value.bytes, "base64");
    chunks.push(chunk);
    offset += chunk.byteLength;
    if (value.done) return { ...value, bytes: Buffer.concat(chunks).toString("base64") };
  }
}

const listed = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : []);

async function snapshot(peer: Peer, taskId: string): Promise<Frame> {
  peer.send({ t: "follow", stream: "task", taskId });
  const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
  peer.send({ t: "unfollow", stream: "task", taskId });
  return frame;
}

const messagesOf = (frame: Frame) => frame.messages as Frame[];

describe("putting a file", () => {
  it("takes a file in three pieces byte for byte, its type from its bytes", async () => {
    const { home, port } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const ended = await put(peer, taskId, "notes.txt", PICTURE, { pieces: 3, type: "text/plain" });
    expect(ended).toMatchObject({
      ok: true,
      value: { name: "notes.txt", type: "image/png", size: PICTURE.byteLength },
    });
    const fileId = (ended.value as { fileId: string }).fileId;
    expect(await readAll(peer, taskId, fileId)).toMatchObject({
      name: "notes.txt",
      type: "image/png",
      bytes: PICTURE.toString("base64"),
    });
    // Nothing is left of the upload; the store holds the file once, by its hash.
    expect(listed(join(home, "uploads"))).toEqual([]);
    expect(listed(join(home, "files"))).toHaveLength(1);
  });

  it("refuses pieces out of order, overlapping or past the size, and leaves nothing", async () => {
    const { home, port } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const cases: { offset: number; first?: Buffer; piece: Buffer; reason: string }[] = [
      { offset: 4, piece: TEXT.subarray(4, 8), reason: "Pieces go in order" },
      { offset: 2, first: TEXT.subarray(0, 4), piece: TEXT.subarray(2, 6), reason: "in order" },
      { offset: 0, piece: Buffer.concat([TEXT, TEXT]), reason: "more than the file's size" },
      { offset: 0, piece: Buffer.alloc(0), reason: "base64" },
    ];
    for (const { offset, first, piece, reason } of cases) {
      const begun = await call(peer, "file.put.begin", {
        taskId,
        name: "a.txt",
        size: TEXT.length,
      });
      const { uploadId } = begun.value as { uploadId: string };
      if (first !== undefined) {
        const bytes = first.toString("base64");
        expect(await call(peer, "file.put.piece", { uploadId, offset: 0, bytes })).toMatchObject({
          ok: true,
        });
      }
      const bytes = piece.toString("base64");
      const refused = await call(peer, "file.put.piece", { uploadId, offset, bytes });
      expect(refused.ok).toBe(false);
      expect(String(refused.reason)).toContain(reason);
      // The upload is gone with what it had.
      expect(await call(peer, "file.put.end", { uploadId })).toMatchObject({
        ok: false,
        reason: "That upload is not open.",
      });
      expect(listed(join(home, "uploads"))).toEqual([]);
    }
    expect(listed(join(home, "files"))).toEqual([]);
  });

  it("refuses an upload past a limit, and leaves nothing", async () => {
    const { home, port } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const begin = (size: number) => call(peer, "file.put.begin", { taskId, name: "a.bin", size });
    expect(await begin(MAX_SENT_FILE_BYTES + 1)).toMatchObject({ ok: false });
    // A piece larger than a piece may be.
    const big = (await begin(MAX_PUT_PIECE_BYTES + 1)).value as { uploadId: string };
    const bytes = Buffer.alloc(MAX_PUT_PIECE_BYTES + 1, 7).toString("base64");
    expect(
      await call(peer, "file.put.piece", { uploadId: big.uploadId, offset: 0, bytes }),
    ).toMatchObject({ ok: false, reason: "A piece is at most 1 MB." });
    // One connection's open uploads.
    for (let n = 0; n < MAX_CONNECTION_UPLOADS; n++) {
      expect(await begin(1)).toMatchObject({ ok: true });
    }
    expect(await begin(1)).toMatchObject({ ok: false });
    // An end before all of the file has come.
    const other = await owner(port);
    const short = await call(other, "file.put.begin", { taskId, name: "b.txt", size: 10 });
    const { uploadId } = short.value as { uploadId: string };
    const piece = TEXT.subarray(0, 4).toString("base64");
    await call(other, "file.put.piece", { uploadId, offset: 0, bytes: piece });
    expect(await call(other, "file.put.end", { uploadId })).toMatchObject({ ok: false });
    expect(listed(join(home, "files"))).toEqual([]);
    // Another connection cannot add to an upload it did not begin.
    const theirs = await call(other, "file.put.begin", { taskId, name: "c.txt", size: 4 });
    const id = (theirs.value as { uploadId: string }).uploadId;
    expect(
      await call(peer, "file.put.piece", { uploadId: id, offset: 0, bytes: piece }),
    ).toMatchObject({ ok: false, reason: "That upload is not open." });
  });

  it("refuses names with separators, '..', control characters or too long", async () => {
    const { port } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const names = [
      "a/b.txt",
      "..\\b.txt",
      "../b.txt",
      "..",
      "C:b.txt",
      "a\u0007b.txt",
      "a‮b.txt",
      "x".repeat(MAX_FILE_NAME_CHARS + 1),
      " ",
    ];
    for (const name of names) {
      const answer = await call(peer, "file.put.begin", { taskId, name, size: 1 });
      expect(answer, name).toMatchObject({ ok: false });
    }
    expect(
      await call(peer, "file.put.begin", {
        taskId,
        name: "x".repeat(MAX_FILE_NAME_CHARS),
        size: 1,
      }),
    ).toMatchObject({ ok: true });
  });

  it("leaves nothing of an upload when its connection closes, its time passes or its task goes", async () => {
    const { home, port, clock } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const half = async (on: Peer, task = taskId) => {
      const begun = await call(on, "file.put.begin", { taskId: task, name: "a.txt", size: 8 });
      const { uploadId } = begun.value as { uploadId: string };
      const bytes = TEXT.subarray(0, 4).toString("base64");
      await call(on, "file.put.piece", { uploadId, offset: 0, bytes });
      return uploadId;
    };
    const uploads = join(home, "uploads");
    const leaving = await owner(port);
    await half(leaving);
    expect(listed(uploads)).toHaveLength(1);
    leaving.socket.close();
    await vi.waitFor(() => expect(listed(uploads)).toEqual([]));

    const uploadId = await half(peer);
    clock.advance(UPLOAD_OPEN_MINUTES * MINUTE);
    expect(listed(uploads)).toEqual([]);
    expect(await call(peer, "file.put.end", { uploadId })).toMatchObject({ ok: false });

    await half(peer);
    expect(await command(peer, "task.delete", { taskId })).toMatchObject({ ok: true });
    expect(listed(uploads)).toEqual([]);
  });

  it("leaves nothing of an upload a stopped engine left", async () => {
    const home = join(tempDir("engine-files-"), "home");
    const first = await engine({ home });
    const peer = await owner(first.engine.port);
    const { taskId } = await botAndTask(peer);
    const begun = await call(peer, "file.put.begin", { taskId, name: "a.txt", size: 8 });
    const { uploadId } = begun.value as { uploadId: string };
    await call(peer, "file.put.piece", {
      uploadId,
      offset: 0,
      bytes: TEXT.subarray(0, 4).toString("base64"),
    });
    await first.engine.close();
    expect(listed(join(home, "uploads"))).toEqual([]);
    // As a run that died would leave it.
    mkdirSync(join(home, "uploads"), { recursive: true });
    writeFileSync(join(home, "uploads", uploadId), TEXT.subarray(0, 4));
    await engine({ home });
    expect(listed(join(home, "uploads"))).toEqual([]);
  });

  it("removes a file put and never sent after its time, or at once with file.drop", async () => {
    const { home, port, clock } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const kept = await putFile(peer, taskId, "kept.txt", TEXT);
    const dropped = await putFile(peer, taskId, "dropped.txt", PICTURE);
    expect(listed(join(home, "files"))).toHaveLength(2);
    expect(await call(peer, "file.drop", { fileId: dropped })).toMatchObject({ ok: true });
    expect(await readAll(peer, taskId, dropped)).toMatchObject({ ok: false });
    expect(listed(join(home, "files"))).toHaveLength(1);
    expect(await call(peer, "file.drop", { fileId: dropped })).toMatchObject({ ok: false });

    clock.advance((PUT_FILE_KEEP_MINUTES - 2) * MINUTE);
    expect(await readAll(peer, taskId, kept)).toMatchObject({ bytes: TEXT.toString("base64") });
    clock.advance(3 * MINUTE);
    expect(await readAll(peer, taskId, kept)).toMatchObject({ ok: false });
    expect(listed(join(home, "files"))).toEqual([]);
  });
});

describe("a message that carries files", () => {
  it("carries one file, several, or files and no text, in the snapshot and a follower's events", async () => {
    const { port } = await started();
    const peer = await owner(port);
    const { taskId } = await botAndTask(peer);
    const follower = await owner(port);
    follower.send({ t: "follow", stream: "task", taskId });
    await until(follower, (frame) => frame.t === "task.snapshot");

    const one = await putFile(peer, taskId, "notes.txt", TEXT);
    expect(
      await command(peer, "message.send", { taskId, text: "Read this", files: [one] }),
    ).toMatchObject({ ok: true });
    const two = [
      await putFile(peer, taskId, "a.png", PICTURE),
      await putFile(peer, taskId, "b.txt", TEXT),
    ];
    expect(await command(peer, "message.send", { taskId, files: two })).toMatchObject({ ok: true });

    const facts = (id: string, name: string, type: string, size: number) => ({
      id,
      name,
      type,
      size,
    });
    const first = [facts(one, "notes.txt", "text/plain", TEXT.length)];
    const second = [
      facts(two[0]!, "a.png", "image/png", PICTURE.length),
      facts(two[1]!, "b.txt", "text/plain", TEXT.length),
    ];
    const sent = await until(
      follower,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some(
          (event) => event.kind === "message.sent" && (event.payload as Frame).text === "",
        ),
    );
    expect(
      (sent.events as Frame[]).find((event) => event.kind === "message.sent")?.payload,
    ).toMatchObject({
      role: "person",
      text: "",
      files: second,
    });
    const shown = messagesOf(await snapshot(peer, taskId)).filter((each) => each.role === "person");
    expect(shown.map((each) => [each.text, each.files])).toEqual([
      ["Read this", first],
      ["", second],
    ]);
    // A message of files alone names its task from them.
    const task = await newTask(peer, (await botOf(peer, taskId)) as string, "");
    const alone = await putFile(peer, task, "plan.txt", TEXT);
    await command(peer, "message.send", { taskId: task, files: [alone] });
    expect((await snapshot(peer, task)).task).toMatchObject({ title: "plan.txt" });
    // The read serves a sent file's bytes as a handed-over file's.
    expect(await readAll(peer, taskId, two[0]!)).toMatchObject({
      name: "a.png",
      type: "image/png",
      bytes: PICTURE.toString("base64"),
    });
  });

  it("refuses a file that does not exist, is another task's, or was sent", async () => {
    const { port } = await started();
    const peer = await owner(port);
    const { botId, taskId } = await botAndTask(peer);
    const other = await newTask(peer, botId);
    const theirs = await putFile(peer, other, "theirs.txt", TEXT);
    const mine = await putFile(peer, taskId, "mine.txt", TEXT);
    const send = (files: unknown, text?: string) =>
      command(peer, "message.send", { taskId, files, ...(text === undefined ? {} : { text }) });
    expect(await send(["no-such-file"])).toMatchObject({
      ok: false,
      reason: "That file is not in this task.",
    });
    expect(await send([theirs])).toMatchObject({
      ok: false,
      reason: "That file is not in this task.",
    });
    expect(await send([mine, mine])).toMatchObject({ ok: false, reason: "A file is named twice." });
    expect(
      await send(Array.from({ length: MAX_MESSAGE_FILES + 1 }, (_, n) => `f${n}`)),
    ).toMatchObject({
      ok: false,
    });
    expect(await send([])).toMatchObject({ ok: false, reason: "A message needs text or a file." });
    expect(await send([mine])).toMatchObject({ ok: true });
    expect(await send([mine], "again")).toMatchObject({
      ok: false,
      reason: "That file was sent already.",
    });
    // A file a message carries stays: file.drop does not remove it.
    expect(await call(peer, "file.drop", { fileId: mine })).toMatchObject({ ok: false });
    expect(await readAll(peer, taskId, mine)).toMatchObject({ bytes: TEXT.toString("base64") });
    // The read answers a file only with its own task; anyone who reads files needs the read scope.
    expect(await readAll(peer, other, mine)).toMatchObject({ ok: false });
    expect(READ_SCOPES["task.file"]).toBe("read");
  });
});

/** The bot of a task, from the shell. */
async function botOf(peer: Peer, taskId: string): Promise<string | undefined> {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (frame) => frame.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  return (shell.tasks as Frame[]).find((task) => task.id === taskId)?.botId as string | undefined;
}

/** An engine of its own for one test, its home, port and clock. */
async function started(options: Parameters<typeof engine>[0] = {}) {
  const made = await engine(options);
  return { ...made, port: made.engine.port };
}
