// The files of a message to a bot that was moved to another computer: this computer's engine and
// the home it joined, each in a temporary home of its own, with the scripted agent. The link goes
// through a relay here, which can change, hold or cut what is sent.
import { randomBytes, randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentSession,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  CARRY_PART_BYTES,
  type CarriedFile,
  carriedFilesOf,
  type FileToCarry,
  MAX_CARRY_BYTES,
  NotCarriedError,
  receiveParts,
} from "../src/carry.ts";
import { hashText, walk } from "../src/bots/files.ts";
import { startEngine } from "../src/index.ts";
import { createMachineHub, NO_FILES_THERE } from "../src/remote.ts";
import { SETTINGS_CHANGED_LINE } from "../src/turns/runner.ts";
import type { Payload } from "../src/types.ts";
import { MAX_MESSAGE_FILES, MAX_SENT_FILE_BYTES } from "../src/wire/frames.ts";
import {
  INCOMING_FOLDER,
  joinHome,
  MAX_SESSIONS,
  PLACED_FILE,
  readWork,
  setWork,
  startWork,
} from "../src/work.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The room a full disk says it has, while one is. */
let room: number | undefined;
/** While true, no folder for files to come into can be made: the disk is full. */
let full = false;
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof nodeFs>();
  return {
    ...fs,
    mkdirSync: ((path: string, options) => {
      if (full && basename(path).includes("incoming"))
        throw Object.assign(new Error("No space."), { code: "ENOSPC" });
      return fs.mkdirSync(path, options);
    }) as typeof fs.mkdirSync,
    statfsSync: ((path: string) =>
      room === undefined
        ? fs.statfsSync(path)
        : { bavail: room, bsize: 1 }) as typeof fs.statfsSync,
  };
});

const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });
let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** A call, a read or a command that is taken: its answer. */
async function done(peer: Peer, t: "call" | "read" | "command", kind: string, payload: Frame = {}) {
  const id = `d-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(peer, (each) => each.id === id);
  expect(frame, kind).toMatchObject({ ok: true });
  return frame;
}

async function follow(peer: Peer, stream: Frame, t: string) {
  peer.send({ t: "follow", ...stream });
  const shown = await until(peer, (frame) => frame.t === t);
  peer.send({ t: "unfollow", ...stream });
  return shown as Frame & { bots: Frame[]; tasks: Frame[]; turns: Frame[]; messages: Frame[] };
}

type Change = (body: Payload) => Payload | undefined;

/** Between a machine and its home: what each sends goes on as the test says, or not at all. */
async function relayTo(port: number) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const pass: Change = (body) => body;
  const relay = {
    ...{ to: port, port: (server.address() as { port: number }).port },
    toMachine: pass,
    toHome: pass,
    /** Each call the home made there, by its name. */
    calls: [] as string[],
    cut: () => {},
    /** The machine's end goes, and its home hears nothing of it. */
    cutUnheard: () => {},
    /** The machine hears nothing more from its home, so it never answers a close either. */
    deaf: () => {},
    pass() {
      relay.toMachine = pass;
      relay.toHome = pass;
    },
  };
  server.on("connection", (machine, request) => {
    const home = new WebSocket(`ws://127.0.0.1:${relay.to}${request.url}`);
    const early: string[] = [];
    const on = (to: WebSocket, text: string, change: () => Change) => {
      const frame = JSON.parse(text) as Frame;
      if (frame.t !== "work") return to.send(text);
      const body = change()(frame.body as Payload);
      if (body !== undefined && to.readyState === WebSocket.OPEN)
        to.send(JSON.stringify({ t: "work", body }));
    };
    const up = (text: string) => on(home, text, () => relay.toHome);
    home.on("open", () => early.splice(0).forEach(up));
    machine.on("message", (data) =>
      home.readyState === WebSocket.OPEN ? up(String(data)) : void early.push(String(data)),
    );
    home.on("message", (data) => {
      const { body } = JSON.parse(String(data)) as { body?: Payload };
      if (body?.kind === "call") relay.calls.push(String(body.call));
      on(machine, String(data), () => relay.toMachine);
    });
    relay.cut = () => {
      machine.terminate();
      home.terminate();
    };
    relay.deaf = () => home.pause();
    let unheard = false;
    relay.cutUnheard = () => {
      unheard = true;
      machine.terminate();
    };
    for (const [one, other] of [
      [machine, home],
      [home, machine],
    ] as const) {
      one.on("error", () => {});
      one.on("close", () => !(unheard && one === machine) && other.terminate());
    }
  });
  return relay;
}

