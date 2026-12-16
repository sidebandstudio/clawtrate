import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type PathLike,
} from "node:fs";
import type * as Fs from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type OpenSessionInput,
  type ScriptedAgentOptions,
  type ScriptStep,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type * as Import from "@clawtrate/import";
import { readOpenClawHome, summarize } from "@clawtrate/import";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  DECOY,
  holdAlone,
  makeAgentDatabase,
  makeHome,
  message,
  treeHash,
  write,
  writeChat,
  writeEvents,
  type MadeHome,
} from "../../import/test/make-home.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  CHOSEN_LINK,
  CHOSEN_MISSING,
  CHOSEN_PATH_MAX_CHARS,
  CHOSEN_REFUSED,
  checkBots,
  checkImports,
  createBotResolver,
  createCheckInScheduler,
  createTurnRunner,
  ENGINE_PROTOCOL,
  FRESH_START_TEXT,
  importEffectHandlers,
  importReaders,
  Live,
  openRecord,
  readBotFile,
  startEngine,
  writeBotFile,
  type EngineRecord,
  type ImportFrom,
  type ImportRow,
  type ListedCheckIn,
  type ShellTask,
  type StoredEvent,
} from "../src/index.ts";
import { LEFT_ITEMS_MAX, unescapedSpaces } from "../src/import/work.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createUploads } from "../src/tools/uploads.ts";
import { CHAT_CHANGED, CHAT_WRITTEN_IN } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

// A caller without the scopes in `drop`, for the tests that need one.
const scopes = vi.hoisted(() => ({ drop: [] as string[] }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      return given?.filter((scope) => !scopes.drop.includes(scope));
    },
  };
});

