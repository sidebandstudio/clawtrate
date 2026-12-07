import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import type * as Import from "@clawtrate/import";
import { readOpenClawHome, summarize } from "@clawtrate/import";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { DECOY, makeHome, treeHash, write } from "../../import/test/make-home.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  checkImports,
  createBotResolver,
  createTurnRunner,
  ENGINE_PROTOCOL,
  importEffectHandlers,
  importReaders,
  Live,
  openRecord,
  readBotFile,
  writeBotFile,
  type EngineRecord,
  type ImportFrom,
  type ImportRow,
  type StoredEvent,
} from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, owner, SECRET, serve, type Peer } from "./socket.ts";

// A caller without `manage`, for the one test that needs one.
const scopes = vi.hoisted(() => ({ withoutManage: false }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      return scopes.withoutManage ? given?.filter((scope) => scope !== "manage") : given;
    },
  };
});

// Counts the messages each chat's reader has given, to see that pages are taken one at a time.
const pulled = vi.hoisted(() => ({ byChat: new Map<string, number>() }));
vi.mock("@clawtrate/import", async (importOriginal) => {
  const original = await importOriginal<typeof Import>();
  const counted = <T extends Import.OpenClawHome>(home: T): T => {
    for (const bot of home.bots) {
      for (const chat of bot.chats) {
        const messages = chat.messages;
        chat.messages = async function* () {
          for await (const message of messages()) {
            pulled.byChat.set(chat.key, (pulled.byChat.get(chat.key) ?? 0) + 1);
            yield message;
          }
        };
      }
    }
    return home;
  };
  return {
    ...original,
    readOpenClawHome: (...args: Parameters<typeof original.readOpenClawHome>) =>
      counted(original.readOpenClawHome(...args)),
    readHermesHome: (...args: Parameters<typeof original.readHermesHome>) =>
      counted(original.readHermesHome(...args)),
  };
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const T0 = 1_764_500_000;

/** An engine in a temporary home: its record, bots, turns on the scripted agent, and a socket. */
async function engine(from: ImportFrom, home = tempDir("engine-")) {
  const record = openRecord(join(home, "record.sqlite"), { newId: randomUUID });
  onTestFinished(() => record.close());
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  const opened: string[] = [];
  const agent = new ScriptedAgent({ turns: [] });
  const watched = new Proxy(agent, {
    get(target, key, receiver) {
      if (key === "openSession") opened.push("session");
      return Reflect.get(target, key, receiver) as unknown;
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
  const handlers = {
    ...runner.handlers,
    ...botEffectHandlers(botsRoot),
    ...importEffectHandlers({ record, botsRoot, importFrom: from }),
  };
  const worker = record.startWorker({ handlers });
  const server = await serve(record, { readers: importReaders({ record, importFrom: from }) });
  return { home, record, botsRoot, worker, opened, peer: await owner(server.port) };
}

type Engine = Awaited<ReturnType<typeof engine>>;

let frames = 0;
/** Sends a frame and returns its answer's value, or its reason when refused. */
async function ask(peer: Peer, t: "read" | "command", kind: string, payload: object) {
  const id = `frame-${++frames}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id !== id) continue;
    return frame.ok === true
      ? t === "read"
        ? frame.value
        : frame.made
      : { refused: frame.reason };
  }
}

type Preview = { bots: { source: string; name: string }[] } & Record<string, unknown>;

/** Every bot of the one home there is, brought over, waited for to the end. */
async function importAll(e: Engine, agent = "codex"): Promise<ImportRow> {
  const { homes } = (await ask(e.peer, "read", "import.homes", {})) as { homes: { id: string }[] };
  expect(homes).toHaveLength(1);
  const home = homes[0]?.id as string;
  const preview = (await ask(e.peer, "read", "import.preview", { home })) as Preview;
  const bots = preview.bots.map((bot) => bot.source);
  const made = (await ask(e.peer, "command", "import.start", { home, bots, agent })) as string[];
  await e.worker.drain();
  return e.record.view((state) => state.importRow(made[0] as string)) as ImportRow;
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

/** What the record holds of the imported tasks, by title: their messages and work items. */
function tasksOf(e: Engine) {
  const shell = e.record.shell();
  return shell.tasks.map((task) => {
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
  });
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
      expect(result?.left.schedulesWaiting ?? 0).toBe(each?.schedules);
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

    // The chats: finished tasks, their messages in order, a tool call and its result as one item.
    const tasks = tasksOf(e);
    expect(tasks).toHaveLength(2);
    expect(tasks.find((task) => task.title === "Morning plans")).toEqual({
      bot: pebble,
      title: "Morning plans",
      status: "done",
      messages: ["person: What's on today?", "bot: Two meetings.", "bot: Standup at ten."],
      ordinals: [1, 2, 3],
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
    expect(e.record.shell().tasks.map((task) => task.unread)).toEqual([false, false]);
    expect(e.record.shell().import).toBeUndefined();
    expectNoDecoy(e);
    expect(e.peer.texts.join("\n")).not.toContain(DECOY);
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
    for (let n = 250; n < 3250; n += 1)
      message.run(n % 2 ? "assistant" : "user", `line ${n}`, T0 + n);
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
  });

  it("lets only a caller with manage look or start, and never the import's own commands", async () => {
    const made = makeHermesHome();
    const e = await engine({ home: made.root, env: {} });
    for (const kind of ["import.messages", "import.task", "import.bot", "import.end"]) {
      expect(await ask(e.peer, "command", kind, {})).toEqual({ refused: "unknown command" });
    }
    scopes.withoutManage = true;
    onTestFinished(() => void (scopes.withoutManage = false));
    const { port } = await serve(e.record, {
      readers: importReaders({ record: e.record, importFrom: { home: made.root, env: {} } }),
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

  it("answers that importing is not set up when the engine was given nowhere to look", async () => {
    const record = openRecord(join(tempDir("engine-"), "record.sqlite"));
    onTestFinished(() => record.close());
    const reads = importReaders({ record });
    expect(reads["import.homes"]?.({})).toEqual({ value: { setUp: false } });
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
