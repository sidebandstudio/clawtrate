// The files of a message to a bot that was moved to another computer, and the files that bot sends
// the person: this computer's engine and the home it joined, each in a temporary home of its own,
// with the scripted agent. The link goes through a relay here, which can change, hold or cut what is
// sent.
import { randomBytes, randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import type * as nodeHttp from "node:http";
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
  truncateSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  ENGINE_TICKET,
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentSession,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
import type * as offers from "../src/offer.ts";
import {
  BYTES_A_DAY,
  dailyCount,
  FILES_A_DAY,
  NotTakenError,
  offerFile,
  TAKE_MS,
} from "../src/offer.ts";
import { RECORD } from "../src/record-copy.ts";
import { createMachineHub, NO_FILES_THERE } from "../src/remote.ts";
import { TOOLS_RULES } from "../src/tools/index.ts";
import { CALL_OFFER_HEADER } from "../src/tools/server.ts";
import { FILES_ELSEWHERE } from "../src/tools/tool.ts";
import { SETTINGS_CHANGED_LINE } from "../src/turns/runner.ts";
import type { Payload } from "../src/types.ts";
import { MAX_MESSAGE_FILES, MAX_SENT_FILE_BYTES, MAX_TASK_FILE_BYTES } from "../src/wire/frames.ts";
import {
  INCOMING_FOLDER,
  joinHome,
  MAX_SESSIONS,
  PLACED_FILE,
  readWork,
  RECONNECT_MAX_MS,
  setWork,
  startWork,
  type WorkClock,
} from "../src/work.ts";
import { addPerson } from "./helpers.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The room a full disk says it has, while one is. */
let room: number | undefined;
/** While true, no folder for files to come into can be made: the disk is full. */
let full = false;
/** What runs around each open and look at a path, while a test sets it. */
let around: (<T>(path: string, look: () => T) => T) | undefined;
const looking = <T>(path: string, look: () => T): T =>
  around === undefined ? look() : around(path, look);
/** Every computer has sent here all it can today. */
let sentAll = false;
vi.mock("../src/offer.ts", async (original) => {
  const offer = await original<typeof offers>();
  const dailyCount: typeof offer.dailyCount = (now) => {
    const mayCome = offer.dailyCount(now);
    return (...asked) => !sentAll && mayCome(...asked);
  };
  return { ...offer, dailyCount };
});
/** The word the home put with the last call of a file, or the one it puts with each from now on. */
const words: { last?: string; again?: string } = {};
vi.mock("node:http", async (original) => {
  const http = await original<typeof nodeHttp>();
  const request = ((url: string, options: nodeHttp.RequestOptions, ...then: []) => {
    const headers = options.headers as Record<string, string> | undefined;
    const word = headers?.[CALL_OFFER_HEADER];
    if (word !== undefined) headers![CALL_OFFER_HEADER] = words.again ?? (words.last = word);
    return http.request(url, options, ...then);
  }) as typeof http.request;
  return { ...http, request };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof nodeFs>();
  return {
    ...fs,
    mkdirSync: ((path: string, options) => {
      if (full && basename(path).includes("incoming"))
        throw Object.assign(new Error("No space."), { code: "ENOSPC" });
      return fs.mkdirSync(path, options);
    }) as typeof fs.mkdirSync,
    openSync: ((path: string, ...how: [number]) =>
      looking(path, () => fs.openSync(path, ...how))) as typeof fs.openSync,
    lstatSync: ((path: string, ...how: []) =>
      looking(path, () => fs.lstatSync(path, ...how))) as typeof fs.lstatSync,
    statfsSync: ((path: string) =>
      room === undefined
        ? fs.statfsSync(path)
        : { bavail: room, bsize: 1 }) as typeof fs.statfsSync,
  };
});

const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });
/** The computer dials its home again soon: only its pauses between dials are this short. */
const dialsSoon: WorkClock = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms <= RECONNECT_MAX_MS ? 20 : ms);
    return () => clearTimeout(timer);
  },
};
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
    /** Its home is from before it took a file from there. */
    olderHome: false,
    /** Sends the machine `body` as its home would. */
    say: (_body: Payload) => {},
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
    // A ping goes through to the machine: the relay never answers one in its place.
    const home = new WebSocket(`ws://127.0.0.1:${relay.to}${request.url}`, { autoPong: false });
    home.on("ping", (value) => machine.readyState === WebSocket.OPEN && machine.ping(value));
    machine.on("pong", (value) => home.readyState === WebSocket.OPEN && home.pong(value));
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
      const { body, ...frame } = JSON.parse(String(data)) as { body?: Payload; t: string };
      if (frame.t === "welcome" && relay.olderHome) {
        return machine.send(JSON.stringify({ ...frame, takesFiles: undefined }));
      }
      if (body?.kind === "call") relay.calls.push(String(body.call));
      on(machine, String(data), () => relay.toMachine);
    });
    relay.cut = () => {
      machine.terminate();
      home.terminate();
    };
    relay.deaf = () => home.pause();
    relay.say = (body) => machine.send(JSON.stringify({ t: "work", body }));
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
async function movedBot(
  agent = scripted(SAID, SAID),
  had?: (folder: string) => void,
  atHome = scripted(SAID),
) {
  const homeFolder = join(tempDir("files-home-"), "home");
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
      clock: dialsSoon,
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
    ...{ agent, atHome, relay, work, folder, homeFolder, botId, taskId, machineId, connected },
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
    /** The files the task holds, as the person sees them. */
    sent: async () =>
      (await at.task()).messages.flatMap(({ file }) => (file ? [file as Frame] : [])),
    /** The home stops, and starts again on its record, which `change` may write to. */
    async restartHome(change?: (homeFolder: string) => void) {
      await home.running.close();
      change?.(homeFolder);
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

  it("#8361: an older computer gets a warning without a list of given files", async () => {
    const at = await movedBot();
    await done(at.me, "call", "bot.reference.add", {
      botId: at.botId,
      name: "trip.txt",
      text: "Train at 9.",
    });
    at.relay.toHome = ({ checksReferences: _, ...body }) => body;
    const sent: Payload[] = [];
    at.relay.toMachine = (body) => (sent.push(body), body);
    at.relay.cut();
    await at.connected();
    await at.send("Hello.");
    await at.ends({ status: "finished" });
    const open = sent.find((body) => body.kind === "open");
    expect(open).not.toHaveProperty("references");
    const { instructions } = at.agent.opened[0]!;
    expect(instructions).toContain("Don't say you checked a file you haven't opened.");
    expect(instructions).not.toContain("trip.txt");
  });

  it("#9021: an older computer still runs a bot given a file with a name it can't read, and the bot is told what isn't known", async () => {
    const at = await movedBot();
    await done(at.me, "call", "bot.reference.add", {
      botId: at.botId,
      name: "履歴書.txt",
      text: "Ten years at sea.",
    });
    const sent: Payload[] = [];
    at.relay.toMachine = (body) => (sent.push(body), body);
    await at.send("Hello.");
    await at.ends({ status: "finished" });
    const opens = () => sent.filter((body) => body.kind === "open");
    expect(opens()[0]).toMatchObject({ references: [{ name: "履歴書.txt" }] });

    at.relay.toHome = ({ givenNames: _, ...body }) => body;
    at.relay.cut();
    await at.connected();
    await at.send("Hello again.");
    await vi.waitFor(() => expect(at.agent.opened).toHaveLength(2));
    expect(opens().at(-1)).not.toHaveProperty("references");
    const { instructions } = at.agent.opened[1]!;
    expect(instructions).toContain("Don't say you checked a file you haven't opened.");
    expect(instructions).not.toContain("履歴書");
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
    // The first run goes on until `going`. A script starts over in a new session, so the second run
    // finishes in either.
    const going = Promise.withResolvers<void>();
    const turns: ScriptStep[][] = [[{ type: "pause", ms: 1 }], SAID];
    const clock = { sleep: () => going.promise };
    const at = await movedBot(new ScriptedAgent({ turns, capabilities: CAN, clock }));
    await at.send("Plan it.");
    await settle(async () => expect(at.agent.started).toHaveLength(1));
    await at.ends({ status: "running" });
    const sent = await at.send("And this.", await at.put({ "plan.txt": Buffer.from("New.") }));
    await at.ends({ status: "running" }, { status: "queued" });
    const messageId = (sent.made as string[])[0];
    at.me.send({ t: "command", id: "now", kind: "queued.send-now", payload: { messageId } });
    expect(await until(at.me, (frame) => frame.id === "now")).toMatchObject({ ok: false });
    going.resolve();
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

const REPORT = "out/report.pdf";
const sendFile = (path = REPORT, id = "t1"): ScriptStep => ({
  ...{ type: "tool", id, tool: "send_file", input: { path, caption: "The report" }, tell: true },
});
const WAITS: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }];

/** Wren, moved, whose first run sends `REPORT`, already in its folder there. */
async function sender(bytes = Buffer.from("%PDF-1.7 Report"), ...turns: ScriptStep[][]) {
  const at = await movedBot(scripted(...(turns.length > 0 ? turns : [[sendFile()], SAID])));
  mkdirSync(join(at.folder, "out"));
  writeFileSync(join(at.folder, REPORT), bytes);
  return Object.assign(at, {
    bytes,
    path: join(at.folder, REPORT),
    /** The parts the home asked for. */
    parts: () => at.relay.calls.filter((call) => call === "file.part").length,
    /** What the bot said last: what its call was answered. */
    told: async () => (await at.task()).messages.findLast(({ file, line }) => !file && !line)?.text,
    /** What the home keeps of files, in its store. */
    kept: () =>
      existsSync(join(at.homeFolder, "files")) ? list(join(at.homeFolder, "files")) : [],
  });
}
type Sender = Awaited<ReturnType<typeof sender>>;
const large = () => randomBytes(2 * CARRY_PART_BYTES + 5);

/** Nothing came, and the bot was told `why`. */
async function refusedAs(at: Sender, why: string) {
  await at.ends({ status: "finished" });
  expect(await at.told()).toBe(why);
  await nothingCame(at);
}
async function nothingCame(at: Sender) {
  expect(await at.sent()).toEqual([]);
  expect(at.kept()).toEqual([]);
}
/** Runs `then` once the home has the first part, before that computer hears it ask for the next. */
const afterFirstPart = (at: Sender, then: (body: Payload) => Payload | undefined) =>
  void (at.relay.toMachine = (body) =>
    body.call === "file.part" && (body.input as { offset: number }).offset > 0 ? then(body) : body);
/** The home waits for the second part, which that computer never hears it ask for. */
async function heldComing(at: Sender) {
  let held: Payload | undefined;
  afterFirstPart(at, (body) => void (held = body));
  await at.send("Send it.");
  await settle(() => expect(held).toBeDefined());
  return held!;
}
/** What that computer answers when asked for `body`, as if by its home, which never hears it. */
async function asked(at: Sender, body: Payload) {
  const id = randomUUID();
  const { toHome } = at.relay;
  let answer: Payload | undefined;
  at.relay.toHome = (each) => (each.id === id ? void (answer = each) : toHome(each));
  at.relay.say({ kind: "call", call: "file.part", ...body, id });
  await settle(() => expect(answer).toBeDefined());
  at.relay.toHome = toHome;
  return answer!;
}

/** Starts a run that waits, and gives what sends a file in it, as the bot's program would. */
async function calls(at: Sender) {
  await at.send("Send it.");
  await settle(() => expect(at.agent.started).toHaveLength(1));
  const call = await toolCall(at.agent);
  return (path: string) => call("send_file", { path });
}

async function toolCall(agent: ScriptedAgent) {
  const { url, bearerToken, ticket } = agent.opened[0]!.toolServer!;
  const client = new Client({ name: "test", version: "1" });
  const requestInit = { headers: { Authorization: `Bearer ${bearerToken}` } };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit }));
  onTestFinished(() => client.close());
  return (name: string, args: Frame) => {
    const _meta = { [ENGINE_TICKET]: ticket!(agent.started[0]!.turnId, `item-${++ids}`) };
    return client.callTool({ name, arguments: args, _meta });
  };
}