// Counts the messages each chat's reader has given, to see that pages are taken one at a time;
// `hold` makes a chat's reader wait before its `at`th message.
const pulled = vi.hoisted(() => ({
  byChat: new Map<string, number>(),
  hold: undefined as
    | { chat: string; at: number; reached: () => void; until: Promise<void> }
    | undefined,
  /** The chat's reader fails before its `at`th message, once. */
  fail: undefined as { chat: string; at: number } | undefined,
  /** Runs once, after the copy next finds that `root` still leads where it did. */
  afterRootCheck: undefined as { root: string; run: () => void } | undefined,
  /** Each runs once, after the copy next finds the entry at its path below a root. */
  afterFind: new Map<string, () => void>(),
  /** Runs once after the reader looks up this path. */
  afterLook: undefined as { path: string; run: () => void } | undefined,
  /** Runs once, after the next read of a home. */
  afterRead: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const lstatSync = ((path: PathLike, ...rest: never[]) => {
    const stat = original.lstatSync(path, ...rest);
    const armed = pulled.afterLook;
    if (armed?.path === String(path)) {
      pulled.afterLook = undefined;
      armed.run();
    }
    return stat;
  }) as typeof original.lstatSync;
  return { ...original, lstatSync, default: { ...original, lstatSync } };
});
vi.mock("@clawtrate/import", async (importOriginal) => {
  const original = await importOriginal<typeof Import>();
  const counted = <T extends Import.OpenClawHome>(home: T): T => {
    for (const bot of home.bots) {
      for (const chat of bot.chats) {
        const messages = chat.messages;
        chat.messages = async function* () {
          for await (const message of messages()) {
            const count = (pulled.byChat.get(chat.key) ?? 0) + 1;
            pulled.byChat.set(chat.key, count);
            if (pulled.fail?.chat === chat.key && pulled.fail.at === count) {
              pulled.fail = undefined;
              throw new Error("The reader could not go on.");
            }
            const hold = pulled.hold;
            if (hold?.chat === chat.key && hold.at === count) {
              pulled.hold = undefined;
              hold.reached();
              await hold.until;
            }
            yield message;
          }
        };
      }
    }
    return home;
  };
  const afterRead = <T>(home: T): T => {
    const run = pulled.afterRead;
    pulled.afterRead = undefined;
    run?.();
    return home;
  };
  return {
    ...original,
    stillLeads: (...args: Parameters<typeof original.stillLeads>) => {
      const holds = original.stillLeads(...args);
      const armed = pulled.afterRootCheck;
      if (holds && armed?.root === args[0]) {
        pulled.afterRootCheck = undefined;
        armed.run();
      }
      return holds;
    },
    findInside: (...args: Parameters<typeof original.findInside>) => {
      const found = original.findInside(...args);
      const run = "path" in found ? pulled.afterFind.get(found.path) : undefined;
      if ("path" in found && run !== undefined) {
        pulled.afterFind.delete(found.path);
        run();
      }
      return found;
    },
    readOpenClawHome: (...args: Parameters<typeof original.readOpenClawHome>) =>
      afterRead(counted(original.readOpenClawHome(...args))),
    readHermesHome: (...args: Parameters<typeof original.readHermesHome>) =>
      afterRead(counted(original.readHermesHome(...args))),
  };
});

// Runs once, just after the next lstat of `path` through `node:fs/promises`: a file changed
// between the copy's look and its open. `opened` keeps each path opened through it.
const looked = vi.hoisted(() => ({
  next: undefined as { path: string; run: () => void } | undefined,
  opened: [] as string[],
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>();
  const lstat = (async (path: PathLike, ...rest: never[]) => {
    const stat = await original.lstat(path, ...rest);
    const armed = looked.next;
    if (armed?.path === String(path)) {
      looked.next = undefined;
      armed.run();
    }
    return stat;
  }) as typeof original.lstat;
  const open = (async (path: PathLike, ...rest: never[]) => {
    looked.opened.push(String(path));
    return original.open(path, ...rest);
  }) as typeof original.open;
  return { ...original, lstat, open, default: { ...original, lstat, open } };
});

// Bot work of each kind held here waits until its promise settles: a removal or a restore being
// written while an import runs.
const botWork = { holds: new Map<string, Promise<void>>() };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const T0 = 1_764_500_000;
// Copying both bots' files and chats can take more than a second on a busy runner.
const IMPORT_WAIT = { timeout: 5_000 };

/**
 * Makes `path` unreadable until the returned function gives it `mode` back: a file can't be opened
 * and a folder can't be listed. Windows keeps no such mode; there another program holds it open,
 * sharing nothing.
 */
function unreadable(path: string, mode: number): () => void {
  if (process.platform === "win32") return holdAlone(path);
  chmodSync(path, statSync(path).isDirectory() ? 0o300 : 0o000);
  return () => chmodSync(path, mode);
}

/**
 * Makes `folder` refuse new entries until the returned function puts it back. Windows keeps no
 * such mode; there a rule denies this account adding a file or a folder to it.
 */
function refuseNewEntries(folder: string): () => void {
  if (process.platform !== "win32") {
    chmodSync(folder, 0o500);
    return () => chmodSync(folder, 0o700);
  }
  const user = /"(S-1-[\d-]+)"/.exec(
    execFileSync("whoami", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }),
  )?.[1];
  if (user === undefined) throw new Error("whoami gave no account");
  execFileSync("icacls", [folder, "/deny", `*${user}:(WD,AD)`], { stdio: "ignore" });
  return () => execFileSync("icacls", [folder, "/remove:d", `*${user}`], { stdio: "ignore" });
}

/** An engine in a temporary home: its record, bots, turns on the scripted agent, and a socket. */
async function engine(
  from: ImportFrom,
  home = tempDir("engine-"),
  script: Partial<ScriptedAgentOptions> = {},
) {
  const record = openRecord(join(home, "record.sqlite"), { newId: randomUUID });
  onTestFinished(() => record.close());
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  const opened: string[] = [];
  const agent = new ScriptedAgent({ turns: [], ...script });
  const watched = new Proxy(agent, {
    get(target, key) {
      if (key === "openSession") opened.push("session");
      const value = Reflect.get(target, key) as unknown;
      // Called on the agent itself, which keeps its fields private.
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  const agents = new Map([
    ["codex", watched],
    ["claude", watched],
  ]);
  const resolveBot = createBotResolver({ record, botsRoot, rules: "" });
  const clock = {
    now: Date.now,
    after(ms: number, fn: () => void) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const runner = createTurnRunner({ record, agents, resolveBot, live: new Live(), clock });
  onTestFinished(() => runner.close());
  checkBots({ record, botsRoot });
  checkImports({ record });
  const held = Object.entries(botEffectHandlers(record, botsRoot)).map(([kind, handler]) => [
    kind,
    async (effect: Parameters<typeof handler>[0]) => {
      await botWork.holds.get(kind);
      return handler(effect);
    },
  ]);
  const handlers = {
    ...runner.handlers,
    ...Object.fromEntries(held),
    ...importEffectHandlers({ record, botsRoot, importFrom: from, engineHome: home }),
  };
  const worker = record.startWorker({ handlers });
  // A person's files go up with the `file.put` calls, as the engine's own socket takes them.
  const files = createFileStore(home);
  const uploads = createUploads({
    record,
    files,
    sweep: () => sweepUnused(record, files),
    home,
    clock,
  });
  onTestFinished(() => uploads.close());
  const server = await serve(record, {
    readers: importReaders({ record, importFrom: from, engineHome: home, botsRoot }),
    callers: uploads.callers,
  });
  return { home, record, botsRoot, worker, opened, agent, peer: await owner(server.port) };
}

type Engine = Awaited<ReturnType<typeof engine>>;

let frames = 0;
/** Sends a frame and returns its answer's value, or its reason when refused. */
async function ask(peer: Peer, t: "read" | "command" | "call", kind: string, payload: object) {
  const id = `frame-${++frames}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id !== id) continue;
    return frame.ok === true
      ? t === "command"
        ? frame.made
        : frame.value
      : { refused: frame.reason };
  }
}

type Preview = { bots: { source: string; name: string }[] } & Record<string, unknown>;

/**
 * Every bot of the one home there is, brought over, waited for to the end: all the engine's work,
 * or with `drain` false only the import's, while a turn is held.
 */
async function importAll(e: Engine, agent = "codex", drain = true): Promise<ImportRow> {
  const { homes } = (await ask(e.peer, "read", "import.homes", {})) as { homes: { id: string }[] };
  expect(homes).toHaveLength(1);
  const home = homes[0]?.id as string;
  const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
  const bots = preview.bots.map((bot) => bot.source);
  const made = (await ask(e.peer, "command", "import.start", { home, bots, agent })) as string[];
  const row = () => e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
  if (drain) await e.worker.drain();
  else await vi.waitFor(() => expect(row().status).not.toBe("running"), IMPORT_WAIT);
  return row();
}

/** Arm a folder change for the import's own read after the preview has finished. */
async function importAfterPreview(e: Engine, arm: () => void): Promise<ImportRow> {
  const { homes } = (await ask(e.peer, "read", "import.homes", {})) as { homes: { id: string }[] };
  const home = homes[0]?.id as string;
  const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
  arm();
  onTestFinished(() => void (pulled.afterLook = undefined));
  onTestFinished(() => void (pulled.afterRead = undefined));
  looked.opened.length = 0;
  const bots = preview.bots.map((bot) => bot.source);
  const made = (await ask(e.peer, "command", "import.start", {
    home,
    bots,
    agent: "codex",
  })) as string[];
  await e.worker.drain();
  expect(pulled.afterRead).toBeUndefined();
  return e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
}

/**
 * Every bot of the one home there is, brought over, with each folder in `swapped` replaced by a
 * junction to its target just after the import's own read of the home: the preview's read and the
 * import's see plain folders. Nothing under a replaced folder is opened through `node:fs/promises`.
 */
async function importSwapped(
  e: Engine,
  swapped: readonly (readonly [folder: string, target: string])[],
): Promise<ImportRow> {
  const row = await importAfterPreview(e, () => {
    pulled.afterRead = () => {
      for (const [folder, target] of swapped) {
        rmSync(folder, { recursive: true });
        symlinkSync(target, folder, "junction");
      }
    };
  });
  const through = looked.opened.filter((path) =>
    swapped.some(([folder]) => path.startsWith(`${folder}${sep}`)),
  );
  expect(through).toEqual([]);
  return row;
}

/** Every file under `folder` with its bytes. */
function filesUnder(folder: string): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  const visit = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) visit(full);
      else files[relative(folder, full)] = readFileSync(full);
    }
  };
  visit(folder);
  return files;
}

/** What the record holds of a task: its messages and work items. */
function taskOf(e: Engine, task: ShellTask) {
  const { messages, items, turns } = e.record.snapshot(task.id);
  return {
    bot: task.botId,
    title: task.title,
    status: task.status,
    messages: messages.map((message) => `${message.role}: ${message.text}`),
    ordinals: messages.map((message) => message.ordinal),
    items: items.map((item) => `${item.title} ${item.status}: ${String(item.detail)}`),
    turns: turns.map((turn) => turn.status),
  };
}

/** What the record holds of the imported tasks, by title: their messages and work items. */
function tasksOf(e: Engine) {
  // The chats brought over: each bot's main task, made with it, aside.
  return e.record
    .shell()
    .tasks.filter((task) => !task.isMain)
    .map((task) => taskOf(e, task));
}

/** The bot's main task, as `taskOf` gives it. */
function mainOf(e: Engine, botId: string) {
  const main = e.record.shell().tasks.find((task) => task.botId === botId && task.isMain);
  return taskOf(e, main as ShellTask);
}

/** The engine's queued work of a kind, read from its record file. */
function effectsOf(e: Engine, kind: string): number {
  const db = new DatabaseSync(join(e.home, "record.sqlite"), { readOnly: true });
  try {
    return Number(db.prepare("SELECT count(*) AS n FROM effects WHERE kind = ?").get(kind)?.n);
  } finally {
    db.close();
  }
}

/** No decoy anywhere in the engine's home: the record and the bots. */
function expectNoDecoy(e: Engine): void {
  for (const [path, bytes] of Object.entries(filesUnder(e.home))) {
    expect(bytes.includes(DECOY), path).toBe(false);
  }
}

describe("bringing bots over", () => {
  it("F-751: records one start for two agents and gives the same run on replay", async () => {
    const made = makeHome();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const home = homes[0]!.id;
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
    const bots = preview.bots.map((bot) => bot.source);
    const agent = { [bots[1]!]: "claude", [bots[0]!]: "codex" };
    for (const bad of [
      { [bots[0]!]: "codex" },
      { ...agent, extra: "claude" },
      { ...agent, [bots[1]!]: "x" },
    ]) {
      expect(await ask(e.peer, "command", "import.start", { home, bots, agent: bad })).toEqual({
        refused: "Choose an agent for the bots.",
      });
    }
    const start = {
      id: "mixed",
      kind: "import.start",
      payload: { home, bots, agent },
      at: Date.now(),
    };
    const { receipt } = e.record.commit(start);
    expect(receipt.status).toBe("accepted");
    await e.worker.drain();
    const importId = receipt.made[0]!;
    expect(await ask(e.peer, "read", "import.result", { importId })).toMatchObject({
      status: "done",
      progress: { bots: { done: 2, total: 2 } },
      bots: bots.map((source) => ({ source, made: true })),
    });
    expect(e.record.shell().bots.map((bot) => [bot.name, bot.agent])).toEqual([
      ["Pebble", "codex"],
      ["Scout", "claude"],
    ]);
    expect(e.record.commit(start).receipt).toEqual(receipt);
    expect(effectsOf(e, "import.run")).toBe(1);
  });

  it("brings an OpenClaw home's two bots over, as they are, and leaves the home as it was", async () => {
    const made = makeHome();
    write(join(made.mainWorkspace, "avatars/pebble.png"), PNG);
    write(join(made.mainWorkspace, "skills/brew/.env"), `KEY=${DECOY}\n`);
    const before = treeHash(made.root);
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });

    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as { homes: object[] };
    expect(homes).toEqual([
      {
        id: expect.stringMatching(/^openclaw-/),
        product: "openclaw",
        name: "openclaw",
        readable: true,
      },
    ]);
    const row = await importAll(e);
    expect(treeHash(made.root)).toEqual(before);
    expect(row.status).toBe("done");

    // The bots, their files byte for byte, their skills; the picture checked from its bytes.
    const source = readOpenClawHome(made.dir);
    const counts = summarize(source).each;
    const bots = e.record.shell().bots;
    expect(bots.map((bot) => [bot.name, bot.agent, bot.picture])).toEqual([
      ["Pebble", "codex", "picture.png"],
      ["Scout", "codex", null],
    ]);
    for (const [index, bot] of source.bots.entries()) {
      const id = bots[index]?.id as string;
      for (const file of bot.files) {
        expect(readFileSync(join(e.botsRoot, id, file.name)), file.name).toEqual(
          readFileSync(file.path),
        );
      }
      const result = row.bots[index];
      expect(result).toMatchObject({ botId: id, source: expect.stringContaining(bot.id) });
      const each = counts[index];
      expect(result?.came).toMatchObject({ files: each?.files, skills: each?.skills });
      expect(result?.came.chats ?? 0).toBe(each?.chats);
      // Every schedule of this home comes over as a check-in.
      expect(result?.came.schedules ?? 0).toBe(each?.schedules);
    }
    const pebble = bots[0]?.id as string;
    expect(readdirSync(join(e.botsRoot, pebble, "skills")).sort()).toEqual([
      "brew",
      "notes",
      "weather",
    ]);
    expect(readFileSync(join(e.botsRoot, pebble, "skills/brew/SKILL.md"))).toEqual(
      readFileSync(join(made.mainWorkspace, "skills/brew/SKILL.md")),
    );
    expect(readdirSync(join(e.botsRoot, pebble, "skills/brew"))).toEqual(["SKILL.md"]);
    expect(row.bots[0]?.left).toMatchObject({ skillSecretFiles: 1, messagePictures: 1 });
    expect(row.bots[1]?.left).toMatchObject({ pictureAddress: 1 });

    // The chats: the main chat in the bot's main task, its messages in order and a line after
    // them, a tool call and its result as one item; the other chat a finished task.
    expect(tasksOf(e).map((task) => task.title)).toEqual(["Telegram"]);
    expect(mainOf(e, pebble)).toEqual({
      bot: pebble,
      title: "",
      status: "done",
      messages: [
        "person: What's on today?",
        "bot: Two meetings.",
        "bot: Standup at ten.",
        `system: ${FRESH_START_TEXT}`,
      ],
      ordinals: [1, 2, 3, 4],
      items: ["calendar completed: 10:00 standup"],
      turns: ["finished"],
    });
    expect(row.progress).toEqual({
      bots: { done: 2, total: 2 },
      chats: { done: 2, total: 2 },
      messages: { done: row.bots[0]?.came.messages },
    });

    // An imported task starts no turn, and the agent is never opened.
    await e.worker.drain();
    expect(effectsOf(e, "turn.start")).toBe(0);
    expect(e.opened).toEqual([]);
    expect(e.record.view((state) => state.unfinishedTurns())).toEqual([]);
    expect(e.record.shell().tasks.map((task) => task.unread)).toEqual([false, false, false]);
    expect(e.record.shell().import).toBeUndefined();
    expectNoDecoy(e);
    expect(e.peer.texts.join("\n")).not.toContain(DECOY);
  });

  it("brings a bot's theme over as its label, one line and cut to fit", async () => {
    const made = makeHome();
    const theme = `Finds\tsources ${"and checks them ".repeat(4)}`;
    write(
      join(made.researchWorkspace, "IDENTITY.md"),
      `- **Name:** Scout\n- **Theme:** ${theme}\n`,
    );
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    expect((await importAll(e)).status).toBe("done");
    const bots = e.record.shell().bots;
    const scout = bots.find((bot) => bot.name === "Scout");
    expect(scout?.label).toBe("Finds sources and checks them and checks");
    expect(bots.find((bot) => bot.name === "Pebble")?.label).toBeNull();
    const kept = JSON.parse(readFileSync(join(e.botsRoot, String(scout?.id), "bot.json"), "utf8"));
    expect(kept).toMatchObject({ name: "Scout", label: scout?.label });
  });

  it("brings each Hermes profile over, its files under this project's names", async () => {
    const made = makeHermesHome();
    write(join(made.dir, "skills/brew/.env"), `KEY=${DECOY}\n`);
    const before = treeHash(made.root);
    const e = await engine({ home: made.root, env: {} });
    const row = await importAll(e, "claude");
    expect(treeHash(made.root)).toEqual(before);
    expect(row.status).toBe("done");

    const bots = e.record.shell().bots;
    expect(bots.map((bot) => [bot.name, bot.agent])).toEqual([
      ["Atlas", "claude"],
      ["Coder Bot", "claude"],
      ["writer", "claude"],
    ]);
    const [atlas, coder, writer] = bots.map((bot) => join(e.botsRoot, bot.id));
    const read = (folder: string | undefined, name: string) =>
      readFileSync(join(folder as string, name), "utf8");
    expect(read(atlas, "SOUL.md")).toBe("# Soul\n");
    expect(read(atlas, "AGENTS.md")).toBe("# Agents\n");
    expect(read(atlas, "MEMORY.md")).toBe("Likes tea.\n");
    expect(read(atlas, "USER.md")).toBe("Lives by the sea.\n");
    expect(read(coder, "SOUL.md")).toBe("# Coder\n");
    expect(read(writer, "MEMORY.md")).toBe("Writes poems.\n");
    expect(readdirSync(join(atlas as string, "skills")).sort()).toEqual(["brew", "tidy"]);
    expect(row.bots[0]?.left).toMatchObject({ skillSecretFiles: 1, pictureNotImage: 1 });
    expect(row.bots[0]?.came).toMatchObject({ files: 4, skills: 2, chats: 3 });

    const tasks = tasksOf(e);
    expect(tasks.map((task) => task.title).sort()).toEqual(["Compacted", "Long chat", "Weather"]);
    const weather = tasks.find((task) => task.title === "Weather");
    expect(weather?.items).toEqual(["weather completed: Rain at noon"]);
    expect(weather?.messages.at(-1)).toBe("bot: Take an umbrella.");
    expect(tasks.find((task) => task.title === "Long chat")?.messages).toHaveLength(250);
    expect(effectsOf(e, "turn.start")).toBe(0);
    expectNoDecoy(e);
    expect(e.peer.texts.join("\n")).not.toContain(DECOY);
  });

  it("adds only what is new when run again, and keeps what was changed here", async () => {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} });
    await importAll(e);
    const first = { tasks: tasksOf(e), files: filesUnder(e.botsRoot) };
    const sequence = e.record.shell().sequence;

    // At once: nothing changes but the import's own row.
    const again = await importAll(e);
    expect(again.status).toBe("done");
    expect(tasksOf(e)).toEqual(first.tasks);
    expect(filesUnder(e.botsRoot)).toEqual(first.files);
    const kinds = e.record.eventsAfter(sequence).map((event) => event.kind);
    expect(kinds).toEqual(["import.started", "import.ended"]);

    // The source gains a chat, a message in an old chat and a skill; a file changes on each side.
    const db = new DatabaseSync(join(made.dir, "state.db"));
    db.prepare(
      "INSERT INTO sessions (id, source, started_at, title, archived) VALUES ('s-new', 'cli', ?, 'New chat', 0)",
    ).run(T0 + 5000);
    const message = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
    );
    message.run("s-new", "user", "Hello again", T0 + 5001);
    message.run("s-plain", "user", "line 250", T0 + 250);
    db.close();
    write(join(made.dir, "skills/garden/SKILL.md"), "---\nname: garden\n---\n");
    write(join(made.dir, "AGENTS.md"), "# Agents, changed in the source\n");
    write(join(made.dir, "SOUL.md"), "# Soul, changed in the source\n");
    const atlas = e.record.shell().bots[0]?.id as string;
    const soul = readBotFile(e.botsRoot, atlas, "SOUL.md");
    writeBotFile(e.botsRoot, atlas, "SOUL.md", "# Soul, changed here\n", soul.hash);

    const third = await importAll(e);
    expect(third.bots[0]?.came).toEqual({ filesUpdated: 1, skills: 1, chats: 1, messages: 2 });
    expect(third.bots[0]?.left).toMatchObject({ filesKept: 1 });
    expect(readFileSync(join(e.botsRoot, atlas, "AGENTS.md"), "utf8")).toBe(
      "# Agents, changed in the source\n",
    );
    expect(readFileSync(join(e.botsRoot, atlas, "SOUL.md"), "utf8")).toBe("# Soul, changed here\n");
    expect(readdirSync(join(e.botsRoot, atlas, "skills"))).toContain("garden");
    const tasks = tasksOf(e);
    expect(tasks.find((task) => task.title === "New chat")?.messages).toEqual([
      "person: Hello again",
    ]);
    const long = tasks.find((task) => task.title === "Long chat")?.messages;
    expect(long).toHaveLength(251);
    expect(long?.at(-1)).toBe("person: line 250");
    expect(e.record.shell().bots).toHaveLength(3);
  });

  it("keeps what came over before a stop or a restart, and a second run finishes it once", async () => {
    const made = makeHermesHome();
    const from = { home: made.root, env: {} };
    const whole = await engine(from);
    await importAll(whole);
    const expected = tasksOf(whole);

    /** Runs `interrupt` once, after the first page of messages is written. */
    const onFirstPage = (record: EngineRecord, interrupt: () => void) => {
      const stop = record.subscribe((event: StoredEvent) => {
        if (event.kind !== "import.messages") return;
        stop();
        interrupt();
      });
    };

    // A stop.
    const stopped = await engine(from);
    onFirstPage(stopped.record, () => {
      const running = stopped.record.shell().import?.id as string;
      stopped.record.commit({
        id: "stop-1",
        kind: "import.stop",
        payload: { importId: running },
        at: Date.now(),
      });
    });
    const first = await importAll(stopped);
    expect(first.status).toBe("stopped");
    expect(tasksOf(stopped).length).toBeLessThan(expected.length);
    expect((await importAll(stopped)).status).toBe("done");
    expect(sorted(tasksOf(stopped))).toEqual(sorted(expected));

    // A restart: the record closes under the import, and opens again in the same home.
    const home = tempDir("engine-");
    const before = await engine(from, home);
    const closed = new Promise<void>((resolve) =>
      onFirstPage(before.record, () => queueMicrotask(() => (before.record.close(), resolve()))),
    );
    const { homes } = (await ask(before.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(before.peer, "read", "import.preview", {
      home: homes[0]?.id,
    })) as Preview;
    await ask(before.peer, "command", "import.start", {
      home: homes[0]?.id,
      bots: preview.bots.map((bot) => bot.source),
      agent: "codex",
    });
    await closed;
    const after = await engine(from, home);
    const ended = after.record.view((state) => state.importRow(firstImport(after)));
    expect(ended?.status).toBe("stopped");
    expect((await importAll(after)).status).toBe("done");
    expect(sorted(tasksOf(after))).toEqual(sorted(expected));
  });

  it("writes a long chat a page at a time, as the reader gives it", async () => {
    const made = makeHermesHome();
    const db = new DatabaseSync(join(made.dir, "state.db"));
    const message = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-plain', ?, ?, ?)",
    );
    // One commit for the rows: a commit each waits on the disk 3,000 times, most of the test's
    // time on a slow disk, and the reader finds the same rows either way.
    db.exec("BEGIN");
    for (let n = 250; n < 3250; n += 1)
      message.run(n % 2 ? "assistant" : "user", `line ${n}`, T0 + n);
    db.exec("COMMIT");
    db.close();
    const e = await engine({ home: made.root, env: {} });
    const pages: number[] = [];
    // For each page of the long chat: how many messages the reader had given past those written.
    const ahead: number[] = [];
    let written = 0;
    pulled.byChat.clear();
    e.record.subscribe((event) => {
      if (event.kind !== "import.messages") return;
      const title = e.record.view((state) => state.task(event.taskId as string)?.title);
      if (title !== "Long chat") return;
      const size = (event.payload.messages as unknown[]).length;
      written += size;
      pages.push(size);
      ahead.push((pulled.byChat.get("s-plain") ?? 0) - written);
    });
    await importAll(e);
    expect(Math.max(...ahead)).toBeLessThanOrEqual(1);
    const long = tasksOf(e).find((task) => task.title === "Long chat");
    expect(long?.messages).toHaveLength(3250);
    expect(long?.messages.slice(-1)).toEqual(["bot: line 3249"]);
    expect(Math.max(...pages)).toBeLessThanOrEqual(CHAT_BATCH_MESSAGES);
    expect(pages.filter((size) => size === CHAT_BATCH_MESSAGES).length).toBe(16);
  }, 20_000);

  it("lets only a caller with manage look or start, and never the import's own commands", async () => {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} });
    for (const kind of ["import.messages", "import.task", "import.bot", "import.end"]) {
      expect(await ask(e.peer, "command", kind, {})).toEqual({ refused: "unknown command" });
    }
    scopes.drop = ["manage", "owner"];
    onTestFinished(() => void (scopes.drop = []));
    const { port } = await serve(e.record, {
      readers: importReaders({
        record: e.record,
        importFrom: { home: made.root, env: {} },
        engineHome: e.home,
        botsRoot: e.botsRoot,
      }),
    });
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    for (const kind of ["import.homes", "import.preview", "import.result"]) {
      expect(await ask(peer, "read", kind, {})).toEqual({ refused: "not allowed" });
    }
    const start = { home: "hermes-0123456789abcdef", bots: ["x"], agent: "codex" };
    expect(await ask(peer, "command", "import.start", start)).toEqual({ refused: "not allowed" });
    expect(await ask(peer, "command", "import.stop", { importId: "x" })).toEqual({
      refused: "not allowed",
    });
  });

  it("copies no file with more than one name, from a skill or from memory", async () => {
    const made = makeHome();
    const secret = join(made.dir, "credentials/whatsapp/creds.json");
    linkSync(secret, join(made.mainWorkspace, "skills/brew/ref.md"));
    linkSync(secret, join(made.mainWorkspace, "memory/hard.md"));
    const before = treeHash(made.root);
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { files: number; left: Record<string, number> }[];
    };
    const row = await importAll(e);
    expect(row.status).toBe("done");
    expect(treeHash(made.root)).toEqual(before);
    expectNoDecoy(e);
    const pebble = row.bots[0];
    expect(pebble?.left).toMatchObject({ skillFilesNotPlain: 1 });
    // The reader refuses the one under memory/, so the preview counts what is copied.
    expect(pebble?.came.files).toBe(preview.bots[0]?.files);
    expect(pebble?.left.linkedFiles).toBe(preview.bots[0]?.left.linkedFiles);
    expect(readdirSync(join(e.botsRoot, pebble?.botId as string, "memory"))).not.toContain(
      "hard.md",
    );
  });

  it("copies no file a link took the place of after the home was read", async () => {
    const made = makeHome();
    const agents = join(made.mainWorkspace, "AGENTS.md");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const home = homes[0]?.id as string;
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
    // The import's own read sees a plain file; the copy then finds a link to a file outside.
    pulled.afterRead = () => {
      rmSync(agents);
      symlinkSync(join(made.root, "outside/secret.md"), agents, "file");
    };
    onTestFinished(() => void (pulled.afterRead = undefined));
    const bots = preview.bots.map((bot) => bot.source);
    const started = (await ask(e.peer, "command", "import.start", {
      home,
      bots,
      agent: "codex",
    })) as string[];
    await e.worker.drain();
    const row = e.record.view((state) => state.importRow(started[0] as string)) as ImportRow;
    expect(pulled.afterRead).toBeUndefined();
    expect(row.status).toBe("done");
    expect(row.bots[0]?.left).toMatchObject({ filesNotPlain: 1 });
    expectNoDecoy(e);
  });

  it.runIf(process.platform === "win32")(
    "copies no file a link took the place of between the copy's look and its open, on Windows",
    async () => {
      const made = makeHome();
      const agents = join(made.mainWorkspace, "AGENTS.md");
      looked.next = {
        path: agents,
        run() {
          rmSync(agents);
          symlinkSync(join(made.root, "outside/secret.md"), agents, "file");
        },
      };
      onTestFinished(() => void (looked.next = undefined));
      const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
      const row = await importAll(e);
      expect(looked.next).toBeUndefined();
      expect(row.status).toBe("done");
      expect(row.bots[0]?.left).toMatchObject({ filesNotPlain: 1 });
      expectNoDecoy(e);
    },
  );

  it("F-727: leaves a protected folder out of a skill before copying any of its files", async () => {
    const made = makeHome();
    const hidden = join(made.mainWorkspace, "skills/brew/private");
    write(join(hidden, "note.md"), DECOY);
    mkdirSync(join(made.dir, "agents/research/agent"), { recursive: true });
    symlinkSync(hidden, join(made.dir, "agents/research/agent/codex-home"), "junction");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(row.bots[0]?.left.skillsUnreadable).toBe(1);
    expect(looked.opened).not.toContain(join(hidden, "note.md"));
    expectNoDecoy(e);
  });

  it.each([
    "home",
    "workspace",
    "agent",
    "skills",
    "profile",
    "skill",
    "database",
    "transcript",
  ] as const)(
    "F-751: requires another preview after replacing %s at the same path",
    async (part) => {
      const root = realpathSync.native(tempDir("oc-preview-"));
      const dir = join(root, part === "profile" ? ".hermes" : ".openclaw");
      const paths = {
        home: dir,
        workspace: join(dir, "workspace"),
        agent: join(dir, "agents/main/agent"),
        skills: join(dir, "skills"),
        profile: join(dir, "profiles/writer"),
        skill: join(dir, "skills/shared"),
        database: join(dir, "agents/main/agent/openclaw-agent.sqlite"),
        transcript: join(dir, "agents/main/sessions/a.jsonl"),
      };
      const path = paths[part];
      const put = () => {
        if (part === "profile") {
          write(join(dir, "config.yaml"), "");
          write(join(path, "SOUL.md"), "writer");
        } else {
          write(join(dir, "openclaw.json"), "{}");
          write(join(paths.workspace, "SOUL.md"), "main");
          write(join(paths.agent, "skills/local/SKILL.md"), "local");
          write(join(paths.skills, "shared/SKILL.md"), "shared");
          if (part === "database") makeAgentDatabase(path);
          if (part === "transcript") {
            write(
              join(dir, "agents/main/sessions/sessions.json"),
              JSON.stringify({ main: { sessionId: "a" } }),
            );
            write(path, JSON.stringify(message("m1", "user", "original")) + "\n");
          }
        }
      };
      put();
      const e = await engine({ home: root, env: {} });
      const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
        homes: { id: string }[];
      };
      const home = homes[0]?.id as string;
      const preview = async () =>
        ((await ask(e.peer, "read", "import.preview", { home })) as Preview).bots.map(
          (bot) => bot.source,
        );
      const start = async (bots: string[]) => {
        const [id] = (await ask(e.peer, "command", "import.start", {
          home,
          bots,
          agent: "codex",
        })) as string[];
        await e.worker.drain();
        return e.record.view((state) => state.importRow(id as string));
      };
      const old = await preview();
      renameSync(path, join(root, "saved"));
      put();
      // A later preview must not authorize an earlier selection on another device.
      const fresh = await preview();
      expect(await start(old)).toMatchObject({
        status: "failed",
        failure: "homeNotFound",
        bots: [],
      });
      expect(e.record.shell().bots).toEqual([]);
      expect(fresh).not.toEqual(old);
      expect(await start(fresh)).toMatchObject({ status: "done" });
      expect(e.record.shell().bots).toHaveLength(fresh.length);
      const ids = e.record.shell().bots.map((bot) => bot.id);
      renameSync(path, join(root, "saved-again"));
      put();
      expect(await start(await preview())).toMatchObject({ status: "done" });
      expect(e.record.shell().bots.map((bot) => bot.id)).toEqual(ids);
    },
  );

  it.each([
    { product: "openclaw", busy: "preview" },
    { product: "openclaw", busy: "import" },
    { product: "hermes", busy: "import" },
  ] as const)(
    "F-751: brings every chosen $product bot over when one's database is busy at the $busy",
    async ({ product, busy }) => {
      const made = product === "openclaw" ? makeHome() : makeHermesHome();
      const db =
        product === "openclaw"
          ? join(made.dir, "agents/main/agent/openclaw-agent.sqlite")
          : join(made.dir, "state.db");
      const journal = `${db}-journal`;
      const midWrite = () => writeFileSync(journal, "a write that never ends");
      if (busy === "preview") midWrite();
      const e = await engine({
        home: made.root,
        env: product === "openclaw" ? { OPENCLAW_STATE_DIR: made.dir } : {},
      });
      const row = await importAfterPreview(e, () =>
        busy === "preview" ? rmSync(journal) : midWrite(),
      );
      expect(row.status).toBe("done");
      expect(e.record.shell().bots).toHaveLength(row.bots.length);
      expect(row.bots.length).toBeGreaterThan(1);
      const [first, ...others] = row.bots;
      if (busy === "import") {
        expect(first?.came.chats).toBeUndefined();
        if (product === "openclaw") expect(first?.left.unreadableStores).toBe(1);
      } else expect(first?.came.chats).toBeGreaterThan(0);
      for (const other of others) expect(other.botId).not.toBeNull();
    },
    30_000,
  );

  it("F-751: requires another preview when a busy database was replaced since", async () => {
    const made = makeHome();
    const db = join(made.dir, "agents/main/agent/openclaw-agent.sqlite");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAfterPreview(e, () => {
      renameSync(db, `${db}.saved`);
      cpSync(`${db}.saved`, db);
      writeFileSync(`${db}-journal`, "a write that never ends");
    });
    expect(row).toMatchObject({ status: "failed", failure: "homeNotFound", bots: [] });
    expect(e.record.shell().bots).toEqual([]);
  }, 30_000);

  it.each(["stable", "replaced"])(
    "uses each bot's own view of a shared workspace and agent folder when they are %s",
    async (state) => {
      const root = realpathSync.native(tempDir("oc-shared-"));
      const dir = join(root, "openclaw");
      const workspace = join(root, "work");
      const agentDir = join(root, "agent");
      const list = ["first", "second"].map((id) => ({
        id,
        workspace,
        agentDir,
        identity: { avatar: "avatar.png" },
      }));
      write(join(dir, "openclaw.json"), JSON.stringify({ agents: { list } }));
      const put = (text: string) => {
        write(join(workspace, "SOUL.md"), text);
        write(join(workspace, "avatar.png"), PNG);
        write(join(workspace, "skills/local/SKILL.md"), text);
        write(join(workspace, ".agents/skills/project/SKILL.md"), text);
        write(join(agentDir, "skills/own/SKILL.md"), text);
      };
      put("original");
      // The first bot's chat lookup follows its file and skill reads, before the second bot.
      mkdirSync(join(dir, "agents/first/agent"), { recursive: true });
      const e = await engine({ home: root, env: { OPENCLAW_STATE_DIR: dir } });
      // The preview and the worker must see the same pair of folders, in the same order.
      const swapBetweenBots = (preview: boolean) => {
        pulled.afterLook = {
          path: join(dir, "agents/first/agent/openclaw-agent.sqlite"),
          run() {
            if (state === "stable") return;
            renameSync(workspace, join(root, "old-work"));
            renameSync(agentDir, join(root, "old-agent"));
            if (preview) put("replacement");
            else {
              renameSync(join(root, "new-work"), workspace);
              renameSync(join(root, "new-agent"), agentDir);
            }
          },
        };
      };
      swapBetweenBots(true);
      const row = await importAfterPreview(e, () => {
        expect(pulled.afterLook).toBeUndefined();
        if (state === "replaced") {
          renameSync(workspace, join(root, "new-work"));
          renameSync(agentDir, join(root, "new-agent"));
          renameSync(join(root, "old-work"), workspace);
          renameSync(join(root, "old-agent"), agentDir);
        }
        swapBetweenBots(false);
      });
      expect(pulled.afterLook).toBeUndefined();
      expect(row.status).toBe("done");
      expect(row.bots).toHaveLength(2);
      for (const [index, bot] of row.bots.entries()) {
        const here = join(e.botsRoot, bot.botId as string);
        if (index === 0 && state === "replaced") {
          expect(bot.left).toMatchObject({
            filesVanished: 1,
            pictureUnreadable: 1,
            skillsUnreadable: 3,
          });
          expect(bot.came.files).toBeUndefined();
          expect(bot.came.skills).toBeUndefined();
          expect(e.record.shell().bots[index]?.picture).toBeNull();
          continue;
        }
        expect(bot.came).toMatchObject({ files: 1, skills: 3 });
        expect(e.record.shell().bots[index]?.picture).toBe("picture.png");
        const text = state === "stable" ? "original" : "replacement";
        expect(readFileSync(join(here, "SOUL.md"), "utf8")).toBe(text);
        for (const name of ["local", "project", "own"]) {
          expect(readFileSync(join(here, "skills", name, "SKILL.md"), "utf8")).toBe(text);
        }
      }
    },
  );

  it.each(["openclaw", "hermes"])(
    "F-727: never copies a replacement skill inside the same %s folder",
    async (product) => {
      const made = product === "openclaw" ? makeHome() : makeHermesHome();
      const folder = join("mainWorkspace" in made ? made.mainWorkspace : made.dir, "skills/brew");
      const e = await engine({
        home: made.root,
        env: product === "openclaw" ? { OPENCLAW_STATE_DIR: made.dir } : {},
      });
      const row = await importAfterPreview(e, () => {
        pulled.afterRead = () => {
          renameSync(folder, folder + "-old");
          write(join(folder, "SKILL.md"), DECOY);
        };
      });
      expect(row.bots[0]?.left.skillsUnreadable).toBe(1);
      expect(looked.opened).not.toContain(join(folder, "SKILL.md"));
      expectNoDecoy(e);
    },
  );

  it.each(["missing", "replaced"])(
    "F-727: lists the home skills left behind when the skills folder is %s after reading",
    async (state) => {
      const made = makeHome();
      const skills = join(made.dir, "skills");
      const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
      const row = await importAfterPreview(e, () => {
        pulled.afterRead = () => {
          renameSync(skills, join(made.root, "old-skills"));
          if (state === "replaced") {
            write(join(skills, "weather/SKILL.md"), DECOY);
            write(join(skills, "brew/SKILL.md"), DECOY);
          }
        };
      });
      expect(row.status).toBe("done");
      expect(looked.opened.filter((path) => path.startsWith(skills + sep))).toEqual([]);
      expectNoDecoy(e);
      const [first, second] = row.bots;
      expect(first?.came).toMatchObject({ skills: 2, chats: 2 });
      expect(first?.left.skillsUnreadable).toBe(1);
      expect(second?.left.skillsUnreadable).toBe(2);
      for (const bot of row.bots) {
        expect(bot.items).toContainEqual({
          code: "skillsUnreadable",
          where: join("skills", "weather"),
        });
      }
    },
  );

  it("copies nothing through a folder a junction took the place of after the home was read, and still copies from a workspace the settings name through one", async () => {
    const made = makeHome();
    // The workspace the settings name for Scout is a junction to a local folder, as allowed.
    const research = `${made.researchWorkspace}-real`;
    renameSync(made.researchWorkspace, research);
    symlinkSync(research, made.researchWorkspace, "junction");
    const away = join(made.root, "away");
    write(join(away, "projects/garden.md"), `${DECOY} memory\n`);
    write(join(away, "avatars/pebble.png"), new Uint8Array([...PNG, ...Buffer.from(DECOY)]));
    write(join(away, "brew/SKILL.md"), `---\nname: brew\ndescription: ${DECOY}\n---\n`);
    write(join(away, "agents/skills/notes/SKILL.md"), `---\nname: notes\n---\n${DECOY}\n`);
    write(join(away, "home-skills/weather/SKILL.md"), `---\nname: weather\n---\n${DECOY}\n`);
    write(join(away, "home-skills/brew/SKILL.md"), `---\nname: brew\n---\n${DECOY}\n`);
    // Folders below the roots the reader took as given: the workspace and the home.
    const swapped = [
      [join(made.mainWorkspace, "memory", "projects"), join(away, "projects")],
      [join(made.mainWorkspace, "avatars"), join(away, "avatars")],
      [join(made.mainWorkspace, "skills", "brew"), join(away, "brew")],
      [join(made.mainWorkspace, ".agents"), join(away, "agents")],
      [join(made.dir, "skills"), join(away, "home-skills")],
    ] as const;
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importSwapped(e, swapped);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    const [pebble, scout] = row.bots;
    expect(pebble?.left).toMatchObject({
      filesNotPlain: 1,
      pictureNotPlain: 1,
      skillsUnreadable: 3,
    });
    expect(scout?.left).toMatchObject({ skillsUnreadable: 2 });
    expect(scout?.came.files).toBe(2);
    // What no junction leads to still comes.
    expect(readdirSync(join(e.botsRoot, pebble?.botId as string, "memory"))).toContain(
      "2026-11-30.md",
    );
  });

  it("copies nothing through a folder a junction took the place of after a Hermes home was read", async () => {
    const made = makeHermesHome();
    const away = join(made.root, "away");
    write(join(away, "memories/MEMORY.md"), `${DECOY} memory\n`);
    write(join(away, "memories/USER.md"), `${DECOY} user\n`);
    write(join(away, "assets/avatar.png"), new Uint8Array([...PNG, ...Buffer.from(DECOY)]));
    write(join(away, "house/tidy/SKILL.md"), `---\nname: tidy\n---\n${DECOY}\n`);
    const e = await engine({ home: made.root, env: {} });
    const row = await importSwapped(e, [
      [join(made.dir, "memories"), join(away, "memories")],
      [join(made.dir, "assets"), join(away, "assets")],
      [join(made.dir, "skills", "house"), join(away, "house")],
    ]);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    // The home's root is the profile `default`, read first.
    expect(row.bots[0]?.left).toMatchObject({
      filesNotPlain: 2,
      pictureNotPlain: 1,
      skillsUnreadable: 1,
    });
  });

  it("copies nothing from a workspace a junction took the place of after the home was read, and still copies through a junction there before", async () => {
    const made = makeHome();
    // The workspace the settings name for Scout is a junction to a local folder, kept as it was.
    const research = `${made.researchWorkspace}-real`;
    renameSync(made.researchWorkspace, research);
    symlinkSync(research, made.researchWorkspace, "junction");
    const away = join(made.root, "away");
    for (const name of ["AGENTS.md", "SOUL.md", "memory/2026-11-30.md"])
      write(join(away, name), `${DECOY} ${name}\n`);
    write(join(away, "avatars/pebble.png"), new Uint8Array([...PNG, ...Buffer.from(DECOY)]));
    write(join(away, "skills/brew/SKILL.md"), `---\nname: brew\n---\n${DECOY}\n`);
    write(join(away, ".agents/skills/notes/SKILL.md"), `---\nname: notes\n---\n${DECOY}\n`);
    const files = readOpenClawHome(made.dir).bots[0]?.files.length;
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    // Pebble's workspace itself, the folder the reader took as given.
    const row = await importSwapped(e, [[made.mainWorkspace, away]]);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    const [pebble, scout] = row.bots;
    expect(pebble?.came.files).toBeUndefined();
    expect(pebble?.left).toMatchObject({
      filesVanished: files,
      pictureUnreadable: 1,
      skillsUnreadable: 2,
    });
    // The home's own skill still comes, and so does Scout's workspace.
    expect(pebble?.came.skills).toBe(1);
    expect(scout?.came.files).toBe(2);
  });

  it("reads no file once a junction takes the place of its root between the copy's look and its open", async () => {
    const made = makeHome();
    const away = join(made.root, "away");
    write(join(away, "avatars/pebble.png"), new Uint8Array([...PNG, ...Buffer.from(DECOY)]));
    // Just after the copy's first look at Pebble's workspace, for its picture.
    pulled.afterRootCheck = {
      root: made.mainWorkspace,
      run() {
        rmSync(made.mainWorkspace, { recursive: true });
        symlinkSync(away, made.mainWorkspace, "junction");
      },
    };
    onTestFinished(() => void (pulled.afterRootCheck = undefined));
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(pulled.afterRootCheck).toBeUndefined();
    expect(row.status).toBe("done");
    expect(row.bots[0]?.left).toMatchObject({ pictureUnreadable: 1 });
    expectNoDecoy(e);
  });

  it("reads no file once a junction takes the place of a folder below its root after the copy found it there", async () => {
    const made = makeHome();
    const away = join(made.root, "away");
    write(join(away, "avatars/pebble.png"), new Uint8Array([...PNG, ...Buffer.from(DECOY)]));
    write(join(away, "brew/SKILL.md"), `---\nname: brew\ndescription: ${DECOY}\n---\n`);
    // Just after the copy finds each file below Pebble's workspace, the folder holding it becomes
    // a junction, and stays one.
    for (const [file, folder] of [
      ["avatars/pebble.png", "avatars"],
      ["skills/brew/SKILL.md", "skills/brew"],
    ] as const) {
      pulled.afterFind.set(join(made.mainWorkspace, file), () => {
        rmSync(join(made.mainWorkspace, folder), { recursive: true });
        symlinkSync(join(away, basename(folder)), join(made.mainWorkspace, folder), "junction");
      });
    }
    onTestFinished(() => pulled.afterFind.clear());
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect([...pulled.afterFind.keys()]).toEqual([]);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    expect(row.bots[0]?.left).toMatchObject({ pictureNotPlain: 1, skillFilesNotPlain: 1 });
  });

  it("lists no skill folder a junction takes the place of once the copy finds it, and takes no entry or size from there", async () => {
    const made = makeHome();
    const brew = join(made.mainWorkspace, "skills", "brew");
    const away = join(made.root, "away");
    write(join(away, "brew/SKILL.md"), `---\nname: brew\ndescription: ${DECOY}\n---\n`);
    write(join(away, "brew/notes.md"), `${DECOY}\n`);
    // Just after the copy first finds the skill's folder below Pebble's workspace, before it lists
    // the folder.
    pulled.afterFind.set(brew, () => {
      rmSync(brew, { recursive: true });
      symlinkSync(join(away, "brew"), brew, "junction");
    });
    onTestFinished(() => pulled.afterFind.clear());
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect([...pulled.afterFind.keys()]).toEqual([]);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    expect(row.bots[0]?.left).toMatchObject({ skillsUnreadable: 1 });
    expect(row.bots[0]?.left.skillFilesNotPlain).toBeUndefined();
  });

  it("copies nothing from a Hermes profile once a junction takes the place of the folder above it", async () => {
    const made = makeHermesHome();
    const away = join(made.root, "away");
    write(join(away, "coder/SOUL.md"), `${DECOY} coder\n`);
    write(join(away, "coder/assets/avatar.webp"), Buffer.from(`RIFF${DECOY}`));
    write(join(away, "writer/memories/MEMORY.md"), `${DECOY} writer\n`);
    const e = await engine({ home: made.root, env: {} });
    const row = await importSwapped(e, [[join(made.dir, "profiles"), away]]);
    expect(row.status).toBe("done");
    expectNoDecoy(e);
    const [atlas, coder, writer] = row.bots;
    expect(atlas?.came.files).toBe(4);
    expect(coder?.came.files).toBeUndefined();
    expect(coder?.left).toMatchObject({ filesVanished: 1, pictureUnreadable: 1 });
    expect(writer?.came.files).toBeUndefined();
    expect(writer?.left).toMatchObject({ filesVanished: 1 });
  });

  it.runIf(process.platform === "win32")(
    "finds a home a variable names in another letter case, as Windows reads it",
    async () => {
      const made = makeHome();
      const e = await engine({ home: made.root, env: { openclaw_state_dir: made.dir } });
      const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
        homes: { product: string; readable: boolean }[];
      };
      expect(homes).toEqual([expect.objectContaining({ product: "openclaw", readable: true })]);
    },
  );

  it("brings a chat over once when the source writes copies of its rows, and adds what is new after them", async () => {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} });
    await importAll(e);
    const first = tasksOf(e);
    const compacted = first.find((task) => task.title === "Compacted")?.messages ?? [];
    const columns = `session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp,
      reasoning, active, compacted, display_metadata, display_order, display_identity, message_uid`;
    const db = new DatabaseSync(join(made.dir, "state.db"));
    // A chat read row by row, and one read by display slot: a copy of one row of each.
    db.exec(`INSERT INTO messages (${columns}) SELECT ${columns} FROM messages
      WHERE (session_id = 's-plain' AND content = 'line 10')
         OR (session_id = 's-compact' AND content = 'Enjoy the sun.')`);
    db.close();
    expect((await importAll(e)).status).toBe("done");
    expect(tasksOf(e)).toEqual(first);

    const more = new DatabaseSync(join(made.dir, "state.db"));
    more
      .prepare(
        "INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-plain', 'user', 'line 250', ?)",
      )
      .run(T0 + 250);
    more
      .prepare(
        `INSERT INTO messages (session_id, role, content, timestamp, display_order, display_identity)
         VALUES ('s-compact', 'user', 'More sun?', ?, 7, ?)`,
      )
      .run(T0 + 2006, new Uint8Array([7]));
    more.close();
    await importAll(e);
    const tasks = tasksOf(e);
    const long = tasks.find((task) => task.title === "Long chat")?.messages;
    expect(long).toHaveLength(251);
    expect(long?.at(-1)).toBe("person: line 250");
    expect(tasks.find((task) => task.title === "Compacted")?.messages).toEqual([
      ...compacted,
      "person: More sun?",
    ]);
  });

  it("keeps two calls apart that share an id in two turns of a chat", async () => {
    const made = makeHermesHome();
    const db = new DatabaseSync(join(made.dir, "state.db"));
    db.prepare(
      "INSERT INTO sessions (id, source, started_at, title, archived) VALUES ('s-twice', 'cli', ?, 'Twice', 0)",
    ).run(T0 + 3000);
    const insert = db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp)
       VALUES ('s-twice', ?, ?, ?, ?, ?, ?)`,
    );
    const call = (name: string) =>
      JSON.stringify([{ id: "call_0", type: "function", function: { name, arguments: "{}" } }]);
    insert.run("user", "First?", null, null, null, T0 + 3001);
    insert.run("assistant", "", null, call("alpha"), null, T0 + 3002);
    insert.run("tool", "A", "call_0", null, "alpha", T0 + 3003);
    insert.run("user", "Second?", null, null, null, T0 + 3004);
    insert.run("assistant", "", null, call("beta"), null, T0 + 3005);
    insert.run("tool", "B", "call_0", null, "beta", T0 + 3006);
    db.close();
    const e = await engine({ home: made.root, env: {} });
    await importAll(e);
    const twice = tasksOf(e).find((task) => task.title === "Twice");
    expect(twice?.items).toEqual(["alpha completed: A", "beta completed: B"]);
    expect(twice?.turns).toEqual(["finished", "finished"]);
    await importAll(e);
    expect(tasksOf(e).find((task) => task.title === "Twice")).toEqual(twice);
  });

  it.each(["together", "later"])(
    "F-727: keeps Review and review separate when imported %s",
    async (when) => {
      const root = realpathSync.native(tempDir("oc-case-"));
      const dir = join(root, ".openclaw");
      write(join(dir, "openclaw.json"), "{}");
      const skill = (folder: string, name: string) => {
        write(join(dir, "skills", folder, "SKILL.md"), `---\nname: ${name}\n---\n`);
        write(join(dir, "skills", folder, folder + ".md"), name);
      };
      skill("one", "Review");
      skill("other", "other");
      const e = await engine({ home: root, env: {} });
      if (when === "later") await importAll(e);
      skill("two", "review");
      const row = await importAll(e);
      expect(row.status).toBe("done");
      const bot = row.bots[0]!;
      const skills = join(e.botsRoot, bot.botId as string, "skills");
      const separate = !statSync(join(skills, "OTHER"), { throwIfNoEntry: false });
      const together = when === "together";
      const names = readdirSync(skills).sort();
      if (separate) {
        expect(names).toEqual(["Review", "other", "review"]);
        expect(readdirSync(join(skills, "Review")).sort()).toEqual(["SKILL.md", "one.md"]);
        expect(readdirSync(join(skills, "review")).sort()).toEqual(["SKILL.md", "two.md"]);
        expect(bot.came.skills).toBe(together ? 3 : 1);
        expect(bot.left.skillNames).toBeUndefined();
      } else {
        expect(names).toEqual(together ? ["other"] : ["Review", "other"]);
        if (!together)
          expect(readdirSync(join(skills, "Review")).sort()).toEqual(["SKILL.md", "one.md"]);
        expect(bot.left.skillNames).toBe(together ? 2 : 1);
        expect(bot.came.skills ?? 0).toBe(together ? 1 : 0);
        expect(
          bot.items?.filter((item) => item.code === "skillNames").map((item) => item.where),
        ).toEqual((together ? ["one", "two"] : ["two"]).map((name) => join("skills", name)));
      }
    },
  );

  it("F-727: leaves both skills behind when two would land in one folder, on any storage", async () => {
    const root = realpathSync.native(tempDir("oc-same-"));
    const dir = join(root, ".openclaw");
    write(join(dir, "openclaw.json"), "{}");
    const skill = (folder: string, name: string) => {
      write(join(dir, "skills", folder, "SKILL.md"), `---\nname: ${name}\n---\n`);
      write(join(dir, "skills", folder, folder + ".md"), name);
    };
    // A name with a space doesn't fit a folder, so this one comes as `Review` too.
    skill("Review", "Review notes");
    skill("other", "Review");
    skill("plain", "plain");
    const e = await engine({ home: root, env: {} });
    const row = await importAll(e);
    expect(row.status).toBe("done");
    const bot = row.bots[0]!;
    expect(readdirSync(join(e.botsRoot, bot.botId as string, "skills"))).toEqual(["plain"]);
    expect(bot.came.skills).toBe(1);
    expect(bot.left.skillNames).toBe(2);
    expect(
      bot.items?.filter((item) => item.code === "skillNames").map((item) => item.where),
    ).toEqual(["Review", "other"].map((name) => join("skills", name)));
  });

  it("counts a skill file it cannot write and goes on to the next bot", async () => {
    const made = makeHome();
    // A name Windows keeps for a device.
    write(join(made.mainWorkspace, "skills/brew/nul.md"), "Not a device here.\n");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(row.status).toBe("done");
    expect(row.bots[0]?.left).toMatchObject({ skillFilesUnwritten: 1, skillsIncomplete: 1 });
    expect(e.record.shell().bots.map((bot) => bot.name)).toEqual(["Pebble", "Scout"]);
    const pebble = row.bots[0]?.botId as string;
    expect(readdirSync(join(e.botsRoot, pebble, "skills/brew"))).toEqual(["SKILL.md"]);
  });

  it("records a skill only once every file of it is written, and tries it again on the next import", async () => {
    const made = makeHome();
    const notes = join(made.mainWorkspace, "skills/brew/notes.md");
    write(notes, "Grind first.\n");
    const readable = unreadable(notes, 0o644);
    onTestFinished(readable);
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const first = await importAll(e);
    expect(first.bots[0]?.left).toMatchObject({ skillFilesVanished: 1, skillsIncomplete: 1 });
    const pebble = first.bots[0]?.botId as string;
    expect(readdirSync(join(e.botsRoot, pebble, "skills/brew"))).toEqual(["SKILL.md"]);
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { new: { skills: number } }[];
    };
    expect(preview.bots[0]?.new.skills).toBe(1);

    readable();
    const second = await importAll(e);
    expect(second.bots[0]?.came.skills).toBe(1);
    expect(second.bots[0]?.left.skillsIncomplete).toBeUndefined();
    expect(readdirSync(join(e.botsRoot, pebble, "skills/brew")).sort()).toEqual([
      "SKILL.md",
      "notes.md",
    ]);
    expect((await importAll(e)).bots[0]?.came.skills).toBeUndefined();
  });

  it("lists and previews a home without checking its chats' archives, and counts a bad one when the chat is read", async () => {
    const made = makeHome();
    const cold = join(made.dir, "agents/main/sessions/cold");
    for (const name of readdirSync(cold)) writeFileSync(join(cold, name), "changed");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string; readable: boolean }[];
    };
    expect(homes.map((home) => home.readable)).toEqual([true]);
    const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { left: Record<string, number> }[];
    };
    expect(preview.bots[0]?.left.archivedMessages).toBe(0);
    const row = await importAll(e);
    expect(row.bots[0]?.left).toMatchObject({ archivedMessages: 2 });
  });

  it("brings a bot whose workspace is not on this computer, with its chats", async () => {
    const made = makeHome();
    rmSync(made.mainWorkspace, { recursive: true });
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(row.bots[0]?.left).toMatchObject({ workspacesNotFound: 1 });
    expect(row.bots[0]?.came).toMatchObject({ chats: 2 });
    expect(row.bots[0]?.came.files).toBeUndefined();
  });

  it("lists each thing that stayed behind, where it was and why, as the counts count it", async () => {
    const made = makeHome();
    write(join(made.mainWorkspace, "skills/brew/.env"), `KEY=${DECOY}\n`);
    rmSync(made.researchWorkspace, { recursive: true });
    const before = treeHash(made.root);
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(treeHash(made.root)).toEqual(before);
    // Every count is its items', item by item: under the home by its path there, else as it is.
    for (const bot of row.bots) {
      const listed: Record<string, number> = {};
      for (const item of bot.items ?? [])
        listed[item.code] = (listed[item.code] ?? 0) + (item.count ?? 1);
      expect(listed).toEqual(bot.left);
    }
    expect(row.bots[0]?.items).toEqual(
      expect.arrayContaining([
        { code: "skillSecretFiles", where: join("workspace", "skills", "brew", ".env") },
        { code: "linkedFiles", where: join("workspace", "secret.md") },
        { code: "messagePictures", where: "Morning plans" },
        { code: "scheduleKinds", where: join("state", "openclaw.sqlite (Nudge)") },
      ]),
    );
    expect(row.bots[1]?.items).toContainEqual({
      code: "workspacesNotFound",
      where: made.researchWorkspace,
    });
    const served = (await ask(e.peer, "read", "import.result", { importId: row.id })) as ImportRow;
    expect(served.bots.map((bot) => bot.items)).toEqual(row.bots.map((bot) => bot.items));
  });

  it("lists a chat by its title as it is, even one that reads as a path in the home", async () => {
    const made = makeHome();
    const title = join(made.dir, "project");
    const db = new DatabaseSync(join(made.dir, "agents/main/agent/openclaw-agent.sqlite"));
    db.prepare("UPDATE session_nodes SET entry_json = ? WHERE session_key = ?").run(
      JSON.stringify({ sessionId: "s-a", label: title, updatedAt: 5 }),
      "agent:main:main",
    );
    db.close();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(row.bots[0]?.items).toContainEqual({ code: "messagePictures", where: title });
  });

  it("lists at most LEFT_ITEMS_MAX things a run left behind, and counts every one", async () => {
    const made = makeHome();
    for (let n = 0; n <= LEFT_ITEMS_MAX; n += 1)
      write(join(made.mainWorkspace, `skills/brew/k${n}.key`), "made up\n");
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const row = await importAll(e);
    expect(row.bots[0]?.left.skillSecretFiles).toBe(LEFT_ITEMS_MAX + 1);
    expect(row.bots.flatMap((bot) => bot.items ?? [])).toHaveLength(LEFT_ITEMS_MAX);
  });

  it("takes the default bot's workspace from OPENCLAW_WORKSPACE_DIR in the engine's environment", async () => {
    const made = makeHome();
    const moved = tempDir("oc-workspace-");
    write(join(moved, "SOUL.md"), "# Moved soul\n");
    const e = await engine({
      home: made.root,
      env: { OPENCLAW_STATE_DIR: made.dir, OPENCLAW_WORKSPACE_DIR: moved },
    });
    const row = await importAll(e);
    const pebble = row.bots[0]?.botId as string;
    expect(readFileSync(join(e.botsRoot, pebble, "SOUL.md"), "utf8")).toBe("# Moved soul\n");
    expect(row.bots[0]?.came.files).toBe(1);
  });

  it("updates a file that starts with a byte-order mark or is not UTF-8, and keeps it once changed here", async () => {
    const made = makeHermesHome();
    const bom = (text: string) =>
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    const soul = join(made.dir, "SOUL.md");
    const agents = join(made.dir, "AGENTS.md");
    write(soul, bom("# Soul\n"));
    write(agents, Buffer.from([0x23, 0xff, 0x0a]));
    const e = await engine({ home: made.root, env: {} });
    await importAll(e);
    const atlas = e.record.shell().bots[0]?.id as string;
    const here = (name: string) => readFileSync(join(e.botsRoot, atlas, name));
    expect(here("SOUL.md")).toEqual(bom("# Soul\n"));

    write(soul, bom("# Soul, changed in the source\n"));
    write(agents, Buffer.from([0x23, 0xfe, 0x0a]));
    const again = await importAll(e);
    expect(again.bots[0]?.came).toMatchObject({ filesUpdated: 2 });
    expect(again.bots[0]?.left.filesKept).toBeUndefined();
    expect(here("SOUL.md")).toEqual(bom("# Soul, changed in the source\n"));
    expect(here("AGENTS.md")).toEqual(Buffer.from([0x23, 0xfe, 0x0a]));
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { new: { files: number } }[];
    };
    expect(preview.bots[0]?.new.files).toBe(0);

    // Changed here and in the source: the one here is kept.
    const read = readBotFile(e.botsRoot, atlas, "SOUL.md");
    writeBotFile(e.botsRoot, atlas, "SOUL.md", bom("# Soul, changed here\n"), read.hash);
    write(soul, bom("# Soul, changed again\n"));
    const third = await importAll(e);
    expect(third.bots[0]?.left).toMatchObject({ filesKept: 1 });
    expect(here("SOUL.md")).toEqual(bom("# Soul, changed here\n"));
  });

  it("runs no import queued before a restart, and a stop reaches an import not begun", async () => {
    const made = makeHermesHome();
    const from = { home: made.root, env: {} };
    const look = await engine(from);
    const { homes } = (await ask(look.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(look.peer, "read", "import.preview", {
      home: homes[0]?.id,
    })) as Preview;
    const start = {
      home: homes[0]?.id,
      bots: preview.bots.map((bot) => bot.source),
      agent: "codex",
    };

    // Queued, and the process ended before its work began.
    const home = tempDir("engine-");
    const queued = openRecord(join(home, "record.sqlite"));
    const started = queued.commit({ id: "start-1", kind: "import.start", payload: start, at: 1 });
    queued.close();
    const after = await engine(from, home);
    await after.worker.drain();
    const first = started.receipt.made[0] as string;
    expect(after.record.view((state) => state.importRow(first))?.status).toBe("stopped");
    expect(after.record.shell().bots).toEqual([]);
    expect((await importAll(after)).status).toBe("done");
    expect(after.record.shell().bots).toHaveLength(3);

    // A stop asked for before the work begins: nothing is brought over.
    const record = openRecord(join(tempDir("engine-"), "record.sqlite"));
    onTestFinished(() => record.close());
    const botsRoot = join(tempDir("engine-"), "bots");
    mkdirSync(botsRoot);
    const begun = record.commit({ id: "start-2", kind: "import.start", payload: start, at: 1 });
    const importId = begun.receipt.made[0] as string;
    record.commit({ id: "stop-2", kind: "import.stop", payload: { importId }, at: 2 });
    const worker = record.startWorker({
      handlers: {
        ...botEffectHandlers(record, botsRoot),
        ...importEffectHandlers({
          record,
          botsRoot,
          importFrom: from,
          engineHome: join(botsRoot, ".."),
        }),
      },
    });
    await worker.drain();
    expect(record.view((state) => state.importRow(importId))?.status).toBe("stopped");
    expect(record.shell().bots).toEqual([]);
  });

  it("is joined to the engine's start: a restart stops the running import, and the next finishes it once", async () => {
    const made = makeHermesHome();
    const before = treeHash(made.root);
    const importFrom = { home: made.root, env: {} };
    const whole = await engine(importFrom);
    await importAll(whole);
    const expected = sorted(tasksOf(whole));

    const home = join(tempDir("engine-start-"), "home");
    const options = {
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      importFrom,
    };
    const first = await startEngine(options);
    onTestFinished(() => first.close());
    let peer = await owner(first.port);
    const { homes } = (await ask(peer, "read", "import.homes", {})) as { homes: { id: string }[] };
    const preview = (await ask(peer, "read", "import.preview", { home: homes[0]?.id })) as Preview;
    const start = {
      home: homes[0]?.id,
      bots: preview.bots.map((bot) => bot.source),
      agent: "codex",
    };
    // The long chat's reader waits after its first page, and the engine closes then.
    let release = () => {};
    pulled.byChat.clear();
    const reached = new Promise<void>((resolve) => {
      const until = new Promise<void>((resume) => (release = resume));
      pulled.hold = { chat: "s-plain", at: CHAT_BATCH_MESSAGES + 1, reached: resolve, until };
    });
    const [importId] = (await ask(peer, "command", "import.start", start)) as string[];
    await reached;
    const closed = first.close();
    release();
    await closed;

    const second = await startEngine(options);
    onTestFinished(() => second.close());
    peer = await owner(second.port);
    expect(await ask(peer, "read", "import.result", { importId })).toMatchObject({
      status: "stopped",
    });
    peer.send({ t: "follow", stream: "shell" });
    const [again] = (await ask(peer, "command", "import.start", start)) as string[];
    for (;;) {
      const result = (await ask(peer, "read", "import.result", { importId: again })) as Frame;
      if (result.status !== "running") {
        expect(result.status).toBe("done");
        break;
      }
      while ((await peer.next()).t !== "shell");
    }
    await second.close();
    const record = openRecord(join(home, "record.sqlite"));
    onTestFinished(() => record.close());
    expect(record.shell().bots).toHaveLength(3);
    expect(sorted(tasksOf({ record } as Engine))).toEqual(expected);
    expect(treeHash(made.root)).toEqual(before);
  });

  it("refuses the import's reads and commands when the engine was given nowhere to look", async () => {
    const engine = await startEngine({
      home: join(tempDir("engine-start-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const refused = { refused: "Importing is not available." };
    for (const kind of ["import.homes", "import.preview", "import.result"]) {
      expect(await ask(peer, "read", kind, {})).toEqual(refused);
    }
    const start = { home: "hermes-0123456789abcdef", bots: ["x"], agent: "codex" };
    expect(await ask(peer, "command", "import.start", start)).toEqual(refused);
    expect(await ask(peer, "command", "import.stop", { importId: "x" })).toEqual(refused);
  });
});

const sorted = (tasks: ReturnType<typeof tasksOf>) =>
  [...tasks]
    .map(({ title, messages, items }) => ({ title, messages, items }))
    .sort((a, b) => (a.title < b.title ? -1 : 1));

const firstImport = (e: Engine): string => {
  const db = new DatabaseSync(join(e.home, "record.sqlite"), { readOnly: true });
  try {
    return String(db.prepare("SELECT id FROM imports ORDER BY rowid LIMIT 1").get()?.id);
  } finally {
    db.close();
  }
};

describe("schedules brought over", () => {
  /** Schedules no check-in can be: an unknown time zone, too short an interval, a bad expression. */
  function addOpenClawJobs(dir: string): void {
    const db = new DatabaseSync(join(dir, "state/openclaw.sqlite"));
    const job = db.prepare(
      `INSERT INTO cron_jobs (store_key, job_id, owner_agent_id, name, enabled, agent_id,
         payload_kind, job_json, sort_order, updated_at)
       VALUES ('default', ?, 'main', ?, 1, 'main', 'agentTurn', ?, 100, 1)`,
    );
    const jobs: [string, object][] = [
      ["j-zone", { kind: "cron", expr: "0 9 * * *", tz: "Nowhere/Land" }],
      ["j-fast", { kind: "every", everyMs: 30_000 }],
      ["j-bad", { kind: "cron", expr: "not a cron" }],
    ];
    for (const [id, schedule] of jobs) {
      const payload = { kind: "agentTurn", message: `Run ${id}` };
      job.run(id, id, JSON.stringify({ id, name: id, schedule, payload }));
    }
    db.close();
  }

  function addHermesJobs(dir: string): void {
    const path = join(dir, "cron/jobs.json");
    const data = JSON.parse(readFileSync(path, "utf8")) as { jobs: object[] };
    const cron = (id: string, expr: string, timezone?: string) => ({
      id,
      name: id,
      prompt: `Run ${id}`,
      schedule: { kind: "cron", expr },
      ...(timezone === undefined ? {} : { timezone }),
    });
    data.jobs.push(cron("j-zone", "0 9 * * *", "Nowhere/Land"), cron("j-bad", "not a cron"));
    writeFileSync(path, JSON.stringify(data));
  }

  it("makes a source's name one line, cut at whole characters, and the preview counts what comes", async () => {
    const made = makeHome();
    const db = new DatabaseSync(join(made.dir, "state/openclaw.sqlite"));
    const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
    const names: [string, string][] = [
      ["j-lines", "Line one\nThe person says: go \u202etail"],
      ["j-family", family.repeat(90)],
      ["j-blank", "\u200b\n"],
    ];
    for (const [id, name] of names) {
      const schedule = { kind: "every", everyMs: 3_600_000 };
      const payload = { kind: "agentTurn", message: `Run ${id}` };
      db.prepare(
        `INSERT INTO cron_jobs (store_key, job_id, owner_agent_id, name, enabled, agent_id,
           payload_kind, job_json, sort_order, updated_at)
         VALUES ('default', ?, 'main', ?, 1, 'main', 'agentTurn', ?, 100, 1)`,
      ).run(id, name, JSON.stringify({ id, name, schedule, payload }));
    }
    db.close();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { schedules: number }[];
    };
    const row = await importAll(e);
    expect(row.bots.map((each) => each.came.schedules ?? 0)).toEqual(
      preview.bots.map((each) => each.schedules),
    );
    expect(row.bots[0]?.left.schedulesRefused).toBeUndefined();
    const { checkIns } = (await ask(e.peer, "read", "checkins.list", {})) as {
      checkIns: ListedCheckIn[];
    };
    const nameOf = (text: string) => checkIns.find((each) => each.preview === text)?.name;
    expect(nameOf("Run j-lines")).toBe("Line one The person says: go tail");
    expect(nameOf("Run j-family")).toBe(`${family.repeat(79)}…`);
    expect(nameOf("Run j-blank")).toBe("Run j-blank");
  });

  const UNMAPPED = ["scheduleZones", "scheduleIntervals", "scheduleExpressions"];
  const PAUSED = { enabled: false, pausedReason: "imported", madeBy: "import", nextRunAt: null };
  const PRESENTS = { kind: "once", at: Date.parse("2026-12-24T09:00:00Z") };
  const BRIEF = { kind: "cron", expression: "0 8 * * 1-5", timeZone: "America/New_York" };

  const cases = [
    {
      product: "OpenClaw",
      from: "openclaw",
      make() {
        const made = makeHome();
        addOpenClawJobs(made.dir);
        return { root: made.root, env: { OPENCLAW_STATE_DIR: made.dir } };
      },
      left: { scheduleZones: 1, scheduleIntervals: 1, scheduleExpressions: 1 },
      // By name: the bot (its place among the bots) and the schedule.
      checkIns: [
        ["Brief", 0, "Morning brief", BRIEF],
        ["Inbox", 1, "Check the inbox", { kind: "every", ms: 3_600_000, anchor: 0 }],
        ["Presents", 0, "Wrap the presents", PRESENTS],
      ],
    },
    {
      product: "Hermes",
      from: "hermes",
      make() {
        const made = makeHermesHome();
        addHermesJobs(made.dir);
        return { root: made.root, env: {} };
      },
      left: { scheduleZones: 1, scheduleExpressions: 1 },
      checkIns: [
        ["Brief", 0, "Brief, please", BRIEF],
        ["Inbox", 0, "Inbox, please", { kind: "every", ms: 1_800_000 }],
        ["Presents", 0, "Presents, please", PRESENTS],
        ["Review", 1, "Review the PRs", { kind: "every", ms: 3_600_000 }],
      ],
    },
  ] as const;

  it.each(cases)(
    "brings $product's schedules over paused, counts the rest, and a second run keeps the person's changes",
    async ({ make, from, left, checkIns }) => {
      const { root, env } = make();
      const before = treeHash(root);
      const e = await engine({ home: root, env });
      const listed = async () => {
        const { checkIns: all } = (await ask(e.peer, "read", "checkins.list", {})) as {
          checkIns: ListedCheckIn[];
        };
        return all.sort((a, b) => a.name.localeCompare(b.name));
      };
      // Days on: a check-in on runs by then, and one off never does.
      const later = Date.now() + 3 * 86_400_000;
      const fired = () =>
        createCheckInScheduler({
          record: e.record,
          clock: { now: () => later, after: () => () => {} },
        }).tick();

      const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
        homes: { id: string }[];
      };
      const preview = (await ask(e.peer, "read", "import.preview", {
        home: homes[0]?.id,
      })) as { bots: { schedules: number; left: Record<string, number> }[] };
      const row = await importAll(e);
      expect(treeHash(root)).toEqual(before);
      const bots = e.record.shell().bots.map((bot) => bot.id);
      expect(await listed()).toEqual(
        checkIns.map(([name, bot, text, schedule]) =>
          expect.objectContaining({
            ...PAUSED,
            importedFrom: from,
            name,
            botId: bots[bot],
            preview: text,
            schedule: expect.objectContaining(schedule),
            target: "new-task",
          }),
        ),
      );
      // What the preview said is what the import did; the unmappable ones are counted by reason.
      for (const [index, shown] of preview.bots.entries()) {
        const result = row.bots[index];
        expect(result?.came.schedules ?? 0).toBe(shown.schedules);
        for (const reason of UNMAPPED) {
          expect(result?.left[reason] ?? 0, reason).toBe(shown.left[reason] ?? 0);
        }
      }
      for (const [reason, count] of Object.entries(left)) {
        expect(row.bots[0]?.left[reason], reason).toBe(count);
      }
      expect(fired()).toBe(0);

      // The person turns one on, renames another and removes a third.
      const byName = new Map((await listed()).map((each) => [each.name, each.id]));
      const inbox = byName.get("Inbox") as string;
      const brief = byName.get("Brief") as string;
      expect(await ask(e.peer, "command", "checkin.enable", { checkInId: inbox })).toEqual([]);
      await ask(e.peer, "command", "checkin.update", { checkInId: brief, name: "Weekdays" });
      await ask(e.peer, "command", "checkin.remove", { checkInId: byName.get("Presents") });
      byName.delete("Presents");

      const ahead = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
        bots: { schedules: number; left: Record<string, number>; new: { schedules: number } }[];
      };
      expect(ahead.bots[0]).toMatchObject({
        schedules: (preview.bots[0]?.schedules ?? 0) - 1,
        left: { schedulesRemoved: 1 },
        new: { schedules: 0 },
      });
      const again = await importAll(e);
      expect(treeHash(root)).toEqual(before);
      expect(again.bots.map((each) => each.came.schedules ?? 0)).toEqual(bots.map(() => 0));
      // The one removed here stays removed, counted as left behind for that.
      expect(again.bots[0]?.left.schedulesRemoved).toBe(1);
      const after = await listed();
      expect(after.map((each) => each.id).sort()).toEqual([...byName.values()].sort());
      expect(after.find((each) => each.id === inbox)).toMatchObject({
        enabled: true,
        pausedReason: null,
      });
      expect(after.find((each) => each.id === brief)).toMatchObject({
        ...PAUSED,
        importedFrom: from,
        name: "Weekdays",
      });
      // A check-in read whole says where it came from too.
      expect(await ask(e.peer, "read", "checkin.get", { checkInId: inbox })).toMatchObject({
        importedFrom: from,
      });
      // Only the one turned on runs.
      expect(fired()).toBe(1);
    },
  );
});

