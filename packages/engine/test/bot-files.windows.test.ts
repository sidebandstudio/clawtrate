// The files a message to another bot carries (#4325), on a whole engine with scripted agents: what
// can go, what a yes covers, what the other bot gets, and what a crash leaves.
import {
  type AgentAdapter,
  type OpenSessionInput,
  ScriptedAgent,
  type TurnInput,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import type * as nodeFs from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  INSTRUCTION_FILES,
  receivedName,
  receiveFiles,
  type ReceivedFile,
} from "../src/bots/received.ts";
import { startEngine } from "../src/index.ts";
import { OLDER_FILES_PROMPT } from "../src/older-view.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { readOutgoing } from "../src/tools/outgoing.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { FILES_NOT_READY } from "../src/turns/files.ts";
import { keepFolderHelper, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

keepFolderHelper();

/** Called as a file is copied to, or given its name in, a bot's `received/`, before it is. */
const onReceived = vi.hoisted(
  (): {
    copy?: ((path: string) => void) | undefined;
    link?: ((path: string) => void) | undefined;
  } => ({}),
);
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof nodeFs>();
  const received = (path: unknown): path is string =>
    typeof path === "string" && basename(dirname(path)) === "received";
  return {
    ...fs,
    copyFileSync: (...args: Parameters<typeof fs.copyFileSync>) => {
      if (received(args[1])) onReceived.copy?.(args[1]);
      fs.copyFileSync(...args);
    },
    linkSync: (...args: Parameters<typeof fs.linkSync>) => {
      if (received(args[1])) onReceived.link?.(args[1]);
      fs.linkSync(...args);
    },
  };
});
afterEach(() => {
  onReceived.copy = undefined;
  onReceived.link = undefined;
});

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result.ok, `${kind}: ${JSON.stringify(result)}`).toBe(true);
  return result;
}
async function call(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `u-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  expect(answer.ok, `${kind}: ${JSON.stringify(answer)}`).toBe(true);
  return answer.value as Frame;
}

/**
 * An agent whose first `held` turns wait for `release`; each turn it is given, and each session. It
 * says what `reply` makes of the turn's text as its program gets it.
 */
function agent(held = 0, reply = (_prompt: string) => "Got it.") {
  const turns: TurnInput[] = [];
  const opened: OpenSessionInput[] = [];
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  let opening = Promise.resolve();
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opened.push(input);
      await opening;
      const scripted: ScriptedAgent = new ScriptedAgent({
        turns: [
          [
            ...(opened.length <= held ? [{ type: "pause" as const, ms: 1 }] : []),
            {
              type: "say",
              get pieces() {
                return [reply(scripted.prompts.at(-1)!)];
              },
            },
          ],
        ],
        clock: { sleep: () => waiting },
      });
      const session = await scripted.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (turns.push(turn), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  /** Its next sessions don't open until what this returns is called. */
  const holdOpening = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    opening = promise;
    return resolve;
  };
  return { adapter, turns, opened, release, holdOpening };
}

/**
 * An engine with Nova, in a turn that goes on until the test ends, and Fern. Nova's folder holds
 * `files`. The person gave Nova the files in `given` with the message her turn is on.
 */
async function engine({
  files = {},
  given = {},
  permissions = "full",
  reply,
}: {
  files?: Record<string, string>;
  given?: Record<string, string>;
  permissions?: "ask" | "full";
  /** What Fern says to the text of a turn. */
  reply?: (prompt: string) => string;
} = {}) {
  const home = join(realpathSync.native(tempDir("engine-bot-files-")), "home");
  const nova = agent(1);
  const fern = agent(0, reply);
  const start = async (ferns = fern) => {
    const started = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([
        ["codex", nova.adapter],
        ["claude", ferns.adapter],
      ]),
      env: {},
      clock: manualClock(),
    });
    onTestFinished(() => started.close());
    return { started, peer: await owner(started.port) };
  };
  const { started, peer } = await start();
  const bot = async (name: string, kind: string, asks: string) => {
    const result = await command(peer, "bot.create", {
      name,
      job: "",
      agent: kind,
      permissions: asks,
    });
    return (result.made as string[])[0]!;
  };
  const novaId = await bot("Nova", "codex", permissions);
  const fernId = await bot("Fern", "claude", "full");
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" && (frame.bots as Frame[]).every((each) => each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const folder = (id: string) => join(home, "bots", id);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder(novaId), path)), { recursive: true });
    writeFileSync(join(folder(novaId), path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);

  const taskId = ((await command(peer, "task.create", { botId: novaId })).made as string[])[0]!;
  const fileIds: string[] = [];
  for (const [name, text] of Object.entries(given)) {
    const bytes = Buffer.from(text);
    const { uploadId } = await call(peer, "file.put.begin", { taskId, name, size: bytes.length });
    await call(peer, "file.put.piece", { uploadId, offset: 0, bytes: bytes.toString("base64") });
    fileIds.push(String((await call(peer, "file.put.end", { uploadId })).fileId));
  }
  await command(peer, "message.send", {
    taskId,
    text: "Pass this on to Fern.",
    ...(fileIds.length > 0 && { files: fileIds }),
  });
  await vi.waitFor(() => expect(nova.turns).toHaveLength(1));

  const server = nova.opened[0]!.toolServer!;
  const mcp = new Client({ name: "test", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { Authorization: `Bearer ${server.bearerToken}` } },
    }),
  );
  onTestFinished(() => mcp.close());
  const send = async (paths: string[], more: Frame = {}) => {
    const args = { bot: "Fern", message: "Here they are.", files: paths, ...more };
    const result = await mcp.callTool({ name: "message_bot", arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { text, error: result.isError === true };
  };
  /** The task as the engine holds it now, for a connection that said it understands `said`. */
  const shown = async (id: string, to = peer): Promise<Frame> => {
    to.send({ t: "follow", stream: "task", taskId: id });
    const frame = await until(to, (each) => each.t === "task.snapshot" && each.taskId === id);
    to.send({ t: "unfollow", stream: "task", taskId: id });
    return frame;
  };
  /** Fern's tasks that a message started. */
  const sent = async (to = peer) => {
    to.send({ t: "follow", stream: "shell" });
    const shell = await until(to, (frame) => frame.t === "shell");
    to.send({ t: "unfollow", stream: "shell" });
    return (shell.tasks as Frame[])
      .filter((task) => task.botId === fernId && task.isMain !== true)
      .map((task) => String(task.id));
  };
  const received = () => {
    const at = join(folder(fernId), "received");
    return existsSync(at)
      ? Object.fromEntries(
          readdirSync(at).map((name) => [name, readFileSync(join(at, name), "utf8")]),
        )
      : {};
  };
  const stored = () => (existsSync(join(home, "files")) ? readdirSync(join(home, "files")) : []);
  const openCard = () =>
    vi.waitFor(async () => {
      const card = ((await shown(taskId)).requests as Frame[]).find(
        (each) => each.status === "open",
      );
      expect(card).toBeDefined();
      return card!;
    });
  const answer = (card: Frame, optionId: string) =>
    command(peer, "request.answer", {
      turnId: card.turnId,
      requestId: card.id,
      answer: { optionId },
    });
  return {
    home,
    started,
    peer,
    start,
    nova,
    fern,
    novaId,
    fernId,
    novas: folder(novaId),
    ferns: folder(fernId),
    write,
    taskId,
    send,
    shown,
    sent,
    received,
    stored,
    openCard,
    answer,
  };
}
type Engine = Awaited<ReturnType<typeof engine>>;

/** Nothing went: no task of Fern's, nothing in Fern's folder, and nothing kept but `kept`. */
async function nothingSent(e: Engine, kept = 0) {
  expect(await e.sent()).toEqual([]);
  expect(existsSync(join(e.ferns, "received"))).toBe(false);
  expect(e.stored()).toHaveLength(kept);
}

describe("#4325: a message to another bot carries files", () => {
  it("#4325: the other bot gets its own copies of a bot's files and of one the person gave it", async () => {
    const e = await engine({
      files: { "out/report.pdf": "%PDF report", "notes.md": "Notes" },
      given: { "Budget 2027.xlsx": "sheet" },
    });
    const told = e.nova.turns[0]!.files![0]!.path;
    const result = await e.send(["out/report.pdf", told, "notes.md"]);
    expect(result).toEqual({ error: false, text: expect.stringMatching(/^Started task /u) });

    await vi.waitFor(() => expect(e.fern.turns).toHaveLength(1));
    expect(e.received()).toEqual({
      "report.pdf": "%PDF report",
      "Budget 2027.xlsx": "sheet",
      "notes.md": "Notes",
    });
    // The sender's stay as they were.
    expect(readFileSync(join(e.novas, "out/report.pdf"), "utf8")).toBe("%PDF report");
    const [taskId] = await e.sent();
    const task = await e.shown(taskId!);
    const file = (name: string, type: string, size: number) => ({
      id: expect.any(String),
      name,
      type,
      size,
    });
    const carried = [
      file("report.pdf", "application/pdf", 11),
      file("Budget 2027.xlsx", "application/octet-stream", 5),
      file("notes.md", "text/plain", 5),
    ];
    expect((task.messages as Frame[])[0]).toMatchObject({ fromBot: e.novaId, files: carried });
    // Each opens from the message.
    const { id } = ((task.messages as Frame[])[0]!.files as Frame[])[1]!;
    e.peer.send({ t: "read", id: "open", kind: "task.file", payload: { taskId, fileId: id } });
    const open = await until(e.peer, (frame) => frame.t === "answer" && frame.id === "open");
    expect(open.value).toMatchObject({
      name: "Budget 2027.xlsx",
      bytes: Buffer.from("sheet").toString("base64"),
    });
  });

  it("#4325: the bot that gets files is told where its copies are and which bot they are from", async () => {
    const e = await engine({ files: { "report.pdf": "%PDF report" } });
    await e.send(["report.pdf"]);
    await vi.waitFor(() => expect(e.fern.turns).toHaveLength(1));
    expect(e.fern.turns[0]!.files).toEqual([
      {
        path: join(e.ferns, "received", "report.pdf"),
        name: "report.pdf",
        mimeType: "application/pdf",
        fromBot: true,
      },
    ]);
  });

  it("#4325: a list the other bot opens has every line in order, and its answer comes back as said", async () => {
    // Its lines end as Windows ends them.
    const slip = [
      "PICKING SLIP",
      "Tag: QA-7",
      "",
      "SKU-A | Paper cups | 3 cases | 8 units per case",
      "SKU-B | Tape, wide | 8 cases | 12 units per case",
      "SKU-C | Crème jars | 2 cases | 10 units per case",
      "SKU-D | Cloths | 9 cases | 11 units per case",
      "",
      "End of slip",
      "",
    ].join("\r\n");
    const message =
      "Report the following from the slip:\nTAG=<tag in the file>\n" +
      "TOTAL=<cases times units per case, added over all lines>\nTOP=<line with the most units>";
    let prompt = "";
    let opened: Buffer | undefined;
    const e = await engine({
      given: { "slip.txt": slip },
      reply: (text) => {
        prompt = text;
        // Opened by the path the turn's text names, the only way to what it says.
        const path = /"slip\.txt" at ("(?:[^"\\]|\\.)*")/u.exec(text)![1]!;
        opened = readFileSync(JSON.parse(path) as string);
        const read = opened.toString("utf8");
        const units = [...read.matchAll(/(\d+) cases \| (\d+) units/gu)].map(
          ([, cases, each]) => Number(cases) * Number(each),
        );
        return `${/Tag: \S+/u.exec(read)![0]}\nTOTAL=${units.reduce((sum, each) => sum + each, 0)}`;
      },
    });
    const told = e.nova.turns[0]!.files![0]!.path;
    const result = await e.send([told], { message, wait: true });
    expect(opened).toEqual(Buffer.from(slip));
    expect(prompt).toContain(message);
    expect(prompt).toContain("Open each file before answering.");
    expect(prompt).toContain("If you cannot read a file, say which one.");
    expect(prompt).not.toContain("SKU-");
    expect(result).toEqual({ error: false, text: "Tag: QA-7\nTOTAL=239" });
  });

  // The engine sends a file between two bots and starts another turn for the reply.
  it(
    "#4325: the other bot's reply comes back as any does, and the engine goes on",
    async () => {
      const e = await engine({ files: { "report.pdf": "%PDF report" } });
      await e.send(["report.pdf"]);
      await vi.waitFor(() => expect(e.fern.turns).toHaveLength(1));
      e.nova.release();
      await vi.waitFor(() => expect(e.nova.turns).toHaveLength(2));
      const task = await e.shown(e.taskId);
      expect((task.messages as Frame[]).at(-1)).toMatchObject({ role: "bot", text: "Got it." });
      expect((task.messages as Frame[]).at(-2)).toMatchObject({ fromBot: e.fernId, files: [] });
    },
    process.platform === "win32" ? 60_000 : undefined,
  );

  it("#4325: a name that is taken gets a number, and nothing is overwritten", async () => {
    const e = await engine({
      files: { "a/report.pdf": "one", "b/report.pdf": "two", "CLAUDE.md": "words" },
    });
    mkdirSync(join(e.ferns, "received"));
    writeFileSync(join(e.ferns, "received", "report.pdf"), "Fern's own");
    await e.send(["a/report.pdf", "b/report.pdf", "CLAUDE.md"]);
    await vi.waitFor(() => expect(e.fern.turns).toHaveLength(1));
    expect(e.received()).toEqual({
      "report.pdf": "Fern's own",
      "report (2).pdf": "one",
      "report (3).pdf": "two",
      "CLAUDE (2).md": "words",
    });
  });

  it("#4325: a received file never takes the name of a bot's own instructions", () => {
    for (const name of INSTRUCTION_FILES) {
      for (const each of [name, name.toUpperCase(), name.toLowerCase(), `.${name}`, `${name}. `]) {
        expect(receivedName(each, 1), each).toBeUndefined();
        expect(receivedName(each, 2), each).toMatch(/ \(2\)\.md$/iu);
      }
    }
    expect(receivedName("claude notes.md", 1)).toBe("claude notes.md");
    expect(receivedName("photos.tar.gz", 2)).toBe("photos (2).tar.gz");
    expect(receivedName(".env", 1)).toBe("env");
    expect(receivedName("con.txt", 1)).toBeUndefined();
    const long = receivedName(`${"é".repeat(200)}.pdf`, 12)!;
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
    expect(long).toMatch(/… \(12\)\.pdf$/u);
  });
});

describe("#4325: when one file can't go, neither do the others nor the message", () => {
  const refusals: [what: string, path: string, why: string, prepare?: (e: Engine) => void][] = [
    ["isn't there", "out/gone.pdf", "gone.pdf isn't in your folder."],
    ["is outside the folder", "../fern/bot.json", "bot.json can't go with a message."],
    ["is elsewhere on the computer", "/etc/hosts", "hosts can't go with a message."],
    [
      "is a link",
      "link.txt",
      "link.txt can't go with a message.",
      (e) => symlinkSync("/etc/hosts", join(e.novas, "link.txt")),
    ],
    [
      "has a second name elsewhere",
      "twin.txt",
      "twin.txt can't go with a message.",
      (e) => {
        writeFileSync(join(e.home, "elsewhere.txt"), "elsewhere");
        linkSync(join(e.home, "elsewhere.txt"), join(e.novas, "twin.txt"));
      },
    ],
    ["is a folder", "out", "out can't go with a message.", (e) => mkdirSync(join(e.novas, "out"))],
    [
      "is too large",
      "film.mov",
      "film.mov is larger than 32 MB, the most a file can be.",
      (e) => {
        e.write("film.mov", "");
        truncateSync(join(e.novas, "film.mov"), 32 * 1024 * 1024 + 1);
      },
    ],
    [
      "has a name that hides a part of itself",
      "report\u202efdp.exe",
      "report\ufffdfdp.exe can't go with a message.",
      (e) => e.write("report\u202efdp.exe", "x"),
    ],
    ["is named twice", "good.txt", "good.txt is named twice."],
  ];
  it.each(refusals)("#4325: a file that %s is refused by name", async (_, path, why, prepare) => {
    const e = await engine({ files: { "good.txt": "fine" } });
    prepare?.(e);
    const result = await e.send(["good.txt", path]);
    expect(result.error).toBe(true);
    expect(result.text.startsWith(why), result.text).toBe(true);
    expect(result.text.endsWith("Nothing was sent.")).toBe(true);
    await nothingSent(e);
  });

  it("#4325: more than ten files, or more in all than a message can carry, are refused", async () => {
    const names = Array.from({ length: 11 }, (_, n) => `f${n}.bin`);
    const e = await engine({ files: Object.fromEntries(names.map((name) => [name, name])) });
    expect(await e.send(names)).toEqual({
      error: true,
      text: "A message carries at most 10 files. Nothing was sent.",
    });
    const nine = names.slice(0, 9);
    for (const name of nine) truncateSync(join(e.novas, name), 32 * 1024 * 1024);
    expect(await e.send(nine)).toEqual({
      error: true,
      text: "With f8.bin, these files are over 256 MB, the most one message can carry. Nothing was sent.",
    });
    await nothingSent(e);
  });

  it("#4325: a file the person gave is refused once the bot's copy of it changed or is gone", async () => {
    const e = await engine({ given: { "budget.xlsx": "sheet" } });
    const { path } = e.nova.turns[0]!.files![0]!;
    const changed =
      "budget.xlsx changed since it was given to you. Save your version in your folder and send " +
      "that. Nothing was sent.";
    writeFileSync(path, "fixed sheet");
    expect(await e.send([path])).toEqual({ error: true, text: changed });
    rmSync(path);
    expect(await e.send([path])).toEqual({ error: true, text: changed });
    await nothingSent(e, 1);
  });

  it("#4325: a file the person gave in another chat is refused", async () => {
    const e = await engine({ given: { "budget.xlsx": "sheet" }, files: { "good.txt": "fine" } });
    const { path } = e.nova.turns[0]!.files![0]!;
    const other = path.replace(e.taskId, "another-task");
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, "sheet");
    const result = await e.send(["good.txt", other]);
    expect(result.text).toContain("budget.xlsx can't go with a message.");
    await nothingSent(e, 1);
  });

  it("#4325: the refusal of a changed copy is marked with why and which file, apart from its words", async () => {
    const e = await engine({ given: { "budget.xlsx": "sheet" } });
    const { path } = e.nova.turns[0]!.files![0]!;
    const taskFiles = dirname(dirname(path));
    const [id = ""] = relative(taskFiles, path).split(sep);
    const state = {
      storedFile: () => ({ id, taskId: e.taskId, messageId: "m", name: "budget.xlsx" }),
      message: () => ({ role: "person", fromBot: null }),
      fileHash: () => createHash("sha256").update("sheet").digest("hex"),
    };
    const context = {
      taskId: e.taskId,
      taskFiles,
      record: { view: (read: (from: typeof state) => unknown) => read(state) },
    } as unknown as ToolContext;
    expect(await readOutgoing(context, [path])).toMatchObject([{ name: "budget.xlsx", size: 5 }]);
    writeFileSync(path, "fixed sheet");
    await expect(readOutgoing(context, [path])).rejects.toMatchObject({
      files: { why: "given-changed", name: "budget.xlsx" },
    });
  });

  it("#4325: the refusal for a bot on another computer is marked so, before and after a card", async () => {
    const fern = { id: "fern", name: "Fern", status: "ready", worksOn: "machine-1" };
    const context = {
      botId: "nova",
      approved: [],
      record: { view: (read: (from: unknown) => unknown) => read({ bots: () => [fern] }) },
    } as unknown as ToolContext;
    const input = { bot: "Fern", message: "Here.", files: ["a.txt"] } as never;
    const marked = expect.objectContaining({ files: { why: "to-elsewhere" } });
    await expect(messageBot.run(input, context)).rejects.toEqual(marked);
    expect(() => messageBot.refusal!(input, context)).toThrow(marked);
  });

  it("#4325: files don't go to a bot whose folder has something else named received", async () => {
    const e = await engine({ files: { "good.txt": "fine" } });
    symlinkSync(e.home, join(e.ferns, "received"), "junction");
    expect(await e.send(["good.txt"])).toEqual({
      error: true,
      text: "Files can't be put in Fern's folder. Nothing was sent.",
    });
    expect(await e.sent()).toEqual([]);
  });
});

describe("#4325: a bot that asks first", () => {
  const files = { "report.pdf": "%PDF report", "notes.md": "Notes" };

  it("#4325: its card lists every file by name and size, and a yes sends them", async () => {
    const e = await engine({ files, permissions: "ask" });
    const said = e.send(["report.pdf", "notes.md"]);
    const card = await e.openCard();
    // This connection didn't say it reads a card's files, so they are in the card's words.
    expect(card.prompt).toBe(
      'Files to send: "report.pdf" (1 KB), "notes.md" (1 KB). ' +
        "Message Fern with 2 files: Here they are.",
    );
    expect(card).not.toHaveProperty("files");
    const app = await owner(e.started.port);
    await call(app, "connection.understands", { files: true });
    expect((await e.shown(e.taskId, app)).requests).toMatchObject([
      {
        prompt: "Message Fern with 2 files: Here they are.",
        files: [
          { name: "report.pdf", size: 11 },
          { name: "notes.md", size: 5 },
        ],
      },
    ]);
    await nothingSent(e);
    await e.answer(card, "allow_once");
    expect((await said).error).toBe(false);
    await vi.waitFor(() => expect(e.received()).toEqual(files));
  });

  it("#4325: an app that can't show every file is offered no yes", async () => {
    const names = Array.from({ length: 10 }, (_, n) => `${n}${"x".repeat(240)}.md`);
    const e = await engine({
      files: Object.fromEntries(names.map((name) => [name, name])),
      permissions: "ask",
    });
    const said = e.send(names);
    const card = await e.openCard();
    expect(card).toMatchObject({
      prompt: OLDER_FILES_PROMPT,
      options: [{ id: "decline", label: "Don't allow" }],
    });
    await e.answer(card, "decline");
    expect((await said).text).toBe("The person declined this. Nothing was done.");
    await nothingSent(e);
  });

  it("#4325: a file that changed after the card came up isn't sent, nor are the others", async () => {
    const e = await engine({ files, permissions: "ask" });
    const said = e.send(["report.pdf", "notes.md"]);
    const card = await e.openCard();
    e.write("notes.md", "Other");
    await e.answer(card, "allow_once");
    expect(await said).toEqual({
      error: true,
      text:
        "notes.md changed after the person was asked, so their yes doesn't cover it. Ask again " +
        "if it should still go. Nothing was sent.",
    });
    await nothingSent(e);
  });

  it("#4325: a call whose file can't go is refused with no card", async () => {
    const e = await engine({ files, permissions: "ask" });
    expect((await e.send(["report.pdf", "gone.md"])).text).toBe(
      "gone.md isn't in your folder. Nothing was sent.",
    );
    expect((await e.shown(e.taskId)).requests).toEqual([]);
  });
});

describe("#4325: an engine that stops half-way", () => {
  it("#4325: before the message is kept, leaves no message and no file", async () => {
    const e = await engine({ files: { "report.pdf": "%PDF report" }, permissions: "ask" });
    void e.send(["report.pdf"]).catch(() => {});
    await e.openCard();
    await e.started.close();
    // Bytes taken in for a message that was never kept.
    mkdirSync(join(e.home, "files"), { recursive: true });
    writeFileSync(join(e.home, "files", "a".repeat(64)), "half");
    const again = await e.start();
    expect(await e.sent(again.peer)).toEqual([]);
    expect(existsSync(join(e.ferns, "received"))).toBe(false);
    expect(e.stored()).toEqual([]);
  });

  // This closes the engine mid-delivery and starts it again on the same files.
  it(
    "#4325: once the message is kept, the next start puts every file there before the bot reads it",
    async () => {
      const e = await engine({ files: { "report.pdf": "%PDF report", "notes.md": "Notes" } });
      const open = e.fern.holdOpening();
      await e.send(["report.pdf", "notes.md"]);
      await vi.waitFor(() => expect(e.fern.opened).toHaveLength(1));
      expect(e.received()).toEqual({});
      const closed = e.started.close();
      open();
      await closed;
      expect(e.received()).toEqual({});
      const fern = agent();
      await e.start(fern);
      await vi.waitFor(() => expect(fern.turns).toHaveLength(1));
      expect(fern.turns[0]!.files!.map(({ path }) => basename(path))).toEqual([
        "report.pdf",
        "notes.md",
      ]);
      expect(e.received()).toEqual({ "report.pdf": "%PDF report", "notes.md": "Notes" });
    },
    process.platform === "win32" ? 60_000 : undefined,
  );

  it("#4325: with some of the files there, puts the rest there and none twice", () => {
    const folder = tempDir("received-");
    const store = tempDir("received-store-");
    const placed = new Map<string, string>();
    const file = (id: string, text: string): ReceivedFile => {
      writeFileSync(join(store, id), text);
      return {
        id,
        name: "report.pdf",
        hash: createHash("sha256").update(text).digest("hex"),
        size: Buffer.byteLength(text),
        from: join(store, id),
        placed: placed.get(id),
      };
    };
    const put = () =>
      receiveFiles(
        folder,
        [file("1", "one"), file("2", "two"), file("3", "three")],
        false,
        ({ id }, name) => {
          placed.set(id, name);
        },
      ).map((path) => basename(path));
    const all = ["report.pdf", "report (2).pdf", "report (3).pdf"];
    expect(put()).toEqual(all);
    // The third's name was kept and its copy only begun.
    rmSync(join(folder, "received", "report (3).pdf"));
    writeFileSync(join(folder, "received", ".3.tmp"), "th");
    expect(put()).toEqual(all);
    expect(readdirSync(join(folder, "received")).sort()).toEqual([...all].sort());
    // A copy the bot changed is its own: the message's file goes beside it.
    writeFileSync(join(folder, "received", "report (2).pdf"), "mine");
    expect(put()).toEqual(["report.pdf", "report (4).pdf", "report (3).pdf"]);
  });

  it("#4325: when one file can't be put there, those put there with it go again", () => {
    const folder = tempDir("received-");
    const store = tempDir("received-store-");
    writeFileSync(join(store, "1"), "one");
    const file = (id: string): ReceivedFile => ({
      id,
      name: `${id}.txt`,
      hash: "",
      size: 3,
      from: join(store, id),
    });
    expect(() => receiveFiles(folder, [file("1"), file("gone")], false, () => {})).toThrow();
    expect(readdirSync(join(folder, "received"))).toEqual([]);
  });

  /**
   * Nova sends Fern two files, and the engine is killed with the first in `received/` and the second
   * only begun: its home is as the disk held it then, for `start` to start on again. `linked`: killed
   * a moment earlier in the first, whose copy still has its temporary name too.
   */
  async function killedHalfWay(linked: boolean) {
    const e = await engine({ files: { "report.pdf": "%PDF report", "notes.md": "Notes" } });
    const home = join(tempDir("engine-bot-files-killed-"), "home");
    onReceived.link = (path) => {
      if (basename(path) !== "notes.md") return;
      onReceived.link = undefined;
      cpSync(e.home, home, { recursive: true });
    };
    await e.send(["report.pdf", "notes.md"]);
    await vi.waitFor(() => expect(e.fern.turns).toHaveLength(1));
    await e.started.close();
    // A turn goes on only in the folder it began in.
    rmSync(e.home, { recursive: true, maxRetries: 8 });
    renameSync(home, e.home);
    const received = join(e.ferns, "received");
    const [taskId] = readdirSync(join(e.home, "task-files"));
    const half = readdirSync(received).find((name) => name.endsWith(".tmp"))!;
    expect(readdirSync(received).sort()).toEqual([half, "report.pdf"].sort());
    if (linked) {
      const first = readdirSync(join(e.home, "task-files", taskId!)).find(
        (id) => half !== `.${id}.tmp`,
      )!;
      linkSync(join(received, "report.pdf"), join(received, `.${first}.tmp`));
    }
    return { start: e.start, taskId: taskId!, received };
  }

  // Both cases copy the live engine home and restart the engine from that interrupted copy.
  it.each([false, true])(
    "#4325: killed with one of two copies made, it starts again with each file there once and the run goes on (still linked: %s)",
    async (linked) => {
      const { start, received } = await killedHalfWay(linked);
      const fern = agent();
      await start(fern);
      await vi.waitFor(() => expect(fern.turns).toHaveLength(1));
      expect(fern.turns[0]!.files!.map(({ path }) => path)).toEqual([
        join(received, "report.pdf"),
        join(received, "notes.md"),
      ]);
      expect(readdirSync(received).sort()).toEqual(["notes.md", "report.pdf"]);
      expect(readFileSync(join(received, "report.pdf"), "utf8")).toBe("%PDF report");
      expect(readFileSync(join(received, "notes.md"), "utf8")).toBe("Notes");
    },
    process.platform === "win32" ? 60_000 : undefined,
  );

  it("#4325: on a full disk the run says why, no file is left there, and the bot is given nothing", async () => {
    const full = () => {
      onReceived.copy = () => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      };
    };
    const ended = async (started: Awaited<ReturnType<typeof startEngine>>, taskId: string) => {
      const peer = await owner(started.port);
      return vi.waitFor(async () => {
        peer.send({ t: "follow", stream: "task", taskId });
        const task = await until(peer, (each) => each.t === "task.snapshot");
        peer.send({ t: "unfollow", stream: "task", taskId });
        const [turn] = task.turns as Frame[];
        expect(turn).toMatchObject({
          status: "failed",
          failureMessage: FILES_NOT_READY,
          // Not given: a new conversation isn't told of the message, nor of its files.
          handed: false,
        });
      });
    };
    const e = await engine({ files: { "report.pdf": "%PDF report", "notes.md": "Notes" } });
    let copies = 0;
    onReceived.copy = () => {
      if (++copies === 2) full();
      if (copies === 2) onReceived.copy!("");
    };
    await e.send(["report.pdf", "notes.md"]);
    await ended(e.started, (await e.sent())[0]!);
    expect(e.received()).toEqual({});
    expect(e.fern.turns).toEqual([]);

    // The same once a crash left one of them there.
    onReceived.copy = undefined;
    const { start, taskId, received } = await killedHalfWay(false);
    full();
    const fern = agent();
    await ended((await start(fern)).started, taskId);
    expect(readdirSync(received)).toEqual([]);
    expect(fern.turns).toEqual([]);
  });

  it("#4325: copies the bot was given before stay when one can't be put back", () => {
    const folder = tempDir("received-");
    const store = tempDir("received-store-");
    writeFileSync(join(store, "1"), "one");
    const hash = createHash("sha256").update("one").digest("hex");
    const one = { id: "1", name: "1.txt", hash, size: 3, from: join(store, "1") };
    const gone = { ...one, id: "2", from: join(store, "gone") };
    receiveFiles(folder, [one], false, () => {});
    const again = [{ ...one, placed: "1.txt" }, gone];
    expect(() => receiveFiles(folder, again, true, () => {})).toThrow();
    expect(readdirSync(join(folder, "received"))).toEqual(["1.txt"]);
  });
});