/** Ada at home, with a run open to send files to Wren on Studio. */
async function homeSender(permissions: "ask" | "full" = "full") {
  const at = await movedBot(undefined, undefined, scripted(WAITS));
  const made = await done(at.me, "command", "bot.create", {
    name: "Ada",
    job: "Helps.",
    agent: "codex",
    permissions,
  });
  const [botId] = made.made as [string];
  const task = await done(at.me, "command", "task.create", { botId, title: "Send" });
  const [taskId] = task.made as [string];
  await done(at.me, "command", "message.send", { taskId, text: "Tell Wren." });
  await settle(() => expect(at.atHome.started).toHaveLength(1));
  const call = await toolCall(at.atHome);
  const folder = join(at.homeFolder, "bots", botId);
  writeFileSync(join(folder, "notes.txt"), "First.");
  const send = async (files = ["notes.txt"]) => {
    const result = await call("message_bot", { bot: "Wren", message: "Read these.", files });
    const [said, started] = result.content as [{ text: string }, { uri: string }?];
    return { text: said.text, taskId: started?.uri.split("/").at(-1) };
  };
  const snapshot = (id: string) => follow(at.me, { stream: "task", taskId: id }, "task.snapshot");
  const cards = async () =>
    ((await snapshot(taskId)).requests as Frame[]).filter((r) => r.kind === "approval");
  return { at, botId, folder, send, snapshot, cards };
}