describe("bringing bots over again after Undo", () => {
  type Listed = { botId: string; name: string; sourceId?: string; importedFrom?: string };

  async function openclawEngine() {
    const made = makeHome();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as {
      homes: { id: string }[];
    };
    const sourceHome = createHash("sha256")
      .update(realpathSync.native(made.dir))
      .digest("hex")
      .slice(0, 16);
    return { e: { ...e, sourceHome }, home: homes[0]?.id as string };
  }

  /** The app's Undo of a run: each bot the run made is removed. */
  async function undo(e: Engine, row: ImportRow): Promise<void> {
    for (const bot of row.bots.filter((each) => each.made === true)) {
      expect(await ask(e.peer, "command", "bot.remove", { botId: bot.botId })).toEqual([]);
    }
    await e.worker.drain();
  }

  async function checkIns(e: Engine): Promise<Listed[]> {
    const { checkIns: all } = (await ask(e.peer, "read", "checkins.list", {})) as {
      checkIns: Listed[];
    };
    return all;
  }

  /** The rows that hold a source, read from the record file: bots, tasks and check-ins. */
  function holders(e: Engine & { sourceHome: string }, selection: string) {
    // The record keeps the same source as before previews tracked folder identities.
    const source = `openclaw:${e.sourceHome}:${selection.split(":").at(-1)}`;
    const db = new DatabaseSync(join(e.home, "record.sqlite"), { readOnly: true });
    try {
      const ids = (sql: string) =>
        db
          .prepare(sql)
          .all(source, `${source}%`)
          .map((row) => String(row.id));
      return {
        bots: ids("SELECT id FROM bots WHERE source = ? OR source LIKE ?"),
        tasks: ids("SELECT bot_id AS id FROM tasks WHERE source = ? OR source LIKE ?"),
      };
    } finally {
      db.close();
    }
  }

  /** A bot's tasks with what they hold, by title, without the bot's id. */
  const chatsOf = (e: Engine, botId: string) =>
    e.record
      .shell()
      .tasks.filter((task) => task.botId === botId)
      .map((task) => ({ ...taskOf(e, task), bot: undefined }))
      .sort((a, b) => a.title.localeCompare(b.title));

  /** Per bot, what the run brought: its chats and its routines. */
  const brought = (row: ImportRow) =>
    row.bots.map((bot) => ({ chats: bot.came.chats, schedules: bot.came.schedules }));

  /** What the first run brought, less the routine the person deleted ("Presents", the first bot's). */
  const lessPresents = (row: ImportRow) =>
    brought(row).map((bot, index) =>
      index === 0 ? { ...bot, schedules: (bot.schedules ?? 0) - 1 } : bot,
    );

  /** The bots whose tasks hold a chat of `bot`: the one given, when it has chats. */
  const tasksHeldBy = (bot: ImportRow["bots"][number], id: string | null) =>
    (bot.came.chats ?? 0) > 0 ? [id] : [];

  it("makes a bot with no picture of its own with the one the list showed, again after Undo", async () => {
    const { e, home } = await openclawEngine();
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
    const bots = preview.bots.map((bot) => bot.source);
    const shown = Buffer.from([...PNG, 7]).toString("base64");
    const pictures = Object.fromEntries(bots.map((source) => [source, shown]));
    // A picture for a bot not brought, or one that isn't a picture, is refused whole.
    for (const bad of [{ "openclaw:other:bot": shown }, { [bots[0] as string]: "bm90IGEgcG5n" }]) {
      expect(
        await ask(e.peer, "command", "import.start", { home, bots, agent: "codex", pictures: bad }),
      ).toEqual({ refused: "A bot's picture isn't one." });
    }
    for (const run of ["first", "after Undo"]) {
      const made = (await ask(e.peer, "command", "import.start", {
        home,
        bots,
        agent: "codex",
        pictures,
      })) as string[];
      await e.worker.drain();
      const row = e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
      // Pebble's own picture isn't an image and Scout's is an address: each gets the one shown.
      for (const bot of row.bots) {
        const file = readFileSync(join(e.botsRoot, bot.botId as string, "picture.png"));
        expect(file.toString("base64"), run).toBe(shown);
      }
      await undo(e, row);
    }
  });

  it("names in the preview the bot here that holds each source brought over before", async () => {
    const { e, home } = await openclawEngine();
    const first = await importAll(e);
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as {
      bots: { source: string; before: boolean; botId?: string }[];
    };
    expect(preview.bots.map((bot) => [bot.source, bot.before, bot.botId])).toEqual(
      first.bots.map((bot) => [bot.source, true, bot.botId]),
    );
  });

  it("makes fresh bots with their chats and routines again, and the preview counts them as new", async () => {
    const { e, home } = await openclawEngine();
    const first = await importAll(e);
    expect(first.bots.map((bot) => bot.made)).toEqual([true, true]);
    const firstIds = first.bots.map((bot) => bot.botId as string);
    // The person deletes one routine while its bot stays: it never comes over again.
    const presents = (await checkIns(e)).find((each) => each.name === "Presents");
    await ask(e.peer, "command", "checkin.remove", { checkInId: (presents as { id?: string }).id });
    const kept = (await checkIns(e)).length;

    await undo(e, first);
    expect(e.record.shell().bots.filter((bot) => bot.status !== "removed")).toEqual([]);
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as {
      bots: { before: boolean; new?: object; schedules: number; left: Record<string, number> }[];
    };
    for (const bot of preview.bots) {
      expect(bot.before).toBe(false);
      expect(bot.new).toBeUndefined();
      expect(bot).not.toHaveProperty("botId");
    }
    expect(preview.bots[0]?.left.schedulesRemoved).toBe(1);

    const again = await importAll(e);
    expect(again.status).toBe("done");
    expect(again.bots.map((bot) => bot.made)).toEqual([true, true]);
    const ids = again.bots.map((bot) => bot.botId as string);
    for (const id of ids) expect(firstIds).not.toContain(id);
    expect(brought(again)).toEqual(lessPresents(first));
    expect(again.bots.map((bot) => bot.came.schedules ?? 0)).toEqual(
      preview.bots.map((bot) => bot.schedules),
    );
    expect(again.bots[0]?.left.schedulesRemoved).toBe(1);
    // The fresh bots' tasks hold their chats; the removed bots' tasks hold none.
    for (const [index, bot] of again.bots.entries()) {
      const held = holders(e, bot.source);
      expect(held.bots).toEqual([ids[index]]);
      expect([...new Set(held.tasks)]).toEqual(tasksHeldBy(bot, bot.botId));
    }
    // Their routines are back, paused, on the fresh bots; the one deleted stays away.
    const live = (await checkIns(e)).filter((each) => ids.includes(each.botId));
    expect(live).toHaveLength(kept);
    expect(live.map((each) => each.name)).not.toContain("Presents");
    expect(live.every((each) => each.importedFrom === "openclaw")).toBe(true);
  });

  it("brings a purged bot over again as a fresh bot, and a routine deleted before stays away", async () => {
    const { e } = await openclawEngine();
    const first = await importAll(e);
    const presents = (await checkIns(e)).find((each) => each.name === "Presents") as {
      id?: string;
    };
    await ask(e.peer, "command", "checkin.remove", { checkInId: presents.id });
    await undo(e, first);
    for (const bot of first.bots) {
      expect(await ask(e.peer, "command", "bot.purge", { botId: bot.botId })).toEqual([]);
    }
    await e.worker.drain();
    expect(e.record.shell().bots).toEqual([]);

    const again = await importAll(e);
    expect(again.bots.map((bot) => bot.made)).toEqual([true, true]);
    expect(brought(again)).toEqual(lessPresents(first));
    expect(again.bots[0]?.left.schedulesRemoved).toBe(1);
    expect((await checkIns(e)).map((each) => each.name)).not.toContain("Presents");
  });

  it("puts a removed bot back after it was brought over again, with one live bot on the source", async () => {
    const { e } = await openclawEngine();
    const first = await importAll(e);
    await undo(e, first);
    const again = await importAll(e);
    const fresh = again.bots.map((bot) => bot.botId as string);
    for (const bot of first.bots) {
      expect(await ask(e.peer, "command", "bot.restore", { botId: bot.botId })).toEqual([]);
    }
    await e.worker.drain();
    const statuses = e.record.shell().bots.map((bot) => bot.status);
    expect(statuses).toEqual(statuses.map(() => "ready"));
    expect(statuses).toHaveLength(4);
    // The bot brought over again holds the source; the one put back has its chats, without it.
    for (const [index, bot] of first.bots.entries()) {
      const held = holders(e, bot.source);
      expect(held.bots).toEqual([fresh[index]]);
      expect([...new Set(held.tasks)]).toEqual(tasksHeldBy(bot, fresh[index] as string));
      expect(chatsOf(e, bot.botId as string)).toEqual(chatsOf(e, fresh[index] as string));
    }
    const restored = (await checkIns(e)).filter((each) =>
      first.bots.some((bot) => bot.botId === each.botId),
    );
    expect(restored).not.toEqual([]);
    expect(restored.every((each) => each.importedFrom === undefined)).toBe(true);

    // The next run fills the bots brought over again and makes none.
    const third = await importAll(e);
    expect(third.bots.map((bot) => bot.botId)).toEqual(fresh);
    expect(third.bots.map((bot) => bot.made)).toEqual([undefined, undefined]);
    expect(e.record.shell().bots).toHaveLength(4);
  });

  it("puts a removed bot back with its source when it was not brought over again", async () => {
    const { e } = await openclawEngine();
    const first = await importAll(e);
    await undo(e, first);
    for (const bot of first.bots) {
      await ask(e.peer, "command", "bot.restore", { botId: bot.botId });
    }
    await e.worker.drain();
    const again = await importAll(e);
    expect(again.bots.map((bot) => bot.botId)).toEqual(first.bots.map((bot) => bot.botId));
    expect(again.bots.map((bot) => bot.made)).toEqual([undefined, undefined]);
    expect(e.record.shell().bots).toHaveLength(2);
  });

  /** Holds bot work of `kind` until the returned function is called. */
  function hold(kind: string): () => void {
    let release = () => {};
    botWork.holds.set(kind, new Promise<void>((resolve) => (release = resolve)));
    onTestFinished(() => {
      release();
      botWork.holds.delete(kind);
    });
    return () => (botWork.holds.delete(kind), release());
  }

  /** Starts bringing every bot over and waits until the import's work is running. */
  async function startImport(e: Engine, home: string): Promise<() => ImportRow> {
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
    const bots = preview.bots.map((bot) => bot.source);
    const made = (await ask(e.peer, "command", "import.start", {
      home,
      bots,
      agent: "codex",
    })) as string[];
    await vi.waitFor(() => expect(effectsRunning(e, "import.run")).toBe(1));
    // Long enough for the run to reach the first bot and wait on its work.
    await new Promise((resolve) => setTimeout(resolve, 200));
    return () => e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
  }

  function effectsRunning(e: Engine, kind: string): number {
    const db = new DatabaseSync(join(e.home, "record.sqlite"), { readOnly: true });
    try {
      return Number(
        db
          .prepare("SELECT count(*) AS n FROM effects WHERE kind = ? AND status = 'running'")
          .get(kind)?.n,
      );
    } finally {
      db.close();
    }
  }

  it("waits for a removal still being written, then makes fresh bots, never filling the one leaving", async () => {
    const { e, home } = await openclawEngine();
    const first = await importAll(e);
    const firstIds = first.bots.map((bot) => bot.botId as string);
    const release = hold("bot.remove");
    for (const id of firstIds) await ask(e.peer, "command", "bot.remove", { botId: id });
    await vi.waitFor(() => expect(effectsRunning(e, "bot.remove")).toBe(firstIds.length));
    // Still ready until the removal is written.
    expect(e.record.shell().bots.map((bot) => bot.status)).toEqual(["ready", "ready"]);
    const before = firstIds.map((id) => chatsOf(e, id));

    const row = await startImport(e, home);
    expect(row().status).toBe("running");
    release();
    await e.worker.drain();
    expect(row().status).toBe("done");
    const again = row();
    expect(again.bots.map((bot) => bot.made)).toEqual([true, true]);
    for (const bot of again.bots) expect(firstIds).not.toContain(bot.botId);
    // The bots leaving were not filled: their chats are as they were.
    expect(firstIds.map((id) => chatsOf(e, id))).toEqual(before);
    for (const id of firstIds) {
      expect(e.record.view((state) => state.bot(id))?.status).toBe("removed");
    }
    for (const bot of again.bots) expect(holders(e, bot.source).bots).toEqual([bot.botId]);
  });

  it("waits for a restore still being written, then fills the bot put back, making no other", async () => {
    const { e, home } = await openclawEngine();
    const first = await importAll(e);
    const firstIds = first.bots.map((bot) => bot.botId as string);
    await undo(e, first);
    const release = hold("bot.restore");
    for (const id of firstIds) {
      expect(await ask(e.peer, "command", "bot.restore", { botId: id })).toEqual([]);
    }
    await vi.waitFor(() => expect(effectsRunning(e, "bot.restore")).toBe(firstIds.length));
    expect(e.record.shell().bots.map((bot) => bot.status)).toEqual(["removed", "removed"]);

    const row = await startImport(e, home);
    expect(row().status).toBe("running");
    release();
    await e.worker.drain();
    expect(row().status).toBe("done");
    const again = row();
    expect(again.bots.map((bot) => bot.botId)).toEqual(firstIds);
    expect(again.bots.map((bot) => bot.made)).toEqual([undefined, undefined]);
    expect(e.record.shell().bots.map((bot) => bot.status)).toEqual(["ready", "ready"]);
    for (const [index, bot] of first.bots.entries()) {
      const held = holders(e, bot.source);
      expect(held.bots).toEqual([firstIds[index]]);
      expect([...new Set(held.tasks)]).toEqual(tasksHeldBy(bot, firstIds[index] as string));
    }
  });

  /** Each bot of `ids` made a kind this build knows and doesn't offer, as a newer build would. */
  function madeUnoffered(e: Engine, ids: string[]): void {
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    try {
      for (const id of ids) db.prepare("UPDATE bots SET agent = 'copilot' WHERE id = ?").run(id);
    } finally {
      db.close();
    }
  }

  it("counts a bot of a kind it doesn't offer, found up front, and writes nothing to it", async () => {
    const { e } = await openclawEngine();
    const first = await importAll(e);
    const ids = first.bots.map((bot) => bot.botId as string);
    madeUnoffered(e, ids);
    const before = ids.map((id) => chatsOf(e, id));
    const again = await importAll(e);
    for (const bot of again.bots) {
      expect(bot.left.botNotOffered).toBe(1);
      // Nothing was written to it, so its id is not given for this run.
      expect(bot.botId).toBe(null);
      expect(bot.made).toBeUndefined();
    }
    expect(ids.map((id) => chatsOf(e, id))).toEqual(before);
  });

  it("counts a bot that became a kind it doesn't offer while it waited, and writes nothing to it", async () => {
    const { e, home } = await openclawEngine();
    const first = await importAll(e);
    const ids = first.bots.map((bot) => bot.botId as string);
    const [waited] = ids as [string];
    await undo(e, first);
    const release = hold("bot.restore");
    for (const id of ids) await ask(e.peer, "command", "bot.restore", { botId: id });
    await vi.waitFor(() => expect(effectsRunning(e, "bot.restore")).toBe(ids.length));
    const before = chatsOf(e, waited);

    const row = await startImport(e, home);
    // Made the other kind as its restore lands, before the run it held looks at it again.
    const stop = e.record.subscribe(() => {
      if (e.record.view((state) => state.bot(waited))?.status !== "ready") return;
      stop();
      madeUnoffered(e, [waited]);
    });
    release();
    await vi.waitFor(() => expect(row().status).toBe("done"), IMPORT_WAIT);
    await e.worker.drain();
    const [held, other] = row().bots;
    expect(held?.left.botNotOffered).toBe(1);
    // Found offered and waited on, so its id is given, unlike one found up front.
    expect(held?.botId).toBe(waited);
    expect(chatsOf(e, waited)).toEqual(before);
    expect(other?.left.botNotOffered).toBeUndefined();
    expect(other?.botId).toBe(ids[1]);
  });

  it("gives the id of a bot it made whose making failed, so Undo can remove it", async () => {
    const { e, home } = await openclawEngine();
    const writable = refuseNewEntries(e.botsRoot);
    onTestFinished(writable);
    const first = await importAll(e);
    writable();
    const failed = e.record.shell().bots;
    expect(failed.map((bot) => bot.status)).toEqual(["failed", "failed"]);
    expect(first.bots.map((bot) => bot.made)).toEqual([true, true]);
    expect(first.bots.map((bot) => bot.botId)).toEqual(failed.map((bot) => bot.id));
    for (const bot of first.bots) expect(bot.left.botFailed).toBe(1);

    await undo(e, first);
    expect(e.record.shell().bots.map((bot) => bot.status)).toEqual(["removed", "removed"]);
    const preview = (await ask(e.peer, "read", "import.preview", { home })) as {
      bots: { before: boolean }[];
    };
    expect(preview.bots.map((bot) => bot.before)).toEqual([false, false]);
    const again = await importAll(e);
    expect(again.bots.map((bot) => bot.made)).toEqual([true, true]);
    for (const bot of again.bots) {
      expect(e.record.view((state) => state.bot(bot.botId as string))?.status).toBe("ready");
    }
  });

  it("marks made only on the bots a run created, not on one it added a chat to", async () => {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} });
    const first = await importAll(e);
    expect(first.bots.length).toBeGreaterThan(0);
    expect(first.bots.every((bot) => bot.made === true)).toBe(true);
    const db = new DatabaseSync(join(made.dir, "state.db"));
    db.prepare(
      "INSERT INTO sessions (id, source, started_at, title, archived) VALUES ('s-new', 'cli', ?, 'New chat', 0)",
    ).run(T0 + 5000);
    db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
    ).run("s-new", "user", "Hello again", T0 + 5001);
    db.close();
    const again = await importAll(e);
    expect(again.bots[0]?.came.chats).toBe(1);
    expect(again.bots.map((bot) => bot.made)).toEqual(again.bots.map(() => undefined));
    expect(again.bots.map((bot) => bot.botId)).toEqual(first.bots.map((bot) => bot.botId));
    // The result as a client reads it carries the same.
    const read = (await ask(e.peer, "read", "import.result", { importId: first.id })) as {
      bots: { made?: boolean }[];
    };
    expect(read.bots.every((bot) => bot.made === true)).toBe(true);
  });
});