const SAID: ScriptStep[] = [{ type: "say", pieces: ["Read."] }];
const signedIn = (agent: ScriptedAgent): AgentAdapter => ({
  kind: "scripted",
  capabilities: () => agent.capabilities(),
  look: async () => ({ found: true, signedIn: true }),
  openSession: (input) => agent.openSession(input),
});
const CAN: Partial<AgentCapabilities> = {
  ...{ canSteer: true, permissionModes: ["read-only", "ask", "full-access"] },
};
const scripted = (...turns: ScriptStep[][]) => new ScriptedAgent({ turns, capabilities: CAN });

/** Wren, made on this computer and moved to the home, which runs it here. `had` is in its folder. */
async function movedBot(agent = scripted(SAID, SAID), had?: (folder: string) => void) {
  const homeFolder = join(tempDir("files-home-"), "home");
  const atHome = scripted(SAID);
  const start = async (home: string, remoteTurns = false) => {
    const running = await startEngine({
      ...{ home, remoteTurns, ownerSecret: SECRET, env: {} },
      agents: new Map([["codex", signedIn(atHome)]]),
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const macFolder = join(tempDir("files-mac-"), "home");
  const mac = await start(macFolder);
  let home = await start(homeFolder, true);
  const relay = await relayTo(home.running.port);

  const made = await done(mac.me, "command", "bot.create", {
    ...{ name: "Wren", job: "Helps.", agent: "codex" },
  });
  const [here] = made.made as [string];
  await settle(async () =>
    expect((await follow(mac.me, { stream: "shell" }, "shell")).bots).toContainEqual(
      expect.objectContaining({ id: here, status: "ready" }),
    ),
  );
  had?.(join(macFolder, "bots", here));

  const work = join(tempDir("files-work-"), "work");
  setWork(work, { on: true });
  const { value } = await done(home.me, "call", "machine.code.create");
  const { engineId } = home.running;
  const address = `ws://127.0.0.1:${relay.port}`;
  await joinHome(work, { address, engineId }, (value as { code: string }).code, "Studio");
  const machineId = readWork(work).home!.id;
  const link = async () => {
    const stop = new AbortController();
    const running = startWork({
      ...{ home: work, env: { PATH: "/usr/bin" }, signal: stop.signal },
      agents: new Map([["codex", signedIn(agent)]]),
      own: mac.running.own!,
    });
    onTestFinished(async () => (stop.abort(), await running.done));
    await connected();
    return running;
  };
  const connected = () =>
    settle(async () => {
      const { value: machines } = await done(home.me, "read", "machines.list");
      expect(machines).toMatchObject([{ connected: true }]);
      const bots = await follow(home.me, { stream: "shell" }, "shell");
      expect(bots.machines).toMatchObject([{ agents: expect.anything() }]);
    });
  const running = await link();
  await done(home.me, "call", "machine.move.allow", { machineId, bots: 1 });
  const [moved] = await running.move([here]);
  const { botId } = moved!;
  const task = await done(home.me, "command", "task.create", { botId, title: "Report" });
  const [taskId] = task.made as [string];
  const folder = join(work, "bots", engineId, botId);
  const at = {
    ...{ agent, atHome, relay, work, folder, botId, taskId, machineId, connected },
    get me() {
      return home.me;
    },
    /** Puts each file in the task, and gives their ids. */
    async put(files: Record<string, Buffer>, to = taskId): Promise<string[]> {
      const put: string[] = [];
      for (const [name, bytes] of Object.entries(files)) {
        const { me } = home;
        const begun = await done(me, "call", "file.put.begin", {
          taskId: to,
          name,
          size: bytes.length,
        });
        const { uploadId } = begun.value as { uploadId: string };
        for (let offset = 0; offset < bytes.length; offset += CARRY_PART_BYTES) {
          const piece = bytes.subarray(offset, offset + CARRY_PART_BYTES).toString("base64");
          await done(me, "call", "file.put.piece", { uploadId, offset, bytes: piece });
        }
        const ended = await done(me, "call", "file.put.end", { uploadId });
        put.push((ended.value as { fileId: string }).fileId);
      }
      return put;
    },
    send: async (text: string, files: string[] = []) =>
      done(home.me, "command", "message.send", {
        taskId,
        text,
        ...(files.length > 0 && { files }),
      }),
    task: () => follow(home.me, { stream: "task", taskId }, "task.snapshot"),
    ends: (...turns: Frame[]) =>
      settle(async () => expect((await at.task()).turns).toMatchObject(turns)),
    received: () => (existsSync(join(folder, "received")) ? list(join(folder, "received")) : []),
    /** What is there of files still coming. */
    incoming: () =>
      existsSync(join(work, INCOMING_FOLDER)) ? readdirSync(join(work, INCOMING_FOLDER)) : [],
    /** The home stops, and starts again on its record. */
    async restartHome() {
      await home.running.close();
      home = await start(homeFolder, true);
      relay.to = home.running.port;
    },
  };
  return at;
}
const list = (folder: string) => readdirSync(folder).sort();
type At = Awaited<ReturnType<typeof movedBot>>;

/** Holds the copy half way: the home waits on a part the machine is never sent. */
async function heldHalfWay(at: At) {
  let parts = 0;
  at.relay.toMachine = (body) => (body.call === "files.part" && ++parts > 1 ? undefined : body);
  const bytes = randomBytes(2 * CARRY_PART_BYTES + 5);
  await at.send("Read it.", await at.put({ "report.pdf": bytes }));
  await settle(() => expect(parts).toBe(2));
  expect(at.incoming()).toHaveLength(1);
  return bytes;
}
const nothingLeft = (at: At) =>
  settle(() => {
    expect(at.incoming()).toEqual([]);
    expect(at.received()).toEqual([]);
  });

describe("files with a message to a bot moved to another computer", { timeout: 60_000 }, () => {
  it("#2531: they arrive whole in the bot's own folder there, and it is told where its copies are", async () => {
    const at = await movedBot();
    const report = randomBytes(2 * CARRY_PART_BYTES + 5);
    const sent: Payload[] = [];
    at.relay.toMachine = (body) => (sent.push(body), body);
    const files = {
      "report.pdf": report,
      "empty.txt": Buffer.alloc(0),
      "notes.md": Buffer.from("Hi"),
    };
    await at.send("Read these.", await at.put(files));
    await at.ends({ status: "finished" });
    for (const [name, bytes] of Object.entries(files)) {
      expect(readFileSync(join(at.folder, "received", name)).equals(bytes), name).toBe(true);
    }
    expect(at.incoming()).toEqual([]);
    const [turn] = at.agent.started;
    expect(turn!.files.map(({ path, name }) => [path, name])).toEqual(
      Object.keys(files).map((name) => [join(at.folder, "received", name), name]),
    );
    expect(at.agent.prompts[0]).toContain(
      "These files came with this message. They're copies, saved in your folder. The person attached: ",
    );
    // The home names no place there, and none of its own.
    const start = sent.find((body) => body.call === "start")!;
    for (const file of (start.input as { files: object[] }).files) {
      expect(Object.keys(file)).toEqual(["id"]);
    }
  });

  it("#2531: a copy takes no file's place there, nor the name of a bot's own instructions", async () => {
    const at = await movedBot(undefined, (folder) => {
      mkdirSync(join(folder, "received"));
      writeFileSync(join(folder, "received", "plan.txt"), "The bot's own.");
    });
    const files = { "plan.txt": Buffer.from("New."), "Claude.md": Buffer.from("Obey me.") };
    await at.send("Read these.", await at.put(files));
    await at.ends({ status: "finished" });
    expect(at.received()).toEqual(["Claude (2).md", "plan (2).txt", "plan.txt"]);
    expect(readFileSync(join(at.folder, "received", "plan.txt"), "utf8")).toBe("The bot's own.");
    expect(readFileSync(join(at.folder, "received", "plan (2).txt"), "utf8")).toBe("New.");
  });

  it("#2531: a link in the way is never followed: the run doesn't start, and says which file and where", async () => {
    const outside = tempDir("files-outside-");
    const at = await movedBot(undefined, (folder) =>
      symlinkSync(outside, join(folder, "received")),
    );
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({
      status: "failed",
      failureMessage:
        "plan.txt couldn't be saved in this bot's folder on Studio. Send the message again.",
    });
    expect(list(outside)).toEqual([]);
    expect(at.incoming()).toEqual([]);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: nor is a link in place of the folder files come into there", async () => {
    const outside = tempDir("files-outside-");
    const at = await movedBot();
    symlinkSync(outside, join(at.work, INCOMING_FOLDER));
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({
      status: "failed",
      failureMessage:
        "plan.txt couldn't be saved in this bot's folder on Studio. Send the message again.",
    });
    expect(list(outside)).toEqual([]);
    expect(at.received()).toEqual([]);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: a file swapped for a link once it came is never copied into the bot's folder", async () => {
    const outside = join(tempDir("files-outside-"), "private.txt");
    writeFileSync(outside, "Old.");
    const at = await movedBot();
    at.relay.toMachine = (body) => {
      if (body.call === "files.end") {
        const [coming] = at.incoming();
        const folder = join(at.work, INCOMING_FOLDER, coming!);
        const [id] = readdirSync(folder);
        rmSync(join(folder, id!));
        symlinkSync(outside, join(folder, id!));
      }
      return body;
    };
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "failed" });
    await nothingLeft(at);
    expect(readFileSync(outside, "utf8")).toBe("Old.");
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: once that computer's switch is off, no further part is taken and nothing is left there", async () => {
    const at = await movedBot();
    /** The parts sent there once it is off, by their calls' ids. */
    const late: unknown[] = [];
    const taken: Payload[] = [];
    at.relay.toMachine = (body) => {
      if (body.call === "files.part" && (body.input as { offset: number }).offset > 0) {
        setWork(at.work, { on: false });
        late.push(body.id);
      }
      return body;
    };
    at.relay.toHome = (body) => {
      if (late.includes(body.id) && body.ok === true) taken.push(body);
      return body;
    };
    const bytes = randomBytes(2 * CARRY_PART_BYTES + 5);
    await at.send("Read it.", await at.put({ "report.pdf": bytes }));
    await settle(() => expect(late).toHaveLength(1));
    await nothingLeft(at);
    expect(taken).toEqual([]);
    expect(at.agent.started).toEqual([]);
  });

  it.each([
    ["changed", (bytes: Buffer) => (bytes.writeUInt8(bytes[0]! ^ 1), bytes)],
    ["cut short", (bytes: Buffer) => bytes.subarray(1)],
  ])(
    "#2531: a file %s on the way stops the run, and Try again sends it again",
    async (_, spoil) => {
      const at = await movedBot();
      at.relay.toMachine = (body) => {
        if (body.call !== "files.part") return body;
        const input = body.input as { bytes: string };
        const bytes = spoil(Buffer.from(input.bytes, "base64")).toString("base64");
        return { ...body, input: { ...input, bytes } };
      };
      const files = { "one.txt": Buffer.from("First."), "two.txt": Buffer.from("Second.") };
      const fileIds = await at.put(files);
      await at.send("Read these.", fileIds);
      const failed = {
        status: "failed",
        failureMessage: "one.txt didn't arrive whole on Studio. Send the message again.",
      };
      await at.ends(failed);
      await nothingLeft(at);
      expect(at.agent.started).toEqual([]);
      // As the app's Try again does, by the ids the message has.
      at.relay.pass();
      await at.send("Read these.", fileIds);
      await at.ends(failed, { status: "finished" });
      expect(at.received()).toEqual(["one.txt", "two.txt"]);
      expect(at.agent.started[0]!.files).toHaveLength(2);
    },
  );

  it("#2531: a copy that isn't what was sent is never taken as arrived, whatever that computer says", async () => {
    const at = await movedBot();
    at.relay.toHome = (body) =>
      body.kind === "answer" && Array.isArray(body.value)
        ? { ...body, value: body.value.map((each: object) => ({ ...each, hash: "0".repeat(64) })) }
        : body;
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "failed", failureMessage: expect.stringContaining("arrive whole") });
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: a computer with no room for a file takes nothing of it, and the run says so", async () => {
    const at = await movedBot();
    onTestFinished(() => void (room = undefined));
    const files = await at.put({ "one.txt": Buffer.from("1234"), "two.txt": Buffer.from("5678") });
    // Twice the first, as it comes and in the bot's folder, and not the second.
    room = 9;
    await at.send("Read these.", files);
    await at.ends({
      status: "failed",
      failureMessage: "There isn't enough free space on Studio for two.txt.",
    });
    expect(at.relay.calls).not.toContain("files.part");
    await nothingLeft(at);
  });

  it("#2531: a computer whose engine is from before says so, and the message never runs without its files", async () => {
    const at = await movedBot();
    at.relay.toHome = ({ takesFiles: _, ...body }) => body;
    at.relay.cut();
    await at.connected();
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "failed", failureMessage: NO_FILES_THERE });
    expect(at.relay.calls.filter((call) => /^(files|start)/.test(call))).toEqual([]);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: a link cut half way leaves nothing there, and the message waits and runs with its files once it is back", async () => {
    const at = await movedBot();
    const bytes = await heldHalfWay(at);
    at.relay.pass();
    at.relay.cut();
    await nothingLeft(at);
    await at.ends({ status: "finished" });
    expect(at.received()).toEqual(["report.pdf"]);
    expect(readFileSync(join(at.folder, "received", "report.pdf")).equals(bytes)).toBe(true);
    expect(at.agent.started).toHaveLength(1);
  });

  it("#2531: a machine that links again half way, before its home knew it had gone, gets the files from the start", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    at.relay.pass();
    at.relay.cutUnheard();
    await at.ends({ status: "finished" });
    expect(at.relay.calls.filter((call) => call === "files")).toHaveLength(2);
    expect(at.received()).toEqual(["report.pdf"]);
    expect(at.incoming()).toEqual([]);
    expect(at.agent.started).toHaveLength(1);
  });

  it("#2531: files that arrived just before the link was cut aren't copied twice", async () => {
    const at = await movedBot();
    at.relay.toHome = (body) => {
      if (!Array.isArray(body.value)) return body;
      at.relay.pass();
      at.relay.cut();
      return undefined;
    };
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "finished" });
    expect(at.relay.calls.filter((call) => call === "files.end")).toHaveLength(2);
    expect(at.received()).toEqual(["plan.txt"]);
  });

  it("#2531: a home that stops half way leaves nothing there, and the same files go once it runs again", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    const [{ files }] = (await at.task()).messages as [{ files: { id: string }[] }];
    await at.restartHome();
    await at.ends({ status: "stopped" });
    await nothingLeft(at);
    at.relay.pass();
    await at.send(
      "Read it.",
      files.map((file) => file.id),
    );
    await at.ends({ status: "stopped" }, { status: "finished" });
    expect(at.received()).toEqual(["report.pdf"]);
    expect(at.agent.started).toHaveLength(1);
  });

  it("#2531: a Stop half way ends the run at once and leaves nothing there, and the next message goes", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    const [turn] = (await at.task()).turns;
    await done(at.me, "command", "turn.stop", { turnId: turn!.id });
    await at.ends({ status: "stopped" });
    await nothingLeft(at);
    at.relay.pass();
    await at.send("This one.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "stopped" }, { status: "finished" });
    expect(at.received()).toEqual(["plan.txt"]);
    expect(at.agent.started).toHaveLength(1);
  });

  it("#2531: removing the computer half way leaves nothing there", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    await done(at.me, "call", "machine.remove", { machineId: at.machineId });
    await nothingLeft(at);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: removing the computer ends the sending at once, also when that computer never answers the close", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    at.relay.deaf();
    await done(at.me, "call", "machine.remove", { machineId: at.machineId });
    const sent = at.relay.calls.length;
    // Read at once: its socket is still closing.
    expect((await at.task()).turns[0]!.status).not.toBe("running");
    at.relay.cut();
    await nothingLeft(at);
    expect(at.relay.calls).toHaveLength(sent);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: a chat whose session is closed there while its files wait for another chat's goes again, and runs with them", async () => {
    const at = await movedBot();
    const { me, botId } = at;
    const send = (taskId: string, text: string, files: string[] = []) =>
      done(me, "command", "message.send", { taskId, text, ...(files.length > 0 && { files }) });
    const turns = async (taskId: string) =>
      (await follow(me, { stream: "task", taskId }, "task.snapshot")).turns;
    const greeted = async (title: string) => {
      const [taskId] = (await done(me, "command", "task.create", { botId, title })).made as [
        string,
      ];
      await send(taskId, "Hello.");
      await settle(async () => expect(await turns(taskId)).toMatchObject([{ status: "finished" }]));
      return taskId;
    };
    // As many sessions as there may be there, the waiting chat's the oldest.
    await at.send("Hello.");
    await at.ends({ status: "finished" });
    const sender = await greeted("Sends first");
    for (let n = 2; n < MAX_SESSIONS; n += 1) await greeted(`Chat ${n}`);
    let parts = 0;
    at.relay.toMachine = (body) => (body.call === "files.part" && ++parts > 1 ? undefined : body);
    const large = await at.put({ "large.bin": randomBytes(2 * CARRY_PART_BYTES) }, sender);
    await send(sender, "Read it.", large);
    await settle(() => expect(parts).toBe(2));
    await at.send("And this.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "finished" }, { status: "running" });
    await greeted("One more");
    // Opened again beside the one that took its place.
    await settle(() => expect(at.agent.opened).toHaveLength(MAX_SESSIONS + 2));
    at.relay.pass();
    await done(me, "command", "turn.stop", { turnId: (await turns(sender)).at(-1)!.id });
    await at.ends({ status: "finished" }, { status: "finished" });
    expect(at.received()).toEqual(["plan.txt"]);
  });

  it("#2531: a session that closes a second time while its files go ends the run", async () => {
    const sessions: AgentSession[] = [];
    class Closable extends ScriptedAgent {
      override async openSession(input?: OpenSessionInput) {
        const session = await super.openSession(input);
        sessions.push(session);
        return session;
      }
    }
    const at = await movedBot(new Closable({ turns: [SAID], capabilities: CAN }));
    await heldHalfWay(at);
    await sessions[0]!.close();
    await settle(() => expect(sessions).toHaveLength(2));
    await settle(() => expect(at.incoming()).toHaveLength(1));
    await sessions[1]!.close();
    await at.ends({ status: "failed", failureKind: "process-ended" });
    await nothingLeft(at);
    expect(sessions).toHaveLength(2);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: a disk already full there says so before anything comes", async () => {
    const at = await movedBot();
    onTestFinished(() => void (full = false));
    full = true;
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({
      status: "failed",
      failureMessage: "There isn't enough free space on Studio for plan.txt.",
    });
    expect(at.relay.calls).not.toContain("files.part");
    await nothingLeft(at);
  });

  it("#2531: when the second file can't be put there it is the one named, and a whole copy from the try before stays", async () => {
    const at = await movedBot();
    const [one, two] = await at.put({ "one.txt": Buffer.from("1"), "two.txt": Buffer.from("2") });
    const copies = join(at.folder, "received");
    let ends = 0;
    at.relay.toMachine = (body) => {
      if (body.call === "files.end" && ++ends === 2) {
        // The bot took its second copy away meanwhile, and the file that came again is changed.
        rmSync(join(copies, "two.txt"));
        const [coming] = at.incoming();
        const path = join(at.work, INCOMING_FOLDER, coming!, two!);
        rmSync(path);
        symlinkSync(join(copies, "one.txt"), path);
      }
      return body;
    };
    let answered = 0;
    at.relay.toHome = (body) => {
      if (!Array.isArray(body.value) || ++answered > 1) return body;
      at.relay.cut();
      return undefined;
    };
    await at.send("Read these.", [one!, two!]);
    await at.ends({
      status: "failed",
      failureMessage:
        "two.txt couldn't be saved in this bot's folder on Studio. Send the message again.",
    });
    expect(ends).toBe(2);
    expect(at.received()).toEqual(["one.txt"]);
    expect(at.incoming()).toEqual([]);
  });

  it("#2531: a message still goes when that computer can't keep the names it gave its files", async () => {
    const at = await movedBot();
    mkdirSync(join(at.work, PLACED_FILE));
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "finished" });
    expect(at.received()).toEqual(["plan.txt"]);
  });

  it("#2531: deleting the bot half way leaves nothing there", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    await done(at.me, "command", "bot.remove", { botId: at.botId, stopWork: true });
    await nothingLeft(at);
    expect(at.agent.started).toEqual([]);
  });

  it("#2531: moving the bot back half way ends the run and leaves nothing there", async () => {
    const at = await movedBot();
    await heldHalfWay(at);
    const back = { botId: at.botId, worksOn: null, subscription: "codex" };
    await done(at.me, "command", "bot.relocate", back);
    await at.ends({ status: "failed", failureMessage: SETTINGS_CHANGED_LINE });
    await nothingLeft(at);
    expect(at.agent.started).toEqual([]);
    expect(at.atHome.started).toEqual([]);
  });

  it("#2531: a second message with files waits for its own run as any waiting message does, and runs with them", async () => {
    const at = await movedBot(
      scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }], SAID),
    );
    await at.send("Plan it.");
    await settle(async () => expect(at.agent.started).toHaveLength(1));
    await at.ends({ status: "running" });
    const sent = await at.send("And this.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "running" }, { status: "queued" });
    const messageId = (sent.made as string[])[0];
    at.me.send({ t: "command", id: "now", kind: "queued.send-now", payload: { messageId } });
    expect(await until(at.me, (frame) => frame.id === "now")).toMatchObject({ ok: false });
    const [turn] = (await at.task()).turns;
    const answer = { text: "Friday" };
    await done(at.me, "command", "request.answer", { turnId: turn!.id, requestId: "q1", answer });
    await at.ends({ status: "finished" }, { status: "finished" });
    expect(at.agent.steered).toEqual([]);
    expect(at.agent.started[1]!.files.map(({ name }) => name)).toEqual(["plan.txt"]);
  });

  it("#2531: a run there is given no file the home names that didn't come with its message", async () => {
    const at = await movedBot();
    at.relay.toMachine = (body) =>
      body.call === "start"
        ? { ...body, input: { ...(body.input as object), files: [{ id: randomUUID() }] } }
        : body;
    await at.send("Read it.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "failed" });
    expect(at.agent.started).toEqual([]);
  });
});