async function away(at: At) {
  setWork(at.work, { on: false });
  at.relay.cut();
  await settle(async () => {
    const { value } = await done(at.me, "read", "machines.list");
    expect(value).toMatchObject([{ connected: false }]);
  });
}

describe("a bot at home sends files to another computer", { timeout: 60_000 }, () => {
  it("#8364: the card names the files and the approved copies wait for the computer, which gets them once as another bot's", async () => {
    const { at, botId, folder, send, snapshot, cards } = await homeSender("ask");
    await done(at.me, "call", "connection.understands", { files: true });
    await away(at);
    const bytes = large();
    writeFileSync(join(folder, "report.pdf"), bytes);
    const sending = send(["notes.txt", "report.pdf"]);
    const card = await settle(async () => {
      const shown = await cards();
      expect(shown).toMatchObject([
        {
          status: "open",
          files: [
            { name: "notes.txt", size: 6 },
            { name: "report.pdf", size: bytes.length },
          ],
        },
      ]);
      return shown[0]!;
    });
    await done(at.me, "command", "request.answer", {
      turnId: card.turnId,
      requestId: card.id,
      answer: { optionId: "allow_once" },
    });
    const { taskId, text } = await sending;
    expect(text).toBe(`Started task ${taskId} of Wren.`);
    const waiting = await snapshot(taskId!);
    expect(waiting.messages).toMatchObject([{ fromBot: botId, files: card.files }]);
    expect(waiting.turns).toMatchObject([{ status: "queued" }]);
    expect(at.agent.started).toEqual([]);
    writeFileSync(join(folder, "notes.txt"), "Later.");
    rmSync(join(folder, "report.pdf"));
    setWork(at.work, { on: true });
    await settle(async () =>
      expect((await snapshot(taskId!)).turns).toMatchObject([{ status: "finished" }]),
    );
    expect(at.received()).toEqual(["notes.txt", "report.pdf"]);
    expect(at.agent.started).toHaveLength(1);
    const [turn] = at.agent.started;
    expect(turn!.files).toMatchObject(
      ["notes.txt", "report.pdf"].map((name) => ({
        name,
        path: join(at.folder, "received", name),
        fromBot: true,
      })),
    );
    expect(readFileSync(turn!.files[0]!.path, "utf8")).toBe("First.");
    expect(readFileSync(turn!.files[1]!.path).equals(bytes)).toBe(true);
    expect(at.agent.prompts[0]).toContain("The bot that sent this message sent these files");
    expect(at.agent.prompts[0]).not.toContain("The person attached");
  });

  it("#8364: a file changed while the card is up gets no message or copy on the other computer", async () => {
    const { at, folder, send, cards } = await homeSender("ask");
    const sending = send();
    const card = await settle(async () => {
      const shown = await cards();
      expect(shown).toMatchObject([{ status: "open" }]);
      return shown[0]!;
    });
    writeFileSync(join(folder, "notes.txt"), "Later.");
    await done(at.me, "command", "request.answer", {
      turnId: card.turnId,
      requestId: card.id,
      answer: { optionId: "allow_once" },
    });
    expect(await sending).toEqual({
      text: expect.stringContaining("notes.txt changed after the person was asked"),
    });
    expect(at.relay.calls).not.toContain("files");
    expect(at.agent.started).toEqual([]);
  });

  it("#8364: a yes to a message for a bot at home sends nothing once the bot works on another computer", async () => {
    const { at, send, cards } = await homeSender("ask");
    const { me, botId } = at;
    const relocate = (worksOn: string | null) =>
      done(me, "command", "bot.relocate", { botId, worksOn, subscription: "codex" });
    await relocate(null);
    const sending = send();
    const card = await settle(async () => {
      const shown = await cards();
      expect(shown).toMatchObject([{ status: "open" }]);
      return shown[0]!;
    });
    await relocate(at.machineId);
    await done(at.me, "command", "request.answer", {
      turnId: card.turnId,
      requestId: card.id,
      answer: { optionId: "allow_once" },
    });
    expect((await sending).taskId).toBeUndefined();
    expect(at.relay.calls).not.toContain("files");
  });

  it("#8364: a dropped link leaves no partial file and the same bot message runs once after reconnecting", async () => {
    const { at, folder, send, snapshot } = await homeSender();
    const bytes = large();
    writeFileSync(join(folder, "report.pdf"), bytes);
    let parts = 0;
    at.relay.toMachine = (body) => (body.call === "files.part" && ++parts > 1 ? undefined : body);
    const { taskId } = await send(["report.pdf"]);
    await settle(() => expect(parts).toBe(2));
    expect(at.incoming()).toHaveLength(1);
    await away(at);
    await nothingLeft(at);
    expect(at.agent.started).toEqual([]);
    await settle(async () =>
      expect((await snapshot(taskId!)).turns).toMatchObject([{ status: "queued" }]),
    );
    at.relay.pass();
    setWork(at.work, { on: true });
    await settle(async () =>
      expect((await snapshot(taskId!)).turns).toMatchObject([{ status: "finished" }]),
    );
    expect(at.agent.started).toHaveLength(1);
    expect(at.received()).toEqual(["report.pdf"]);
    expect(readFileSync(at.agent.started[0]!.files[0]!.path).equals(bytes)).toBe(true);
  });

  it.each(["home", "to a third computer"])(
    "#8364: a bot moved %s while a message waits gets its files only on the original computer",
    async (where) => {
      const { at, send, snapshot } = await homeSender();
      await away(at);
      const { taskId } = await send();
      const third = scripted(SAID);
      let worksOn: string | null = null;
      if (where !== "home") {
        const home = join(tempDir("files-third-"), "work");
        setWork(home, { on: true });
        const { value } = await done(at.me, "call", "machine.code.create");
        const address = `ws://127.0.0.1:${at.relay.to}`;
        const { engineId } = readWork(at.work).home!;
        await joinHome(home, { address, engineId }, (value as { code: string }).code, "Office");
        worksOn = readWork(home).home!.id;
        const stop = new AbortController();
        const running = startWork({
          home,
          agents: new Map([["codex", signedIn(third)]]),
          env: {},
          signal: stop.signal,
        });
        onTestFinished(async () => (stop.abort(), await running.done));
        await settle(async () =>
          expect((await follow(at.me, { stream: "shell" }, "shell")).machines).toContainEqual(
            expect.objectContaining({ id: worksOn, agents: expect.anything() }),
          ),
        );
      }
      await done(at.me, "command", "bot.relocate", {
        botId: at.botId,
        worksOn,
        subscription: "codex",
      });
      expect((await snapshot(taskId!)).turns).toMatchObject([{ status: "queued" }]);
      setWork(at.work, { on: true });
      await settle(async () =>
        expect((await snapshot(taskId!)).turns).toMatchObject([{ status: "finished" }]),
      );
      expect(at.received()).toEqual(["notes.txt"]);
      expect(at.agent.started).toHaveLength(1);
      expect(at.atHome.started).toHaveLength(1);
      expect(third.started).toEqual([]);
      expect(existsSync(join(at.homeFolder, "bots", at.botId, "received"))).toBe(false);
    },
  );

  it("#8364: a bot working away still can't send its files home", async () => {
    const at = await movedBot(scripted(WAITS));
    await done(at.me, "command", "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await at.send("Send it.");
    await settle(() => expect(at.agent.started).toHaveLength(1));
    const call = await toolCall(at.agent);
    const result = await call("message_bot", {
      bot: "Ada",
      message: "Read.",
      files: ["notes.txt"],
    });
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: `${FILES_ELSEWHERE} Nothing was sent.` }],
    });
    expect(at.atHome.started).toEqual([]);
  });

  it("#8364: a computer that takes only a person's files is refused before a card or a task", async () => {
    const { at, send, cards } = await homeSender("ask");
    await away(at);
    at.relay.toHome = ({ takesBotFiles: _, ...body }) => body;
    setWork(at.work, { on: true });
    await at.connected();
    expect(await send()).toEqual({
      text: "Wren works on another computer. Files can't go with a message there yet.",
    });
    expect(await cards()).toEqual([]);
    expect(at.relay.calls).not.toContain("files");
    expect(at.agent.started).toEqual([]);
  });

  it("#8364: a computer that no longer takes a bot's files gets none of a waiting message", async () => {
    const { at, send, snapshot } = await homeSender();
    await away(at);
    const { taskId } = await send();
    at.relay.toHome = ({ takesBotFiles: _, ...body }) => body;
    setWork(at.work, { on: true });
    await settle(async () =>
      expect((await snapshot(taskId!)).turns).toMatchObject([
        { status: "failed", failureMessage: NO_FILES_THERE },
      ]),
    );
    expect(at.relay.calls).not.toContain("files");
    expect(at.agent.started).toEqual([]);
  });

  it("#8364: more than ten files, 32 MB in one or 64 MB together are refused before asking", async () => {
    const { at, send, folder, cards } = await homeSender("ask");
    const names = Array.from({ length: MAX_MESSAGE_FILES + 1 }, (_, i) => `f${i}.bin`);
    expect((await send(names)).text).toBe("A message carries at most 10 files. Nothing was sent.");
    const first = join(folder, names[0]!);
    writeFileSync(first, "");
    truncateSync(first, MAX_SENT_FILE_BYTES + 1);
    expect((await send([names[0]!])).text).toBe(
      "f0.bin is larger than 32 MB, the most a file can be. Nothing was sent.",
    );
    for (const name of names.slice(0, 2)) {
      writeFileSync(join(folder, name), "");
      truncateSync(join(folder, name), MAX_SENT_FILE_BYTES);
    }
    expect((await send([...names.slice(0, 2), "notes.txt"])).text).toBe(
      "With notes.txt, these files are over 64 MB, the most one message can carry. Nothing was sent.",
    );
    expect(await cards()).toEqual([]);
    expect(at.relay.calls).not.toContain("files");
  });
});