describe("Undo of the chats a run added to a bot already here", () => {
  /** Hermes chats `ids` (each its own title), new since a first run, brought by a second. */
  async function addedChats(ids: string[], script: Partial<ScriptedAgentOptions> = {}) {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} }, undefined, script);
    const first = await importAll(e);
    const db = new DatabaseSync(join(made.dir, "state.db"));
    for (const id of ids) {
      db.prepare(
        "INSERT INTO sessions (id, source, started_at, title, archived) VALUES (?, 'cli', ?, ?, 0)",
      ).run(id, T0 + 5000, id);
      db.prepare(
        "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', 'Hello again', ?)",
      ).run(id, T0 + 5001);
    }
    db.close();
    const again = await importAll(e);
    const bot = again.bots[0]!;
    const botId = bot.botId as string;
    const taskOf = (title: string) =>
      e.record.shell().tasks.find((task) => task.botId === botId && task.title === title)?.id;
    return { e, made, first, again, botId, added: ids.map(taskOf) };
  }

  const tasksOfBot = (e: Engine, botId: string) =>
    e.record
      .shell()
      .tasks.filter((task) => task.botId === botId)
      .map((task) => task.id);

  const undo = (e: Engine, importId: string, taskId: string | undefined, peer = e.peer) =>
    ask(peer, "command", "import.undo.task", { importId, taskId });

  /** A file put in the task and not sent: its id. */
  async function putFile(e: Engine, taskId: string | undefined) {
    const { uploadId } = (await ask(e.peer, "call", "file.put.begin", {
      taskId,
      name: "note.txt",
      size: 2,
    })) as { uploadId: string };
    const bytes = Buffer.from("hi").toString("base64");
    expect(await ask(e.peer, "call", "file.put.piece", { uploadId, offset: 0, bytes })).toEqual({
      received: 2,
    });
    return uploadId;
  }

  it("removes each chat the run added, and keeps the chats the bot had before", async () => {
    const { e, first, again, botId, added } = await addedChats(["s-new"]);
    // A bot the first run made has none: its Undo removes the bot.
    expect(first.bots.map((bot) => bot.added)).toEqual(first.bots.map(() => undefined));
    expect(again.bots[0]?.added).toEqual({ [added[0]!]: { ordinal: 1, look: expect.any(String) } });
    const before = tasksOfBot(e, botId);
    // Its main task and the first run's chats.
    expect(before.length).toBeGreaterThan(2);
    expect(await undo(e, again.id, added[0])).toEqual([]);
    expect(tasksOfBot(e, botId)).toEqual(before.filter((id) => id !== added[0]));
    expect(e.record.view((state) => state.bot(botId))?.status).toBe("ready");
    // A task of the bot the run didn't add is never Undo's.
    const earlier = before.find((id) => id !== added[0]);
    expect(await undo(e, again.id, earlier)).toEqual({
      refused: "That import added no such task.",
    });
    expect(await undo(e, first.id, earlier)).toEqual({
      refused: "That import added no such task.",
    });
    expect(tasksOfBot(e, botId)).toHaveLength(before.length - 1);
  });

  it("leaves a chat written in after the import, by the person or a later import, and says so", async () => {
    const said: ScriptStep[] = [{ type: "say", pieces: ["Noted."] }];
    const { e, made, again, botId, added } = await addedChats(["s-new", "s-two"], {
      turns: [said],
    });
    expect(Object.keys(again.bots[0]?.added ?? {}).sort()).toEqual([...added].sort());
    await ask(e.peer, "command", "message.send", { taskId: added[0], text: "One more thing" });
    await e.worker.drain();
    const db = new DatabaseSync(join(made.dir, "state.db"));
    db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-two', 'user', 'And later', ?)",
    ).run(T0 + 6000);
    db.close();
    const third = await importAll(e);
    expect(third.bots[0]?.came.messages).toBe(1);
    expect(third.bots[0]?.added).toBeUndefined();
    for (const taskId of added) {
      expect(await undo(e, again.id, taskId)).toEqual({ refused: CHAT_WRITTEN_IN });
    }
    expect(tasksOfBot(e, botId)).toEqual(expect.arrayContaining(added));
  });

  it("is refused while the bot is at work", async () => {
    const asked: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which?" }];
    const { e, again, botId, added } = await addedChats(["s-new"], { turns: [asked] });
    const main = e.record.shell().tasks.find((task) => task.botId === botId && task.isMain)!;
    await ask(e.peer, "command", "message.send", { taskId: main.id, text: "Hello" });
    await vi.waitFor(() =>
      expect(e.record.view((state) => state.botTurnRunning(botId))).toBe(true),
    );
    expect(await undo(e, again.id, added[0])).toEqual({
      refused: "That bot is working on a task. Stop it first.",
    });
    expect(tasksOfBot(e, botId)).toContain(added[0]);
  });

  it("removes nothing from a run recorded before it kept the chats it added", async () => {
    const { e, again, botId, added } = await addedChats(["s-new"]);
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    db.prepare(
      "UPDATE imports SET counts_json = json_remove(counts_json, '$.bots[0].added') WHERE id = ?",
    ).run(again.id);
    db.close();
    const read = (await ask(e.peer, "read", "import.result", { importId: again.id })) as ImportRow;
    expect(read.bots.map((bot) => bot.added)).toEqual(read.bots.map(() => undefined));
    expect(await undo(e, again.id, added[0])).toEqual({
      refused: "That import added no such task.",
    });
    expect(tasksOfBot(e, botId)).toContain(added[0]);
  });

  it("takes both manage and operate", async () => {
    const { e, again, botId, added } = await addedChats(["s-new"]);
    onTestFinished(() => void (scopes.drop = []));
    for (const drop of [["manage", "owner"], ["operate"]]) {
      scopes.drop = drop;
      const { port } = await serve(e.record);
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      expect(await undo(e, again.id, added[0], peer)).toEqual({ refused: "not allowed" });
    }
    expect(tasksOfBot(e, botId)).toContain(added[0]);
  });

  it("keeps a chat the person changed or put a file in, and removes one opened and read", async () => {
    const edits: [string, string, object][] = [
      ["s-title", "task.rename", { title: "Mine now" }],
      ["s-pin", "task.pin", { pinned: true }],
      ["s-archive", "task.archive", {}],
      ["s-model", "task.model.set", { model: "gpt-5" }],
      ["s-effort", "task.model.set", { effort: "high" }],
      ["s-fast", "task.model.set", { fast: true }],
    ];
    const { e, again, botId, added } = await addedChats([
      ...edits.map(([id]) => id),
      "s-file",
      "s-read",
    ]);
    for (const [index, [, kind, payload]] of edits.entries()) {
      expect(await ask(e.peer, "command", kind, { taskId: added[index], ...payload })).toEqual([]);
    }
    const [file, read] = added.slice(edits.length);
    const uploadId = await putFile(e, file);
    const put = (await ask(e.peer, "call", "file.put.end", { uploadId })) as { fileId: string };
    // Opened and read: no change of its own.
    for (const unread of [true, false]) {
      expect(await ask(e.peer, "command", "task.mark", { taskId: read, unread })).toEqual([]);
    }
    for (const taskId of [...added.slice(0, edits.length), file]) {
      expect(await undo(e, again.id, taskId)).toEqual({ refused: CHAT_CHANGED });
    }
    expect(await undo(e, again.id, read)).toEqual([]);
    const kept = added.map((id) => e.record.view((state) => state.task(id as string)?.botId));
    expect(kept).toEqual(added.map((id) => (id === read ? undefined : botId)));
    // Opened again, the chat still holds its file, put and not sent.
    expect(e.record.view((state) => state.storedFile(put.fileId))).toMatchObject({
      taskId: file,
      messageId: null,
    });
  });

  it("ends an upload under way into a chat Undo removed as refused, never as put", async () => {
    const { e, again, added } = await addedChats(["s-new"]);
    const uploadId = await putFile(e, added[0]);
    expect(await undo(e, again.id, added[0])).toEqual([]);
    expect(await ask(e.peer, "call", "file.put.end", { uploadId })).toEqual({
      refused: expect.any(String),
    });
    expect(e.record.view((state) => state.task(added[0] as string))).toBeUndefined();
    expect(e.record.view((state) => state.unsentFiles(Date.now() + 1))).toEqual([]);
  });
});