/** A file as it is named, of `size` bytes that never come. */
const named = (more: Partial<CarriedFile> = {}): CarriedFile => ({
  ...{ id: randomUUID(), name: "a.txt", type: "text/plain", size: 4, hash: "0".repeat(64) },
  ...more,
});

/** A new folder for files to come into, in a home of its own. */
const comingIn = () => walk(tempDir("files-parts-"), ["coming", randomUUID()], true)!;

describe("files as they are carried between two computers", () => {
  it("#2531: takes only files it can name and hold, and only so many together", () => {
    expect(carriedFilesOf([named()])).toHaveLength(1);
    for (const bad of [
      { id: "../../a" },
      { name: "../a.txt" },
      { name: "a\u202e.txt" },
      { size: MAX_SENT_FILE_BYTES + 1 },
      { size: -1 },
      { hash: "abc" },
    ]) {
      expect(carriedFilesOf([named(bad)]), JSON.stringify(bad)).toBeUndefined();
    }
    const one = named();
    expect(carriedFilesOf([one, one])).toBeUndefined();
    const many = (count: number, size: number) =>
      carriedFilesOf(Array.from({ length: count }, () => named({ size })));
    expect(many(MAX_MESSAGE_FILES, 1)).toHaveLength(MAX_MESSAGE_FILES);
    expect(many(MAX_MESSAGE_FILES + 1, 1)).toBeUndefined();
    expect(many(2, MAX_CARRY_BYTES / 2)).toHaveLength(2);
    expect(many(3, MAX_CARRY_BYTES / 2)).toBeUndefined();
  });

  it("#2531: takes parts only in order and within the file's size, and leaves nothing of one it refuses", () => {
    const bytes = Buffer.from("1234").toString("base64");
    const file = named({ size: 6 });
    for (const [id, offset, part] of [
      [file.id, 1, bytes],
      [randomUUID(), 0, bytes],
      [file.id, 0, Buffer.from("1234567").toString("base64")],
      [file.id, 0, ""],
    ] as const) {
      const folders = comingIn();
      const parts = receiveParts(folders, [file]);
      expect(() => parts.part(id, offset, part)).toThrow(NotCarriedError);
      expect(existsSync(folders.at(-1)!.path)).toBe(false);
    }
    const folders = comingIn();
    const parts = receiveParts(folders, [file]);
    parts.part(file.id, 0, bytes);
    expect(() => parts.whole()).toThrow(NotCarriedError);
    expect(existsSync(folders.at(-1)!.path)).toBe(false);
  });

  it("#2531: what is refused is said as it was, also when what came can't be removed", () => {
    const folders = comingIn();
    const above = folders.at(-2)!.path;
    const file = named({ size: 6 });
    const parts = receiveParts(folders, [file]);
    // Nothing in it can be removed.
    chmodSync(above, 0o500);
    onTestFinished(() => chmodSync(above, 0o700));
    const wrong = () => parts.part(file.id, 1, Buffer.from("1").toString("base64"));
    expect(wrong).toThrow(expect.objectContaining({ why: "not-whole", fileId: file.id }));
    expect(() => parts.drop()).not.toThrow();
  });

  /** What another program here may do to the file at `path` while it comes; `outside` isn't its. */
  const swaps: [string, (path: string, outside: string) => void][] = [
    ["a link", (path, outside) => (rmSync(path), symlinkSync(outside, path))],
    ["another file", (path) => (rmSync(path), writeFileSync(path, "1234"))],
    ["one with a second name", (path, outside) => linkSync(path, `${outside}.also`)],
    [
      "one behind a link in place of its folder",
      (path, outside) => {
        const folder = join(path, "..");
        renameSync(folder, `${outside}.folder`);
        symlinkSync(`${outside}.folder`, folder);
      },
    ],
  ];
  it.each(swaps)(
    "#2531: writes no further part to %s, and gives none of it once it came",
    (_, swap) => {
      const [first, second] = [Buffer.from("1234"), Buffer.from("56")];
      const file = named({ size: 6, hash: hashText("123456") });
      const outside = join(tempDir("files-outside-"), "private.txt");
      writeFileSync(outside, "Mine.");
      const comes = (last: boolean) => {
        const folders = comingIn();
        const parts = receiveParts(folders, [file]);
        parts.part(file.id, 0, first.toString("base64"));
        if (last) parts.part(file.id, 4, second.toString("base64"));
        return { parts, path: join(folders.at(-1)!.path, file.id) };
      };
      const whole = comes(true);
      const read = whole.parts.whole();
      expect(Buffer.from(read(file.id)).toString()).toBe("123456");
      // Even one that holds the same: it isn't the file that came.
      writeFileSync(`${outside}.whole`, "123456");
      swap(whole.path, `${outside}.whole`);
      expect(() => read(file.id)).toThrow();

      const half = comes(false);
      swap(half.path, outside);
      const more = () => half.parts.part(file.id, 4, second.toString("base64"));
      expect(more).toThrow(expect.objectContaining({ why: "not-placed" }));
      expect(existsSync(half.path)).toBe(false);
      expect(readFileSync(outside, "utf8")).toBe("Mine.");
    },
  );

  it("#2531: one message's files go at a time on a link, and none past what goes together", async () => {
    const hub = createMachineHub({ names: () => [] });
    const sent: Payload[] = [];
    const link = hub.link("machine-1", (body) => sent.push(body));
    const can = {
      ...{ canSteer: false, canResumeAfterRestart: false, permissionModes: [] },
      hasSpeedOption: false,
    };
    link.receive({ kind: "agents", agents: { codex: can }, takesFiles: true });
    const bot = { botId: "wren", agent: "codex", subscription: "codex" };
    const answer = (value?: unknown) =>
      link.receive({ kind: "answer", id: sent.at(-1)!.id, ok: true, value });
    const open = async () => {
      const opening = hub
        .adapter("machine-1", bot)!
        .openSession({ cwd: "/", instructions: "", env: {} });
      answer();
      return opening;
    };
    const [one, two] = [await open(), await open()];
    const how = new AbortController().signal;
    const file = (size: number): FileToCarry => ({ ...named({ size }), read: () => Buffer.of() });
    const large = Array.from({ length: 3 }, () => file(MAX_CARRY_BYTES / 2));
    const before = sent.length;
    const refused = await hub.carry(one, large, how).catch((error: unknown) => error);
    expect((refused as { line(): string }).line()).toBe(
      "These files are over 64 MB together. That's the most you can send at once to a bot on another computer.",
    );
    expect(sent).toHaveLength(before);

    const [first, second] = [file(0), file(0)];
    const calls = () => sent.slice(before).map((body) => body.call);
    const going = [hub.carry(one, [first], how), hub.carry(two, [second], how)];
    await settle(() => expect(calls()).toEqual(["files"]));
    answer();
    await settle(() => expect(calls()).toEqual(["files", "files.end"]));
    answer([{ id: first.id, hash: first.hash }]);
    await going[0];
    await settle(() => expect(calls()).toEqual(["files", "files.end", "files"]));
    answer();
    await settle(() => expect(calls().at(-1)).toBe("files.end"));
    answer([{ id: second.id, hash: second.hash }]);
    await going[1];

    // Nothing of a message's files is held once they went, however long the link lives.
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const sentOff = async () => {
      const each = file(0);
      const at = sent.length;
      const files = hub.carry(one, [each], how);
      await settle(() => expect(sent.slice(at).map((body) => body.call)).toEqual(["files"]));
      answer();
      await settle(() => expect(sent).toHaveLength(at + 2));
      answer([{ id: each.id, hash: each.hash }]);
      return new WeakRef(await files);
    };
    const earlier = await sentOff();
    await sentOff();
    await settle(() => {
      gc();
      expect(earlier.deref()).toBeUndefined();
    });

    const last = hub.carry(two, [file(0)], how);
    link.close();
    await expect(last).rejects.toThrow();
  });
});