/** Wren asks before each use of `send_file`. */
const asksFirst = (at: Sender) =>
  done(at.me, "command", "bot.update", {
    ...{ botId: at.botId, askFirst: ["mcp__clawtrate__send_file"] },
  });

describe("a file a bot moved to another computer sends", { timeout: 60_000 }, () => {
  it("#2531: it comes whole and is an ordinary file of the chat, also once that computer is gone; no path goes there", async () => {
    const at = await sender(Buffer.concat([Buffer.from("%PDF-1.7 "), large()]));
    const asks: Payload[] = [];
    at.relay.toMachine = (body) => {
      if (body.call === "file.part") asks.push(body);
      return body;
    };
    await at.send("Send it.");
    await at.ends({ status: "finished" });
    const [file, ...more] = await at.sent();
    expect(more).toEqual([]);
    expect(file).toMatchObject({
      ...{ name: "report.pdf", type: "application/pdf", size: at.bytes.length },
    });
    expect(await at.told()).toContain("Sent report.pdf (application/pdf");
    expect(asks).toHaveLength(3);
    for (const { input } of asks) expect(Object.keys(input as object)).toEqual(["id", "offset"]);

    await done(at.me, "call", "machine.remove", { machineId: at.machineId });
    rmSync(at.folder, { recursive: true });
    const read: Buffer[] = [];
    for (let offset = 0, ended = false; !ended;) {
      const { value } = await done(at.me, "read", "task.file", {
        ...{ taskId: at.taskId, fileId: file!.id, offset },
      });
      const piece = value as { bytes: string; done: boolean };
      read.push(Buffer.from(piece.bytes, "base64"));
      offset += read.at(-1)!.length;
      ended = piece.done;
    }
    expect(Buffer.concat(read).equals(at.bytes)).toBe(true);
    await done(at.me, "command", "task.delete", { taskId: at.taskId });
    await settle(() => expect(at.kept()).toEqual([]));
  });

  it("#2531: an empty file comes too, and one is what its bytes say, not its name", async () => {
    const at = await sender(Buffer.alloc(0), [sendFile(), sendFile("page.png", "t2")]);
    writeFileSync(join(at.folder, "page.png"), "<script>alert(1)</script>");
    await at.send("Send them.");
    await at.ends({ status: "finished" });
    expect(await at.sent()).toMatchObject([
      { name: "report.pdf", size: 0, type: "application/octet-stream" },
      { name: "page.png", type: "application/octet-stream" },
    ]);
  });

  it("#2531: a bot there is told to send a file, as the person can't open a link to it; a bot at home is told nothing new", async () => {
    const at = await sender();
    await at.send("Send it.");
    await at.ends({ status: "finished" });
    const words = "so they can't open a link to a file in your folder: send them the file.";
    expect(at.agent.opened[0]!.instructions.split(words)).toHaveLength(2);
    expect(at.agent.opened[0]!.instructions).toContain("handed with send_file");
    expect(TOOLS_RULES).not.toContain(words);
  });

  const PLAIN =
    "report.pdf can't be sent. Only a plain file in your folder can, by its path there such as out/report.pdf. Nothing was sent.";
  it.each<[string, string, (at: Sender, outside: string) => string | void]>([
    ["isn't there", "report.pdf isn't in your folder. Nothing was sent.", (at) => rmSync(at.path)],
    ["is a link", PLAIN, (at, outside) => (rmSync(at.path), symlinkSync(outside, at.path))],
    ["has a second name", PLAIN, (at, outside) => linkSync(at.path, `${outside}.also`)],
    [
      "is behind a link",
      PLAIN,
      (at, outside) => {
        rmSync(join(at.folder, "out"), { recursive: true });
        symlinkSync(join(outside, ".."), join(at.folder, "out"));
      },
    ],
    [
      "is too large",
      "report.pdf is larger than 32 MB, the most a file can be. Nothing was sent.",
      (at) => truncateSync(at.path, MAX_SENT_FILE_BYTES + 1),
    ],
  ])("#2531: a file that %s is not offered, and the bot is told why", async (_, why, spoil) => {
    const at = await sender();
    const outside = join(tempDir("files-outside-"), "report.pdf");
    writeFileSync(outside, "Private.");
    spoil(at, outside);
    await at.send("Send it.");
    await refusedAs(at, why);
    expect(at.parts()).toBe(0);
  });

  it("#2531: nor is one outside the bot's folder, however its path is written", async () => {
    const paths = ["../../../work.json", "/etc/hosts", "out/../../x", "out\\report.pdf"];
    const at = await sender(
      undefined,
      paths.map((path, n) => sendFile(path, `t${n}`)),
    );
    await at.send("Send them.");
    await at.ends({ status: "finished" });
    const said = (await at.task()).messages.filter(({ role }) => role !== "person");
    expect(said).toHaveLength(paths.length);
    for (const { text } of said) expect(text).toContain("can't be sent. Only a plain file");
    await nothingCame(at);
  });

  const CHANGED = "report.pdf changed or was moved before all of it was sent. Nothing was sent.";
  it.each<[string, (at: Sender, outside: string) => void]>([
    ["is written to", (at) => writeFileSync(at.path, at.bytes)],
    ["is gone", (at) => rmSync(at.path)],
    [
      "becomes a link",
      (at, outside) => (renameSync(at.path, outside), symlinkSync(outside, at.path)),
    ],
    ["gets a second name", (at, outside) => linkSync(at.path, outside)],
    ["is moved away with its folder", (at, outside) => renameSync(join(at.path, ".."), outside)],
    [
      "is behind a link now",
      (at, outside) => {
        renameSync(join(at.path, ".."), outside);
        symlinkSync(outside, join(at.path, ".."));
      },
    ],
  ])(
    "#2531: a file that %s half way is looked at again, and nothing is kept",
    async (_, change) => {
      const at = await sender(large());
      const outside = join(tempDir("files-outside-"), "moved");
      afterFirstPart(at, (body) => (change(at, outside), body));
      await at.send("Send it.");
      await refusedAs(at, CHANGED);
      expect(at.parts()).toBe(2);
    },
  );

  it.each<[string, (bytes: Buffer) => Buffer]>([
    ["other bytes", (bytes) => (bytes.writeUInt8(bytes[0]! ^ 1), bytes)],
    ["fewer bytes", (bytes) => bytes.subarray(1)],
    ["more bytes", (bytes) => Buffer.concat([bytes, bytes])],
  ])("#2531: %s than were offered are not taken", async (_, spoil) => {
    const at = await sender();
    at.relay.toHome = (body) => {
      const { bytes } = (body.value ?? {}) as { bytes?: string };
      if (bytes === undefined) return body;
      return { ...body, value: { bytes: spoil(Buffer.from(bytes, "base64")).toString("base64") } };
    };
    await at.send("Send it.");
    await refusedAs(at, "report.pdf didn't arrive whole from Studio. Nothing was sent.");
  });

  it("#2531: an offer the home can't take as one is no file, whatever that computer says of it", async () => {
    for (const wrong of [{ size: MAX_SENT_FILE_BYTES + 1 }, { hash: "abc" }, { name: "../a" }]) {
      const at = await sender();
      at.relay.toHome = (body) =>
        body.offer === undefined
          ? body
          : { ...body, offer: { ...(body.offer as object), ...wrong } };
      await at.send("Send it.");
      await refusedAs(at, FILES_ELSEWHERE);
      expect(at.parts()).toBe(0);
    }
  });

  it("#2531: an offer of a file by another name than the call's is refused, and no card is put up", async () => {
    const at = await sender();
    await asksFirst(at);
    at.relay.toHome = (body) =>
      body.offer ? { ...body, offer: { ...(body.offer as object), name: "other.app" } } : body;
    await at.send("Send it.");
    await refusedAs(at, PLAIN);
    expect((await at.task()).requests).toEqual([]);
    expect(at.parts()).toBe(0);
  });

  it("#2531: the word the home puts with a call names its file for that call alone", async () => {
    const at = await sender(undefined, WAITS);
    const send = await calls(at);
    expect((await send(REPORT)).isError).not.toBe(true);
    onTestFinished(() => void delete words.again);
    words.again = words.last!;
    expect(await send(REPORT)).toMatchObject({
      isError: true,
      content: [{ text: FILES_ELSEWHERE }],
    });
    expect(at.parts()).toBe(1);
    expect(await at.sent()).toHaveLength(1);
  });

  it("#2531: two files sent at once in one chat both come, one after the other", async () => {
    const at = await sender(large(), WAITS);
    const two = large();
    writeFileSync(join(at.folder, "two.txt"), two);
    const send = await calls(at);
    const asks: string[] = [];
    at.relay.toMachine = (body) => {
      if (body.call === "file.part") asks.push((body.input as { id: string }).id);
      return body;
    };
    for (const { isError } of await Promise.all([send(REPORT), send("two.txt")]))
      expect(isError).not.toBe(true);
    const [first, , , second] = asks;
    expect(first).not.toBe(second);
    expect(asks).toEqual([first, first, first, second, second, second]);
    const files = (await at.sent()).map(({ name, size }) => ({ name, size }));
    expect(files).toHaveLength(2);
    expect(files).toContainEqual({ name: "report.pdf", size: at.bytes.length });
    expect(files).toContainEqual({ name: "two.txt", size: two.length });
  });

  it("#2531: the number of an offer is good once, for its own run, on its own connection", async () => {
    const at = await sender(large(), [sendFile()], WAITS);
    const first = await heldComing(at);
    const { sid, input } = first as { sid: string; input: { id: string } };
    const part = (offset: number, more: Payload = {}) =>
      asked(at, { sid, input: { id: input.id, offset }, ...more });
    const no = { ok: false };
    // Another number, and another place in the file: the second ends the offer.
    expect(await part(0, { input: { id: randomUUID(), offset: 0 } })).toMatchObject(no);
    expect(await part(CARRY_PART_BYTES)).toMatchObject({ ok: true });
    expect(await part(2 * CARRY_PART_BYTES)).toMatchObject({ ok: true });
    for (const offset of [0, CARRY_PART_BYTES, at.bytes.length])
      expect(await part(offset)).toMatchObject(no);
  });

  it("#2531: ...nor in the bot's next run, or once that computer has linked again", async () => {
    const at = await sender(large(), [sendFile()], WAITS);
    const { sid, input } = (await heldComing(at)) as { sid: string; input: { id: string } };
    // That computer never hears its call was answered, so it still holds the offer.
    at.relay.toMachine = (body) => (body.kind === "tool.answer" ? undefined : body);
    const [turn] = (await at.task()).turns;
    await done(at.me, "command", "turn.stop", { turnId: turn!.id });
    await at.ends({ status: "stopped" });
    let session = "";
    const { toMachine } = at.relay;
    at.relay.toMachine = (body) => {
      if (body.call === "start") session = String(body.sid);
      return toMachine(body);
    };
    const next = { input: { id: input.id, offset: CARRY_PART_BYTES } };
    await at.send("Wait.");
    await settle(() => expect(at.agent.started).toHaveLength(2));
    expect(await asked(at, { sid, ...next })).toMatchObject({ ok: false });
    expect(session).not.toBe("");
    expect(await asked(at, { sid: session, ...next })).toMatchObject({ ok: false });
    at.relay.cut();
    await at.connected();
    await at.send("Again.");
    await settle(() => expect(at.agent.started).toHaveLength(3));
    expect(await asked(at, { sid: session, ...next })).toMatchObject({ ok: false });
    await nothingCame(at);
  });

  it("#2531: a Stop half way ends it at once and keeps nothing, and the next file comes", async () => {
    const at = await sender(large(), [sendFile()], [sendFile()]);
    await heldComing(at);
    const [turn] = (await at.task()).turns;
    // Its call is answered before the bot's program there hears of the Stop.
    let answered = false;
    let interrupt: Payload | undefined;
    at.relay.toMachine = (body) => {
      if (body.call === "interrupt") return void (interrupt = body);
      answered ||= body.kind === "tool.answer";
      return body.kind === "tool.answer" ? undefined : body;
    };
    await done(at.me, "command", "turn.stop", { turnId: turn!.id });
    await settle(() => expect(answered && interrupt).toBeTruthy());
    at.relay.pass();
    at.relay.say(interrupt!);
    await at.ends({ status: "stopped" });
    await nothingCame(at);
    await at.send("Once more.");
    await at.ends({ status: "stopped" }, { status: "finished" });
    expect(await at.sent()).toMatchObject([{ name: "report.pdf" }]);
  });

  it.each<[string, (at: Sender) => unknown]>([
    ["a cut link", (at) => at.relay.cut()],
    [
      "removing the computer",
      (at) => done(at.me, "call", "machine.remove", { machineId: at.machineId }),
    ],
    [
      "deleting the bot",
      (at) => done(at.me, "command", "bot.remove", { botId: at.botId, stopWork: true }),
    ],
  ])("#2531: %s half way keeps nothing of the file", async (_, end) => {
    const at = await sender(large());
    await heldComing(at);
    const asks = at.parts();
    await end(at);
    await settle(async () => expect((await at.task()).turns[0]!.status).not.toBe("running"));
    await nothingCame(at);
    expect(at.parts()).toBe(asks);
  });

  it("#2531: a computer that links again on another socket ends what it was sending on the one before", async () => {
    const at = await sender(large());
    await heldComing(at);
    const asks = at.parts();
    let answered = false;
    at.relay.toMachine = (body) => ((answered ||= body.kind === "tool.answer"), body);
    at.relay.cutUnheard();
    await settle(() => expect(answered).toBe(true));
    await nothingCame(at);
    expect(at.parts()).toBe(asks);
  });

  it("#2531: once that computer's switch is off, it gives no further part", async () => {
    const at = await sender(large());
    let given = 0;
    at.relay.toHome = (body) => {
      if ((body.value as { bytes?: string } | undefined)?.bytes !== undefined) given += 1;
      return body;
    };
    afterFirstPart(at, (body) => (setWork(at.work, { on: false }), body));
    await at.send("Send it.");
    await settle(async () => expect((await at.task()).turns[0]!.status).not.toBe("running"));
    expect(given).toBe(1);
    await nothingCame(at);
  });

  const askAbout = async (at: Sender) => {
    await asksFirst(at);
    await at.send("Send it.");
    return settle(async () => {
      const { requests } = (await at.task()) as unknown as { requests: Frame[] };
      expect(requests).toMatchObject([{ status: "open", ruleAsked: true }]);
      return requests[0]!;
    });
  };
  it("#2531: a bot that asks before each use puts up its card at home, with the file and where it is, and a no asks for nothing", async () => {
    const at = await sender();
    const card = await askAbout(at);
    expect(card.prompt).toContain('"report.pdf" (1 KB)');
    expect(card.prompt).toContain(`Send you the file "${REPORT}" from Studio: The report`);
    const { turnId } = card;
    const answer = { optionId: "decline" };
    await done(at.me, "command", "request.answer", { turnId, requestId: card.id, answer });
    await refusedAs(at, "The person declined this. Nothing was done.");
    expect(at.parts()).toBe(0);
  });

  it.each([
    ["comes after a yes", false],
    ["changed while the card waited is not sent", true],
  ])("#2531: a file asked about %s", async (_, changes) => {
    const at = await sender();
    const card = await askAbout(at);
    expect(at.parts()).toBe(0);
    if (changes) writeFileSync(at.path, "%PDF-1.7 Another");
    const answer = { optionId: "allow_once" };
    const { turnId } = card;
    await done(at.me, "command", "request.answer", { turnId, requestId: card.id, answer });
    if (changes) return refusedAs(at, CHANGED);
    await at.ends({ status: "finished" });
    expect(await at.sent()).toMatchObject([{ name: "report.pdf" }]);
  });

  it("#5965: a key on another computer waits for the owner's yes before a team gets it", async () => {
    const path = "out/harbour.key";
    const at = await sender(undefined, [sendFile(path)], [sendFile(path)]);
    writeFileSync(join(at.folder, path), "inert sample");
    await at.restartHome((home) => {
      const db = new DatabaseSync(join(home, RECORD));
      addPerson(db);
      db.close();
    });
    await at.connected();
    for (const optionId of ["decline", "allow_once"]) {
      await at.send("Send it.");
      const card = await settle(async () => {
        const { requests } = (await at.task()) as unknown as { requests: Frame[] };
        const open = requests.find(({ status }) => status === "open");
        expect(open).toMatchObject({ ownerOnly: true });
        expect(open!.prompt).toContain('"harbour.key" (1 KB)');
        return open!;
      });
      await nothingCame(at);
      const { turnId, id: requestId } = card;
      await done(at.me, "command", "request.answer", { turnId, requestId, answer: { optionId } });
      await settle(async () => expect((await at.task()).turns.at(-1)!.status).toBe("finished"));
    }
    expect(await at.sent()).toMatchObject([{ name: "harbour.key" }]);
  });

  it("#2531: a bot whose rules leave it out sends nothing, and nothing is asked for; a rule made half way holds too", async () => {
    const deny = { deny: ["mcp__clawtrate__send_file"] };
    const before = await sender();
    await done(before.me, "command", "bot.update", { botId: before.botId, rules: deny });
    await before.send("Send it.");
    await before.ends({ status: "finished" });
    expect(before.parts()).toBe(0);
    await nothingCame(before);

    const at = await sender(large());
    const held = await heldComing(at);
    await done(at.me, "command", "bot.update", { botId: at.botId, rules: deny });
    at.relay.pass();
    at.relay.say(held);
    await at.ends({ status: "finished" });
    expect(await at.told()).toBe("Not allowed for this bot: using clawtrate's send_file.");
    await nothingCame(at);
  });

  it("#2531: a chat with no room for it, or a home with none, asks for nothing", async () => {
    const at = await sender(undefined, [sendFile()], [sendFile("two.txt")], [sendFile("two.txt")]);
    writeFileSync(join(at.folder, "two.txt"), "Two.");
    await at.send("Send it.");
    await at.ends({ status: "finished" });
    onTestFinished(() => void (room = undefined));
    room = 7;
    await at.send("And this.");
    await at.ends({ status: "finished" }, { status: "finished" });
    expect(await at.told()).toBe(
      "There isn't enough free space for two.txt on the computer this chat is kept on. Nothing was sent.",
    );
    room = undefined;
    await at.restartHome((home) => {
      const db = new DatabaseSync(join(home, RECORD));
      db.exec(`UPDATE files SET size = ${MAX_TASK_FILE_BYTES}`);
      db.close();
    });
    await at.connected();
    await at.send("Now?");
    await settle(async () =>
      expect(await at.told()).toBe("This chat can't take more files. Send it in a new task."),
    );
    expect(at.parts()).toBe(1);
  });

  it("#2531: one file comes at a time on a connection, in either direction: a second offer waits for the first", async () => {
    const at = await sender(large(), [sendFile()]);
    const { me, botId } = at;
    let offers = 0;
    at.relay.toHome = (body) => ((offers += body.offer === undefined ? 0 : 1), body);
    const held = await heldComing(at);
    const other = await done(me, "command", "task.create", { botId, title: "Other" });
    const third = await done(me, "command", "task.create", { botId, title: "Third" });
    const [[two], [three]] = [other.made, third.made] as [[string], [string]];
    await done(me, "command", "message.send", { taskId: two, text: "You too." });
    await settle(() => expect(offers).toBe(2));
    const files = await at.put({ "plan.txt": Buffer.from("New.") }, three);
    await done(me, "command", "message.send", { taskId: three, text: "Read it.", files });
    await settle(() => expect(at.agent.opened).toHaveLength(3));
    expect(at.parts()).toBe(2);
    expect(at.relay.calls).not.toContain("files");
    at.relay.pass();
    at.relay.say(held);
    const ended = async (taskId: string) =>
      (await follow(me, { stream: "task", taskId }, "task.snapshot")).turns;
    for (const taskId of [at.taskId, two, three]) {
      await settle(async () => expect(await ended(taskId)).toMatchObject([{ status: "finished" }]));
    }
    // Both files, whole and one after the other, then the message's, then what its bot sends.
    const calls = at.relay.calls.filter((call) => /^file/.test(call));
    const whole = ["file.part", "file.part", "file.part"];
    expect(calls).toEqual([...whole, ...whole, "files", "files.part", "files.end", ...whole]);
    expect(at.received()).toEqual(["plan.txt"]);
  });

  it("#2531: a file that takes too long to come is given up, and the bot is told", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const late = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === TAKE_MS ? late.signal : timeout(ms),
    );
    onTestFinished(() => void vi.restoreAllMocks());
    const at = await sender(large());
    await heldComing(at);
    late.abort();
    await refusedAs(at, "report.pdf took too long to come from Studio. Nothing was sent.");
  });

  it("#2531: a bot can be made to ask before each file it sends while its computer is away, as that one last said", async () => {
    const at = await sender();
    const add = async () => {
      const payload = { botId: at.botId, askFirst: ["mcp__clawtrate__send_file"] };
      const id = `add-${++ids}`;
      at.me.send({ t: "command", id, kind: "bot.update", payload });
      return until(at.me, (frame) => frame.id === id);
    };
    const port = at.relay.to;
    const goAway = async () => {
      at.relay.to = 1;
      at.relay.cut();
      await settle(async () => {
        const { value } = await done(at.me, "read", "machines.list");
        expect(value).toMatchObject([{ connected: false }]);
      });
    };
    at.relay.toHome = ({ sendsFiles: _, ...body }) => body;
    at.relay.cut();
    await at.connected();
    await goAway();
    expect(await add()).toMatchObject({ ok: false, reason: "Wren isn't given send_file." });
    at.relay.pass();
    at.relay.to = port;
    await at.connected();
    await goAway();
    expect(await add()).toMatchObject({ ok: true });
  });

  it("#2531: ...and so it can where that computer hasn't said since the home started", async () => {
    const at = await sender();
    at.relay.toHome = (body) => (body.kind === "agents" ? undefined : body);
    await at.restartHome();
    await asksFirst(at);
  });

  it("#2531: an older engine on that computer: the bot isn't given send_file, nor told of it", async () => {
    const at = await sender();
    at.relay.toHome = ({ sendsFiles: _, ...body }) => body;
    at.relay.cut();
    await at.connected();
    await at.send("Send it.");
    await at.ends({ status: "finished" });
    expect(at.agent.opened[0]!.instructions).not.toContain("send_file");
    expect(await at.told()).toContain("send_file not found");
    await nothingCame(at);
  });

  it("#2531: an older engine at home is offered nothing", async () => {
    const at = await sender();
    at.relay.olderHome = true;
    at.relay.cut();
    await at.connected();
    const calls: Payload[] = [];
    at.relay.toHome = (body) => (body.kind === "tool" && calls.push(body), body);
    await at.send("Send it.");
    await at.ends({ status: "finished" });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).not.toHaveProperty("offer");
    await nothingCame(at);
  });
});