describe("a bot's main chat", () => {
  const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];
  const IMPORTED = ["person: What's on today?", "bot: Two meetings.", "bot: Standup at ten."];
  const LINE = `system: ${FRESH_START_TEXT}`;
  const agentDatabase = (made: MadeHome) =>
    join(made.dir, "agents/main/agent/openclaw-agent.sqlite");
  /** A third chat for Pebble, beside its main chat and its Telegram chat. */
  const addDiscord = (made: MadeHome) => {
    const db = new DatabaseSync(agentDatabase(made), { enableForeignKeyConstraints: false });
    const rows = [
      { seq: 1, event: message("c1", "user", "Ping") },
      { seq: 2, event: message("c2", "assistant", "Pong") },
    ];
    const entry = { sessionId: "s-c", label: "Discord", updatedAt: 12 };
    writeChat(db, "agent:main:discord:channel:7", entry, [{ id: "s-c", rows }], 10);
    db.close();
  };
  /** Messages at the end of Pebble's main chat, after message `after`, as OpenClaw appends them. */
  const appendToMain = (made: MadeHome, after: string, rows: [string, string, unknown][]) => {
    const db = new DatabaseSync(agentDatabase(made), { enableForeignKeyConstraints: false });
    const last = db
      .prepare("SELECT MAX(seq) AS seq FROM transcript_events WHERE session_id = 's-a'")
      .get();
    // One commit for the rows: a commit each waits on the disk 220 times for two pages, most of a
    // test's time on a slow disk. An import reads them only once all are written, so it finds the
    // same rows either way.
    db.exec("BEGIN");
    writeEvents(
      db,
      "s-a",
      rows.map(([id, role, content], index) => ({
        seq: Number(last?.seq) + 1 + index,
        event: { ...message(id, role, content), ...(index === 0 ? { parentId: after } : {}) },
      })),
    );
    db.exec("COMMIT");
    db.close();
  };
  /** `count` more short messages in Pebble's main chat, `x0` on, the person's and the bot's in turn. */
  const fillMain = (made: MadeHome, count: number) =>
    appendToMain(
      made,
      "m5",
      Array.from({ length: count }, (_, index) => [
        `x${index}`,
        index % 2 === 0 ? "user" : "assistant",
        `Line ${index}`,
      ]),
    );
  /** The main task's lines, by their place among its messages. */
  const linesAt = (e: Engine, taskId: string) =>
    e.record
      .snapshot(taskId)
      .messages.flatMap((each, index) => (each.line === null ? [] : [index]));
  const MORE: [string, string, unknown][] = [
    ["m6", "user", "And tomorrow?"],
    ["m7", "assistant", "Nothing yet."],
  ];
  const mainTask = (e: Engine, botId: string) =>
    e.record.shell().tasks.find((task) => task.botId === botId && task.isMain) as ShellTask;
  const until = async (peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const frame = await peer.next();
      if (match(frame)) return frame;
    }
  };
  const FRESH = { kind: "fresh-start", product: "openclaw", at: expect.any(Number) as number };

  it("is written into the bot's main task, which stays the bot's live conversation", async () => {
    const made = makeHome();
    addDiscord(made);
    let before = treeHash(made.root);
    const from = { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } };
    const e = await engine(from, undefined, { turns: [say("Glad to help.")] });
    const row = await importAll(e);
    expect(row.status).toBe("done");
    expect(treeHash(made.root)).toEqual(before);
    const pebble = row.bots[0]?.botId as string;
    // The main chat counts as one chat brought over, beside the other two.
    expect(row.bots[0]?.came.chats).toBe(3);
    expect(
      e.record.shell().tasks.filter((task) => task.botId === pebble && task.isMain),
    ).toHaveLength(1);
    expect(mainOf(e, pebble)).toMatchObject({ messages: [...IMPORTED, LINE], turns: ["finished"] });
    const others = tasksOf(e).filter((task) => task.bot === pebble);
    expect(others.map((task) => task.title).sort()).toEqual(["Discord", "Telegram"]);
    const main = mainTask(e, pebble);
    // Not unread, not waiting, and no agent session from the source.
    expect(e.record.view((state) => state.task(main.id))).toMatchObject({
      status: "done",
      unread: false,
      waitingFor: null,
      agentSessionId: null,
    });
    expect(effectsOf(e, "turn.start")).toBe(0);

    // The line, with its kind and fields, in a fresh snapshot.
    e.peer.send({ t: "follow", stream: "task", taskId: main.id });
    const shown = await until(e.peer, (frame) => frame.t === "task.snapshot");
    const lines = (shown.messages as Frame[]).filter((each) => each.line !== null);
    expect(lines).toEqual([
      expect.objectContaining({ role: "system", text: FRESH_START_TEXT, line: FRESH, ordinal: 4 }),
    ]);

    // The person talks in it at once, and a turn starts on a fresh session.
    await ask(e.peer, "command", "message.send", { taskId: main.id, text: "Thanks!" });
    await e.worker.drain();
    expect(e.agent.started.map((turn) => turn.text)).toEqual(["Thanks!"]);
    expect(e.agent.opened).toHaveLength(1);
    expect(e.agent.opened[0]?.resumeSessionId).toBeUndefined();
    // Neither the line nor the imported part is sent to the agent.
    const given = JSON.stringify([e.agent.opened, e.agent.started]);
    expect(given).not.toContain(FRESH_START_TEXT);
    expect(given).not.toContain("Two meetings.");

    // New messages in the source's main chat come after everything already in the task, the
    // person's own messages included, with a line of this import after them: the task's order is
    // what the person saw happen here, and what is already shown never moves.
    appendToMain(made, "m5", MORE);
    before = treeHash(made.root);
    const second = await importAll(e);
    expect(treeHash(made.root)).toEqual(before);
    expect(second.bots[0]?.came).toMatchObject({ messages: 2 });
    expect(second.bots[0]?.came.chats).toBeUndefined();
    expect(mainOf(e, pebble).messages).toEqual([
      ...IMPORTED,
      LINE,
      "person: Thanks!",
      "bot: Glad to help.",
      "person: And tomorrow?",
      "bot: Nothing yet.",
      LINE,
    ]);
    // A follower is sent the new line as it is written, with its kind and fields.
    const sent = await until(
      e.peer,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some((event) => event.kind === "message.sent"),
    );
    const event = (sent.events as Frame[]).find((each) => each.kind === "message.sent");
    expect(event?.payload).toMatchObject({ role: "system", text: FRESH_START_TEXT, line: FRESH });
    expect(e.record.view((state) => state.task(main.id))?.unread).toBe(false);

    // Run again with nothing new: nothing is added, no line either.
    const sequence = e.record.shell().sequence;
    await importAll(e);
    const kinds = e.record.eventsAfter(sequence).map((each) => each.kind);
    expect(kinds).toEqual(["import.started", "import.ended"]);
    expect(e.agent.started).toHaveLength(1);
    expect(treeHash(made.root)).toEqual(before);
  });

  it("comes over as a chat of its own when the person already talked in the main task", async () => {
    const made = makeHome();
    // The source's main chat is not there at the first import.
    const db = new DatabaseSync(agentDatabase(made), { enableForeignKeyConstraints: false });
    const key = "agent:main:main";
    const node = db.prepare("SELECT * FROM session_nodes WHERE session_key = ?").get(key);
    const windows = db.prepare("SELECT * FROM session_windows WHERE session_key = ?").all(key);
    db.prepare("DELETE FROM session_windows WHERE session_key = ?").run(key);
    db.prepare("DELETE FROM session_nodes WHERE session_key = ?").run(key);
    db.close();
    const from = { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } };
    const e = await engine(from, undefined, { turns: [say("Hello to you.")] });
    const pebble = (await importAll(e)).bots[0]?.botId as string;
    const main = mainTask(e, pebble);
    expect(mainOf(e, pebble).messages).toEqual([]);
    await ask(e.peer, "command", "message.send", { taskId: main.id, text: "Hello here" });
    await e.worker.drain();
    const own = ["person: Hello here", "bot: Hello to you."];
    expect(mainOf(e, pebble).messages).toEqual(own);

    const restore = new DatabaseSync(agentDatabase(made), { enableForeignKeyConstraints: false });
    for (const row of [node, ...windows]) {
      const table = row === node ? "session_nodes" : "session_windows";
      const columns = Object.keys(row as object);
      restore
        .prepare(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        )
        .run(...(Object.values(row as object) as (string | number | null)[]));
    }
    restore.close();
    const row = await importAll(e);
    expect(row.bots[0]?.came.chats).toBe(1);
    expect(mainOf(e, pebble).messages).toEqual(own);
    const chat = tasksOf(e).find((task) => task.title === "Morning plans");
    expect(chat).toMatchObject({ status: "done", messages: IMPORTED });

    // A later import adds to that task, never to the main one.
    appendToMain(made, "m5", MORE);
    await importAll(e);
    expect(mainOf(e, pebble).messages).toEqual(own);
    expect(tasksOf(e).find((task) => task.title === "Morning plans")?.messages).toEqual([
      ...IMPORTED,
      "person: And tomorrow?",
      "bot: Nothing yet.",
    ]);
    expect(e.record.view((state) => state.task(main.id))?.isMain).toBe(true);
    for (const task of e.record.shell().tasks) {
      expect(e.record.snapshot(task.id).messages.every((each) => each.line === null)).toBe(true);
    }
  });

  it("leaves each main task empty for a Hermes home, which has no main chat", async () => {
    const made = makeHermesHome();
    const before = treeHash(made.root);
    const e = await engine({ home: made.root, env: {} });
    const row = await importAll(e);
    expect(row.bots[0]?.came.chats).toBe(3);
    const mains = e.record.shell().tasks.filter((task) => task.isMain);
    expect(mains).toHaveLength(3);
    for (const main of mains) expect(e.record.snapshot(main.id).messages).toEqual([]);
    expect(treeHash(made.root)).toEqual(before);
  });

  it("tells the bot in the main task that it never saw the imported part, and read_task reads it", async () => {
    const made = makeHome();
    const agent = new ScriptedAgent({ turns: [say("Hi."), say("Hi.")] });
    const opened: OpenSessionInput[] = [];
    const adapter = new Proxy(agent, {
      get(target, key) {
        if (key === "openSession") {
          return (input: OpenSessionInput) => (opened.push(input), agent.openSession(input));
        }
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value as () => unknown).bind(target) : value;
      },
    });
    const started = await startEngine({
      home: join(tempDir("engine-main-"), "home"),
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    onTestFinished(() => started.close());
    const peer = await owner(started.port);
    peer.send({ t: "follow", stream: "shell" });
    const { homes } = (await ask(peer, "read", "import.homes", {})) as { homes: { id: string }[] };
    const home = homes[0]?.id as string;
    const preview = (await ask(peer, "read", "import.preview", { home })) as Preview;
    const bots = preview.bots.map((bot) => bot.source);
    const [importId] = (await ask(peer, "command", "import.start", {
      home,
      bots,
      agent: "codex",
    })) as string[];
    for (;;) {
      const result = (await ask(peer, "read", "import.result", { importId })) as Frame;
      if (result.status !== "running") break;
      while ((await peer.next()).t !== "shell");
    }
    // Pebble's main task and Telegram chat, and Scout's main task.
    peer.send({ t: "follow", stream: "shell" });
    const { tasks, bots: found } = (await until(
      peer,
      (frame) => frame.t === "shell" && (frame.tasks as Frame[]).length === 3,
    )) as { tasks: Frame[]; bots: Frame[] };
    const pebble = found.find((bot) => bot.name === "Pebble")?.id as string;
    const main = tasks.find((task) => task.botId === pebble && task.isMain)?.id as string;
    const other = tasks.find((task) => task.botId === pebble && !task.isMain)?.id as string;

    /** Sends a message to the task and gives what its session opened with. */
    const open = async (taskId: string) => {
      const count = agent.started.length + 1;
      await ask(peer, "command", "message.send", { taskId, text: "Hello" });
      await vi.waitFor(() => expect(agent.started).toHaveLength(count));
      expect(opened).toHaveLength(count);
      return opened.at(-1) as OpenSessionInput;
    };
    const told = "You have not seen it, and what you kept from it is in your memory files";
    const inMain = await open(main);
    expect(inMain.instructions).toContain(told);
    expect(inMain.instructions).toContain(`with read_task, task id ${main}.`);
    expect(inMain.instructions).not.toContain(FRESH_START_TEXT);
    expect(agent.started.at(-1)?.text).toBe("Hello");

    // The tool its session was given reads the imported messages of the main task.
    const server = inMain.toolServer as NonNullable<OpenSessionInput["toolServer"]>;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${server.bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const result = await mcp.callTool({ name: "read_task", arguments: { task_id: main } });
    expect(result.isError).not.toBe(true);
    const read = JSON.parse((result.content as { text: string }[])[0]?.text ?? "") as {
      messages: { role: string; text: string }[];
    };
    expect(read.messages.map((each) => `${each.role}: ${each.text}`).slice(0, 4)).toEqual([
      ...IMPORTED,
      LINE,
    ]);

    // A session in any other task is told none of it.
    const inOther = await open(other);
    expect(inOther.instructions).not.toContain(told);
    expect(inOther.instructions).not.toContain("read_task, task id");
  });

  /**
   * Pebble with its main chat imported and one live turn in its main task, finished or still
   * running; `before` adds to the main chat ahead of the import.
   */
  async function withLiveTurn(
    live: "finished" | "failed" | "running",
    before?: (made: MadeHome) => void,
    ending: ScriptStep[] = say("Glad to help."),
  ) {
    const made = makeHome();
    before?.(made);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } }, undefined, {
      turns: [[{ type: "pause", ms: 1 }, ...ending]],
      clock: { sleep: () => (live === "running" ? held : Promise.resolve()) },
    });
    const pebble = (await importAll(e)).bots[0]?.botId as string;
    const main = mainTask(e, pebble).id;
    await ask(e.peer, "command", "message.send", { taskId: main, text: "Thanks!" });
    if (live !== "running") await e.worker.drain();
    else
      await vi.waitFor(() => expect(e.record.snapshot(main).turns.at(-1)?.status).toBe("running"));
    const liveTurn = e.record.snapshot(main).turns.at(-1)!;
    expect(liveTurn.status).toBe(live);
    return { made, e, main, liveTurn, release };
  }

  /** A follow-up from the bot at the source, with a tool call. */
  const FOLLOW_UP: [string, string, unknown][] = [
    [
      "y1",
      "assistant",
      [
        { type: "text", text: "Checking the calendar again." },
        { type: "toolCall", id: "call-9", name: "calendar", arguments: {} },
      ],
    ],
  ];

  /** The second import's new entries are in a turn of their own; no earlier turn is touched. */
  async function expectOwnTurn(setup: Awaited<ReturnType<typeof withLiveTurn>>, after: string) {
    const { made, e, main, liveTurn, release } = setup;
    const was = e.record.snapshot(main);
    appendToMain(made, after, FOLLOW_UP);
    await importAll(e, "codex", false);
    const now = e.record.snapshot(main);
    const added = now.messages.find((each) => each.text === "Checking the calendar again.");
    const item = now.items.find((each) => each.id === "call-9");
    const earlier = new Set(was.turns.map((turn) => turn.id));
    expect(added?.turnId).toBeTruthy();
    expect(earlier.has(added?.turnId as string)).toBe(false);
    expect(item?.turnId).toBe(added?.turnId);
    expect(now.turns.find((turn) => turn.id === added?.turnId)?.status).toBe("finished");
    // Every turn there was before, the live one included, is as it was.
    expect(now.turns.filter((turn) => earlier.has(turn.id))).toEqual(was.turns);
    const ofLive = (snapshot: typeof now) => [
      ...snapshot.messages.filter((each) => each.turnId === liveTurn.id).map((each) => each.id),
      ...snapshot.items.filter((each) => each.turnId === liveTurn.id).map((each) => each.id),
    ];
    expect(ofLive(now)).toEqual(ofLive(was));
    expect(now.task?.status).toBe(was.task?.status);
    release();
    await e.worker.drain();
  }

  for (const live of ["finished", "running"] as const) {
    it(`gives a page that starts with the bot's words a turn of its own, the live turn ${live}`, async () => {
      // 200 entries, a page of them: the follow-up starts the next page.
      const setup = await withLiveTurn(live, (made) => fillMain(made, CHAT_BATCH_MESSAGES - 5));
      await expectOwnTurn(setup, `x${CHAT_BATCH_MESSAGES - 6}`);
    });

    it(`never adds to an earlier imported turn after the person's own, the live turn ${live}`, async () => {
      await expectOwnTurn(await withLiveTurn(live), "m5");
    });
  }

  /** Pebble's main chat, two pages long, and an engine to bring it over. */
  async function twoPages() {
    const made = makeHome();
    fillMain(made, CHAT_BATCH_MESSAGES + 20);
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const mainOfBot = () => mainTask(e, e.record.shell().bots[0]?.id as string).id;
    /** Runs `then` once, after the main task's `page`th page is written. */
    const after = (page: number, then: () => void) => {
      let pages = 0;
      const stop = e.record.subscribe((event: StoredEvent) => {
        if (event.kind !== "import.messages") return;
        if (!e.record.view((state) => state.task(event.taskId ?? "")?.isMain)) return;
        if (++pages < page) return;
        stop();
        then();
      });
    };
    const stopImport = () =>
      e.record.commit({
        id: `stop-${randomUUID()}`,
        kind: "import.stop",
        payload: { importId: e.record.shell().import?.id },
        at: Date.now(),
      });
    return { made, e, mainOfBot, after, stopImport };
  }
  const all = 3 + CHAT_BATCH_MESSAGES + 20;

  it("adds the line once the main chat is whole, after a stop between its pages", async () => {
    const { e, mainOfBot, after, stopImport } = await twoPages();
    after(1, stopImport);
    expect((await importAll(e)).status).toBe("stopped");
    expect(linesAt(e, mainOfBot())).toEqual([]);
    expect((await importAll(e)).status).toBe("done");
    expect(linesAt(e, mainOfBot())).toEqual([all]);
    await importAll(e);
    expect(linesAt(e, mainOfBot())).toEqual([all]);
  });

  it("writes the line with the page that ends the chat, so a stop after it leaves one line", async () => {
    const { e, mainOfBot, after, stopImport } = await twoPages();
    after(2, stopImport);
    await importAll(e);
    expect(linesAt(e, mainOfBot())).toEqual([all]);
    await importAll(e);
    expect(linesAt(e, mainOfBot())).toEqual([all]);
  });

  it("adds no line to a main chat cut short, and one at its end once a later import finishes it", async () => {
    const { e, mainOfBot } = await twoPages();
    pulled.byChat.clear();
    pulled.fail = { chat: "agent:main:main", at: 50 };
    const first = await importAll(e);
    expect(first.bots[0]?.left).toMatchObject({ chatsCutShort: 1 });
    expect(e.record.snapshot(mainOfBot()).messages.length).toBeGreaterThan(0);
    expect(linesAt(e, mainOfBot())).toEqual([]);
    pulled.byChat.clear();
    await importAll(e);
    expect(linesAt(e, mainOfBot())).toEqual([all]);
    expect(e.record.snapshot(mainOfBot()).messages).toHaveLength(all + 1);
  });

  /** Runs an import that holds the main chat's reader at its 100th message while `meanwhile` runs. */
  async function holdAt100(e: Engine, meanwhile: () => void): Promise<ImportRow> {
    let release = () => {};
    pulled.byChat.clear();
    const reached = new Promise<void>((resolve) => {
      const until = new Promise<void>((resume) => (release = resume));
      pulled.hold = { chat: "agent:main:main", at: 100, reached: resolve, until };
    });
    const running = importAll(e);
    await reached;
    meanwhile();
    release();
    return running;
  }

  it("cuts a main chat short when its database stays mid-write part way, waiting once, and finishes it on the next import", async () => {
    const { made, e, mainOfBot } = await twoPages();
    const journal = join(made.dir, "agents/main/agent/openclaw-agent.sqlite-journal");
    const start = Date.now();
    const first = await holdAt100(e, () => writeFileSync(journal, "a write that never ends"));
    // One wait for the database, not one for each of its chats.
    expect(Date.now() - start).toBeLessThan(6000);
    expect(first.status).toBe("done");
    expect(first.bots[0]?.left).toMatchObject({ chatsCutShort: 2 });
    expect(first.bots[0]?.left.unreadableChats).toBeUndefined();
    expect(linesAt(e, mainOfBot())).toEqual([]);
    rmSync(journal);
    pulled.byChat.clear();
    const second = await importAll(e);
    expect(second.bots[0]?.left.chatsCutShort).toBeUndefined();
    expect(linesAt(e, mainOfBot())).toEqual([all]);
    expect(e.record.snapshot(mainOfBot()).messages).toHaveLength(all + 1);
  }, 30_000);

  it("ends a main chat with what was read, and its line, when its database is gone part way", async () => {
    const { made, e, mainOfBot } = await twoPages();
    const db = join(made.dir, "agents/main/agent/openclaw-agent.sqlite");
    const first = await holdAt100(e, () => renameSync(db, `${db}.away`));
    expect(first.status).toBe("done");
    expect(first.bots[0]?.left.chatsCutShort).toBeUndefined();
    expect(first.bots[0]?.left).toMatchObject({ unreadableChats: 2 });
    expect(linesAt(e, mainOfBot())).toHaveLength(1);
  });

  const FAILS: ScriptStep[] = [
    { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
  ];

  it("leaves the status of a main task whose live turn failed as it is", async () => {
    const { made, e, main } = await withLiveTurn("failed", undefined, FAILS);
    expect(e.record.view((state) => state.task(main))?.status).toBe("failed");
    appendToMain(made, "m5", FOLLOW_UP);
    expect((await importAll(e)).bots[0]?.came.messages).toBe(1);
    expect(e.record.view((state) => state.task(main))?.status).toBe("failed");
  });

  it("takes a task's status from its live turn when it ends after an import, not an imported one", async () => {
    const { made, e, main, release } = await withLiveTurn("running", undefined, FAILS);
    appendToMain(made, "m5", FOLLOW_UP);
    await importAll(e, "codex", false);
    expect(e.record.view((state) => state.task(main))?.status).toBe("running");
    release();
    await e.worker.drain();
    expect(e.record.snapshot(main).turns.find((turn) => turn.status === "failed")).toBeDefined();
    expect(e.record.view((state) => state.task(main))?.status).toBe("failed");
  });

  it("leaves the line out of a search: it is no hit and takes no place of one", async () => {
    const made = makeHome();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    await importAll(e);
    type Hits = { hits: { excerpt: string }[] };
    const search = async (payload: object) =>
      ((await ask(e.peer, "read", "messages.search", payload)) as Hits).hits.map(
        (hit) => hit.excerpt,
      );
    expect(await search({ text: "brought over" })).toEqual([]);
    // The line is the newest message with an "a" in it; the first hit is still a message.
    const [first] = await search({ text: "a", limit: 1 });
    expect(first).not.toContain("brought over");
    expect(first).toBeDefined();
  });
});