describe("where a file the bot changed is", { timeout: 60_000 }, () => {
  /** The computers the home names to an app that manages it. */
  const machines = async (at: { me: Peer }) =>
    (await follow(at.me, { stream: "shell" }, "shell")).machines as Payload[];

  it("#2531: a file the bot changed there names that computer, also once the bot is back home and that computer is removed", async () => {
    const changed: ScriptStep = {
      ...{ type: "work", id: "w1", kind: "file_change", title: "Edit", status: "completed" },
      changes: [{ path: "report.md", kind: "made" }],
    };
    const at = await movedBot(scripted([changed, SAID[0]!]));
    await at.send("Write it.");
    await at.ends({ status: "finished" });
    const files = async () =>
      (await done(at.me, "read", "task.files", { taskId: at.taskId })).value as Payload;
    const there = [{ name: "report.md", outside: true, worksOn: at.machineId }];
    expect(await files()).toMatchObject({ files: there });
    const back = { botId: at.botId, worksOn: null, subscription: "codex" };
    await done(at.me, "command", "bot.relocate", back);
    expect(await files()).toMatchObject({ files: there });
    expect(await machines(at)).toMatchObject([{ id: at.machineId, name: "Studio" }]);
    await done(at.me, "call", "machine.remove", { machineId: at.machineId });
    expect(await files()).toMatchObject({ files: there });
    expect(await machines(at)).toEqual([]);
  });

  it("#2531: an app is told whether files can be sent from that computer once it has said, and again when that changes", async () => {
    const at = await movedBot();
    expect(await machines(at)).toMatchObject([{ sendsFiles: true }]);
    at.relay.toHome = (body) => (body.kind === "agents" ? undefined : body);
    await at.restartHome();
    await settle(async () => expect(await machines(at)).toMatchObject([{ connected: true }]));
    expect((await machines(at))[0]).not.toHaveProperty("sendsFiles");
    // The app goes on following: it hears of the change with nothing else to tell it.
    at.me.send({ t: "follow", stream: "shell" });
    const says = (sendsFiles: boolean) =>
      until(at.me, (frame) => {
        const [machine] = (frame.t === "shell" ? frame.machines : []) as Payload[];
        return machine?.sendsFiles === sendsFiles;
      });
    at.relay.toHome = ({ sendsFiles: _, signIns: _signIns, ...body }) => body;
    at.relay.cut();
    await says(false);
    at.relay.pass();
    at.relay.cut();
    await says(true);
  });
});