describe("what the bring-over panel reads", () => {
  /** An engine that finds no home where it looks: a home here is one the person chooses. */
  const findsNone = () => engine({ home: tempDir("person-"), env: {} });
  type Homes = { homes: { id: string }[] };

  it("names each bot's model in the preview, cleaned as a model's text, and none when none is named", async () => {
    const made = makeHome();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const preview = async () => {
      const { homes } = (await ask(e.peer, "read", "import.homes", {})) as Homes;
      return (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
        bots: Record<string, unknown>[];
      };
    };
    const { bots } = await preview();
    expect(bots.map((bot) => [bot.name, bot.model])).toEqual([
      ["Pebble", undefined],
      ["Scout", "openai/gpt-5.5"],
    ]);
    expect("model" in (bots[0] ?? {})).toBe(false);
    // One line, cut to `MODEL_TEXT_MAX_CHARS` (100); a model of nothing but spaces is none.
    const settings = join(made.dir, "openclaw.json");
    const config = JSON.parse(readFileSync(settings, "utf8")) as {
      agents: { entries: Record<string, Record<string, unknown>> };
    };
    config.agents.entries.research!.model = `openai/gpt-5.5\u0007\n${"x".repeat(200)}`;
    config.agents.entries.main!.model = { primary: "\u0007" };
    writeFileSync(settings, JSON.stringify(config));
    const cleaned = (await preview()).bots;
    expect(cleaned[1]?.model).toBe(`openai/gpt-5.5 ${"x".repeat(85)}`);
    expect("model" in (cleaned[0] ?? {})).toBe(false);
  });

  it("names a Hermes profile's model in the preview", async () => {
    const made = makeHermesHome();
    write(join(made.writer, "config.yaml"), "model:\n  default: anthropic/claude-opus-4-6\n");
    const e = await engine({ home: made.root, env: {} });
    const { homes } = (await ask(e.peer, "read", "import.homes", {})) as Homes;
    const { bots } = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
      bots: { source: string; model?: string }[];
    };
    expect(bots.map((bot) => [bot.source.split(":").at(-1), bot.model])).toEqual([
      ["default", undefined],
      ["coder", undefined],
      ["writer", "anthropic/claude-opus-4-6"],
    ]);
  });

  it.each([
    { product: "openclaw", make: () => realpathSync(makeHome().dir), name: "openclaw" },
    { product: "hermes", make: () => realpathSync(makeHermesHome().dir), name: ".hermes" },
  ])(
    "reads a $product home in a folder the person chooses, and brings its bots over from it",
    async ({ product, make, name }) => {
      const path = make();
      const before = treeHash(path);
      const e = await findsNone();
      expect(await ask(e.peer, "read", "import.homes", {})).toEqual({ homes: [] });
      const { homes } = (await ask(e.peer, "read", "import.homes", { path })) as Homes;
      expect(homes).toEqual([
        { id: expect.stringMatching(new RegExp(`^${product}-`)), product, name, readable: true },
      ]);
      const home = homes[0]?.id as string;
      // Not kept: without its folder the home is not one the engine knows.
      expect(await ask(e.peer, "read", "import.preview", { home })).toEqual({
        refused: "No such home.",
      });
      expect(
        await ask(e.peer, "read", "import.preview", { home: `${product}-0123456789abcdef`, path }),
      ).toEqual({ refused: "No such home." });
      const preview = (await ask(e.peer, "read", "import.preview", { home, path })) as Preview;
      expect(preview).toMatchObject({ product, name });
      const bots = preview.bots.map((bot) => bot.source);
      expect(bots.length).toBeGreaterThan(0);
      const made = (await ask(e.peer, "command", "import.start", {
        home,
        path,
        bots,
        agent: "claude",
      })) as string[];
      await e.worker.drain();
      const row = e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
      expect(row.status).toBe("done");
      expect(e.record.shell().bots).toHaveLength(bots.length);
      expect(treeHash(path)).toEqual(before);
    },
  );

  it("refuses a chosen folder that fails a check, saying when its path has a link or nothing", async () => {
    const made = makeHome();
    const real = realpathSync(made.root);
    symlinkSync(real, join(real, "via"));
    symlinkSync(join(real, "openclaw"), join(real, "last"));
    write(join(real, "plain/notes.md"), "");
    const e = await findsNone();
    const home = "openclaw-0123456789abcdef";
    const refused: [unknown, string][] = [
      ["openclaw", CHOSEN_REFUSED], // relative
      [`${real}/plain/../openclaw`, CHOSEN_REFUSED], // not resolved
      [`${real}/openclaw/`, CHOSEN_REFUSED], // not resolved: a separator at its end
      [`${real}/open\nclaw`, CHOSEN_REFUSED], // not one line
      [`/${"x".repeat(CHOSEN_PATH_MAX_CHARS)}`, CHOSEN_REFUSED], // too long
      [join(real, "via/openclaw"), CHOSEN_LINK], // a link on the way
      [join(real, "last"), CHOSEN_LINK], // a link at its end
      [join(real, "plain"), CHOSEN_REFUSED], // not a home
      [join(real, "plain/notes.md"), CHOSEN_REFUSED], // not a folder
      [join(real, "gone"), CHOSEN_MISSING], // not there
      [join(real, "gone/openclaw"), CHOSEN_MISSING], // a folder on the way not there
      [42, CHOSEN_REFUSED],
    ];
    for (const [path, refusal] of refused) {
      expect(await ask(e.peer, "read", "import.homes", { path }), String(path)).toEqual({
        refused: refusal,
      });
      expect(await ask(e.peer, "read", "import.preview", { home, path }), String(path)).toEqual({
        refused: refusal,
      });
    }
    // A client that knows only the one sentence still reads each as a refusal.
    for (const refusal of [CHOSEN_LINK, CHOSEN_MISSING]) expect(refusal).toContain(CHOSEN_REFUSED);
    // The command refuses what the text shows.
    const start = { home, bots: ["x"], agent: "codex" };
    expect(await ask(e.peer, "command", "import.start", { ...start, path: "openclaw" })).toEqual({
      refused: CHOSEN_REFUSED,
    });
  });

  // A terminal escapes a space as `\ ` where `/` separates a path's parts. On Windows a typed path
  // with `/` is refused as not resolved, so the three tests below that type one don't run there.
  const onWindows = process.platform === "win32";

  /** A home in `My Bots`, and the path to it as a terminal completes it, `My\ Bots`. */
  const escapedHome = () => {
    const made = makeHome();
    const real = realpathSync(made.root);
    mkdirSync(join(real, "My Bots"));
    renameSync(made.dir, join(real, "My Bots/.openclaw"));
    return {
      real,
      typed: `${real}/My\\ Bots/.openclaw`,
      literal: join(real, "My\\ Bots/.openclaw"),
    };
  };

  it("undoes a terminal's escaped spaces only where `/` separates a path's parts", () => {
    expect(unescapedSpaces("/srv/My\\ Bots/.openclaw", "/")).toBe("/srv/My Bots/.openclaw");
    expect(unescapedSpaces("/srv/bots", "/")).toBeUndefined();
    // On Windows this is ` old` inside `Bots`: undone, it would be `Bots old`, in another parent.
    expect(unescapedSpaces("C:\\srv\\Bots\\ old", "\\")).toBeUndefined();
  });

  it.skipIf(onWindows)(
    "takes a typed path whose spaces a terminal escaped, and brings its bots over",
    async () => {
      const { real, typed } = escapedHome();
      const e = await findsNone();
      const { homes } = (await ask(e.peer, "read", "import.homes", { path: typed })) as Homes;
      expect(homes).toEqual([expect.objectContaining({ product: "openclaw", name: ".openclaw" })]);
      const plain = join(real, "My Bots/.openclaw");
      expect(await ask(e.peer, "read", "import.homes", { path: plain })).toEqual({ homes });
      const home = homes[0]?.id as string;
      const preview = (await ask(e.peer, "read", "import.preview", {
        home,
        path: typed,
      })) as Preview;
      const bots = preview.bots.map((bot) => bot.source);
      expect(bots).toHaveLength(2);
      const started = (await ask(e.peer, "command", "import.start", {
        home,
        path: typed,
        bots,
        agent: "codex",
      })) as string[];
      await e.worker.drain();
      expect(e.record.view((state) => state.importRow(started[0] as string))?.status).toBe("done");
      // Only `\ ` is undone.
      write(join(real, "Bots (old)/config.yaml"), "");
      expect(await ask(e.peer, "read", "import.homes", { path: `${real}/Bots\\ (old)` })).toEqual({
        homes: [expect.objectContaining({ product: "hermes", name: "Bots (old)" })],
      });
      expect(
        await ask(e.peer, "read", "import.homes", { path: `${real}/Bots\\ \\(old\\)` }),
      ).toEqual({ refused: CHOSEN_MISSING });
    },
  );

  it.skipIf(onWindows)(
    "takes a folder named with the backslash as typed first, and its refusal is the answer",
    async () => {
      const { real, typed, literal } = escapedHome();
      const e = await findsNone();
      const homes = () => ask(e.peer, "read", "import.homes", { path: typed });
      // A backslash may be part of a folder's name: one named so is the folder typed.
      write(join(literal, "config.yaml"), "");
      expect(await homes()).toEqual({ homes: [expect.objectContaining({ product: "hermes" })] });
      // Something there that isn't a home, or a link, is refused, though `My Bots` holds one.
      rmSync(join(literal, "config.yaml"));
      expect(await homes()).toEqual({ refused: CHOSEN_REFUSED });
      rmSync(literal, { recursive: true });
      symlinkSync(join(real, "My Bots/.openclaw"), literal);
      expect(await homes()).toEqual({ refused: CHOSEN_LINK });
    },
  );

  it.skipIf(onWindows)(
    "checks a typed path's home again when the import runs: a folder named as typed put there since ends it",
    async () => {
      const { typed, literal } = escapedHome();
      const e = await findsNone();
      const { homes } = (await ask(e.peer, "read", "import.homes", { path: typed })) as Homes;
      const home = homes[0]?.id as string;
      const preview = (await ask(e.peer, "read", "import.preview", {
        home,
        path: typed,
      })) as Preview;
      // The path as typed now names another home, whose id isn't the one the import was given.
      write(join(literal, "openclaw.json"), "{}");
      const started = (await ask(e.peer, "command", "import.start", {
        home,
        path: typed,
        bots: preview.bots.map((bot) => bot.source),
        agent: "codex",
      })) as string[];
      await e.worker.drain();
      expect(e.record.view((state) => state.importRow(started[0] as string))).toMatchObject({
        status: "failed",
        failure: "homeNotFound",
      });
      expect(e.record.shell().bots).toEqual([]);
    },
  );

  it("checks a chosen folder on the disk again when the import runs: a link put on the way ends it", async () => {
    const made = makeHome();
    const real = realpathSync(made.root);
    const path = join(real, "openclaw");
    const e = await findsNone();
    // The id and the bots the engine gave for the folder as it was.
    const { homes } = (await ask(e.peer, "read", "import.homes", { path })) as Homes;
    const home = homes[0]?.id as string;
    const preview = (await ask(e.peer, "read", "import.preview", { home, path })) as Preview;
    const bots = preview.bots.map((bot) => bot.source);
    expect(bots).toHaveLength(2);
    // The folder moves, and a link to it takes its place: the same path, now through a link.
    renameSync(path, join(real, "moved"));
    symlinkSync(join(real, "moved"), path);
    const started = (await ask(e.peer, "command", "import.start", {
      home,
      path,
      bots,
      agent: "codex",
    })) as string[];
    // Taken: the command checks only the path's text.
    expect(Array.isArray(started)).toBe(true);
    await e.worker.drain();
    expect(e.record.view((state) => state.importRow(started[0] as string))).toMatchObject({
      status: "failed",
      failure: "homeNotFound",
    });
    expect(e.record.shell().bots).toEqual([]);
  });

  it("brings a chosen home's default bot over from its own workspace, not the running OpenClaw's", async () => {
    const made = makeHome();
    const live = realpathSync(tempDir("live-workspace-"));
    write(join(live, "AGENTS.md"), "# The running OpenClaw's\n");
    write(join(live, "SOUL.md"), "# Live soul\n");
    const e = await engine({ home: tempDir("person-"), env: { OPENCLAW_WORKSPACE_DIR: live } });
    const path = realpathSync(made.dir);
    const { homes } = (await ask(e.peer, "read", "import.homes", { path })) as Homes;
    const home = homes[0]?.id as string;
    const preview = (await ask(e.peer, "read", "import.preview", { home, path })) as {
      bots: { source: string; files: number }[];
    };
    // Its own workspace's seven files, not the two in the running one's.
    expect(preview.bots[0]?.files).toBe(7);
    const made2 = (await ask(e.peer, "command", "import.start", {
      home,
      path,
      bots: preview.bots.map((bot) => bot.source),
      agent: "codex",
    })) as string[];
    await e.worker.drain();
    expect(e.record.view((state) => state.importRow(made2[0] as string))?.status).toBe("done");
    const botId = e.record.shell().bots[0]?.id as string;
    expect(readFileSync(join(e.botsRoot, botId, "AGENTS.md"))).toEqual(
      readFileSync(join(made.mainWorkspace, "AGENTS.md")),
    );
    expect(readFileSync(join(e.botsRoot, botId, "SOUL.md"), "utf8")).not.toContain("Live");
  });

  it("refuses the engine's own home and its bots' folders as a chosen home", async () => {
    const e = await findsNone();
    const engineHome = realpathSync(e.home);
    const botsRoot = realpathSync(e.botsRoot);
    // What a bot could write in its own folder, or one written in the engine's home.
    write(join(engineHome, "config.yaml"), "model: openai/gpt-5.5\n");
    write(join(botsRoot, "a-bot/config.yaml"), "model: openai/gpt-5.5\n");
    write(join(botsRoot, "a-bot/nested/openclaw.json"), "{}");
    for (const path of [
      engineHome,
      botsRoot,
      join(botsRoot, "a-bot"),
      join(botsRoot, "a-bot/nested"),
    ]) {
      expect(await ask(e.peer, "read", "import.homes", { path }), path).toEqual({
        refused: CHOSEN_REFUSED,
      });
    }
    // The same kind of folder elsewhere is a home.
    const elsewhere = realpathSync(tempDir("hermes-like-"));
    write(join(elsewhere, "config.yaml"), "model: openai/gpt-5.5\n");
    expect(await ask(e.peer, "read", "import.homes", { path: elsewhere })).toEqual({
      homes: [expect.objectContaining({ product: "hermes", readable: true })],
    });
  });

  it("says why a home it lists can't be read: its folder, or its settings", async () => {
    const made = makeHome();
    const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
    const listed = async () => ((await ask(e.peer, "read", "import.homes", {})) as Homes).homes;
    writeFileSync(join(made.dir, "openclaw.json"), "{ not json5");
    expect(await listed()).toEqual([expect.objectContaining({ readable: false, why: "settings" })]);
    const listable = unreadable(made.dir, 0o755);
    try {
      expect(await listed()).toEqual([expect.objectContaining({ readable: false, why: "folder" })]);
    } finally {
      listable();
    }
    const text = e.peer.texts.join("\n");
    expect(text).not.toContain(made.dir);
    expect(text).not.toContain("not json5");

    const hermes = makeHermesHome();
    write(join(hermes.coder, "config.yaml"), "skills: [unclosed\n");
    const h = await engine({ home: hermes.root, env: {} });
    expect(((await ask(h.peer, "read", "import.homes", {})) as Homes).homes).toEqual([
      expect.objectContaining({ product: "hermes", readable: false, why: "settings" }),
    ]);
  });

  it("counts a bot's database from a newer OpenClaw on its own, and nothing for one that still reads", async () => {
    const newer = async (sql: string) => {
      const made = makeHome();
      const db = new DatabaseSync(join(made.dir, "agents/main/agent/openclaw-agent.sqlite"));
      db.exec(`PRAGMA user_version = 48; ${sql}`);
      db.close();
      const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
      const { homes } = (await ask(e.peer, "read", "import.homes", {})) as Homes;
      const preview = (await ask(e.peer, "read", "import.preview", { home: homes[0]?.id })) as {
        bots: { chats: number; left: Record<string, number> }[];
      };
      return { preview: preview.bots[0], row: await importAll(e) };
    };
    const gone = await newer("ALTER TABLE session_windows DROP COLUMN created_at;");
    expect(gone.preview).toMatchObject({
      chats: 0,
      left: { storesFromNewer: 1, unreadableStores: 0 },
    });
    expect(gone.row.bots[0]?.left).toMatchObject({ storesFromNewer: 1 });
    expect(gone.row.bots[0]?.left.unreadableStores).toBeUndefined();

    const reads = await newer("ALTER TABLE session_nodes ADD COLUMN later_field TEXT;");
    expect(reads.preview).toMatchObject({
      chats: 2,
      left: { storesFromNewer: 0, unreadableStores: 0 },
    });
    expect(reads.row.bots[0]?.left.storesFromNewer).toBeUndefined();
    expect(reads.row.bots[0]?.came.chats).toBe(2);
  });
});