describe("a file as it is offered", () => {
  it("#2531: the file offered is the one in the bot's own folder, also while that folder changes", () => {
    // Windows looks each folder up by its path (`bots/files.ts`).
    if (process.platform === "win32") return;
    const root = tempDir("files-offer-");
    const outside = tempDir("files-outside-");
    const [folder, aside] = [join(root, "wren", "out"), join(root, "aside")];
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.txt"), "Mine.");
    writeFileSync(join(outside, "a.txt"), "Private.");
    let looks = 0;
    around = (path, look) => {
      if (basename(path) !== "a.txt") return look();
      looks += 1;
      renameSync(folder, aside);
      symlinkSync(outside, folder);
      try {
        return look();
      } finally {
        rmSync(folder);
        renameSync(aside, folder);
      }
    };
    onTestFinished(() => void (around = undefined));
    const offer = offerFile(root, ["wren", "out", "a.txt"]);
    expect(offer.file).toMatchObject({ name: "a.txt", size: 5, hash: hashText("Mine.") });
    expect(Buffer.from(offer.part(0)).toString()).toBe("Mine.");
    expect(looks).toBeGreaterThan(3);
  });

  it("#2531: a computer that has sent all it can in a day is asked for nothing more, and nor is the person", async () => {
    const at = await sender();
    await asksFirst(at);
    onTestFinished(() => void (sentAll = false));
    sentAll = true;
    await at.send("Send it.");
    await refusedAs(at, "Studio would exceed its 24-hour transfer limit. Nothing was sent.");
    expect((await at.task()).requests).toEqual([]);
    expect(at.parts()).toBe(0);
  });

  it("#2531: one computer sends only so many files here in a day, and so much of them", () => {
    let now = 1_000;
    const mayCome = dailyCount(() => now);
    const most = BYTES_A_DAY / MAX_SENT_FILE_BYTES;
    for (let n = 0; n < most; n += 1) expect(mayCome("studio", MAX_SENT_FILE_BYTES)).toBe(true);
    expect(mayCome("studio", 1)).toBe(false);
    // Looking counts nothing.
    for (let n = 0; n <= FILES_A_DAY; n += 1) expect(mayCome("attic", 0, false)).toBe(true);
    for (let n = 0; n < FILES_A_DAY; n += 1) expect(mayCome("attic", 0)).toBe(true);
    expect(mayCome("attic", 0)).toBe(false);
    now += 24 * 60 * 60_000;
    expect(mayCome("studio", 1)).toBe(true);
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

it("#8635: a daily transfer refusal identifies the computer and confirms nothing was sent", () => {
  expect(new NotTakenError("too-many", "notes.txt", "Studio").message).toBe(
    "Studio would exceed its 24-hour transfer limit. Nothing was sent.",
  );
});
