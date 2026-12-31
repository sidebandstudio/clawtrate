// Two engines on one computer, each a program of its own with its own home and user folder: the
// home keeps the bot, and `clawtrate-engine work` runs its runs on the scripted agent. They reach
// each other over one road, which a test closes or silences and opens again (two-engines-road.ts).
// Each check is this checkout on both sides, or a release pinned in two-engines.json on one. The
// release from before runs on another computer is checked as the other computer only. The one from
// before files came from there stays pinned for that, also once the newest is another, and so for a
// move from a computer that doesn't say all that limits a bot.
//
// It covers what the home's record and the other side's own journal say of each run, and a file sent
// from the other computer, with what either side keeps of one that didn't come whole. It covers too
// what the home has of a bot that the other computer's own engine moved there, also when that engine
// was killed part way and moved it again, what is left on both sides once the other computer is
// removed at home, and what each has open while its program stands still for more than a minute. It
// doesn't cover a real network, a Mac going to sleep, two operating systems, two clocks, or the
// encrypted connection on a local network.
//
// Not part of `pnpm test`: it needs the releases' sources prepared first, which needs the network,
// and it waits out the engines' own time limits. `.github/workflows/two-engines.yml` runs it. Here:
//   bash packages/engine/test/older-clients-prepare.sh /tmp/two-engines "" packages/engine/test/two-engines.json
//   CLAWTRATE_TWO_ENGINES=/tmp/two-engines pnpm test:two-engines
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { notConnectedLine } from "../src/bots/record.ts";
import { CARRY_PART_BYTES } from "../src/carry.ts";
import { updateFirst } from "../src/move.ts";
import { cutOffLine } from "../src/remote.ts";
import { STOP_UNCONFIRMED } from "../src/turns/runner.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { INCOMING_FOLDER, JOINED_FILE, LINK_QUIET_MS } from "../src/work.ts";
import { road } from "./two-engines-road.ts";

type Frame = Record<string, unknown>;

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SIDE = fileURLToPath(new URL("./two-engines-side.mjs", import.meta.url));
const SECRET = "owner-secret-91c4-4d0e-8b72-55ae-0f36";
const COMPUTER = "Spare laptop";
/** A wait that says nothing by then ends the check, with what it waited for. */
const WAIT_MS = 60_000;
/** The same for one that waits out a time limit of the engines' own: 30 and 70 seconds. */
const QUIET_MS = 150_000;
/** What an engine runs on, of its own packages. */
const PACKAGES = ["agents", "core", "engine", "import"];

interface Release {
  tag: string;
  commit: string;
}
/**
 * The newest release, the last from before a bot's runs could go to another computer, and one from
 * before a bot there could send a file and before a move said what the bot has read of a Google
 * account, which stays as the newest moves on.
 */
const [NEWEST, BEFORE, BEFORE_FILES] = JSON.parse(
  readFileSync(new URL("./two-engines.json", import.meta.url), "utf8"),
) as [Release, Release, Release];
/** The release each side runs, or this checkout. */
interface Sides {
  home?: Release;
  there?: Release;
}

const releasesDir = tempDir("two-engines-releases-");

/** The folder a side runs from: this checkout, or the release's own sources with their packages. */
function sources(release?: Release): string {
  if (release === undefined) return ROOT;
  const { tag, commit } = release;
  const prepared = process.env.CLAWTRATE_TWO_ENGINES;
  if (prepared === undefined) {
    throw new Error("Set CLAWTRATE_TWO_ENGINES to the folder older-clients-prepare.sh made.");
  }
  const from = join(prepared, commit);
  const head = existsSync(from)
    ? execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    : "none";
  if (head !== commit) {
    throw new Error(`${tag} is not prepared as ${commit} in ${prepared} (found ${head}).`);
  }
  const dir = join(releasesDir, commit);
  if (existsSync(dir)) return dir;
  for (const name of PACKAGES) {
    cpSync(join(from, "packages", name), join(dir, "packages", name), { recursive: true });
  }
  // Each package finds the release's own packages by name, and the outside ones as installed here.
  for (const name of PACKAGES) {
    const manifest = JSON.parse(
      readFileSync(join(dir, "packages", name, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const to = dependency.startsWith("@clawtrate/")
        ? join(dir, "packages", dependency.slice("@clawtrate/".length))
        : realpathSync(join(ROOT, "packages", name, "node_modules", dependency));
      const at = join(dir, "packages", name, "node_modules", dependency);
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(to, at);
    }
  }
  return dir;
}

/** What is in `folder`, all the way down; nothing for one that isn't there. */
const listed = (folder: string): string[] =>
  existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }).sort() : [];

/** Looks until `look` gives something, and says what it waited for, and what it last saw, if not. */
async function waitFor<T>(
  what: string,
  look: () => Promise<T | undefined> | T | undefined,
  saw: () => unknown,
  ms = WAIT_MS,
): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found !== undefined) return found;
    if (Date.now() > until) {
      throw new Error(`Waited ${ms / 1000} seconds for ${what}. ${JSON.stringify(saw(), null, 2)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A program of one side's, with a user folder of its own, ended by its own handle. */
function start(root: string, folder: string, args: string[], input?: string) {
  const user = join(folder, "user");
  mkdirSync(user, { recursive: true });
  const journal = join(folder, "journal.jsonl");
  if (!existsSync(journal)) writeFileSync(journal, "");
  const child = spawn(process.execPath, [SIDE, root, journal, ...args], {
    cwd: folder,
    env: { PATH: process.env.PATH ?? "", HOME: user, TMPDIR: process.env.TMPDIR ?? "/tmp" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data) => (said += String(data)));
  }
  child.stdin.on("error", () => {});
  child.stdin.end(input ?? "");
  let code: number | null | undefined;
  const ended = new Promise<void>((resolve) =>
    child.once("close", (exit) => {
      code = exit;
      resolve();
    }),
  );
  onTestFinished(async () => {
    child.kill("SIGTERM");
    // One asleep hears it once it goes on.
    child.kill("SIGCONT");
    const late = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await ended;
    clearTimeout(late);
  });
  return { said: () => said, code: () => code, signal: (name: NodeJS.Signals) => child.kill(name) };
}

/** The owner's connection to the home. */
async function owner(port: number, host: string, saw: () => unknown) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host } });
  onTestFinished(() => socket.terminate());
  const frames: Frame[] = [];
  socket.on("message", (data) => frames.push(JSON.parse(String(data)) as Frame));
  socket.on("error", () => {});
  /** The first frame since that `match` takes; those before it are dropped. */
  const next = (what: string, match: (frame: Frame) => boolean) =>
    waitFor(
      what,
      () => {
        const at = frames.findIndex(match);
        return at === -1 ? undefined : frames.splice(0, at + 1).at(-1);
      },
      saw,
    );
  await waitFor("the home to take a connection", () => socket.readyState === 1 || undefined, saw);
  socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET }));
  await next("the home to welcome its owner", (frame) => frame.t === "welcome");
  let ids = 0;
  const ask = (t: "command" | "call" | "read", kind: string, payload: Frame = {}) => {
    const id = `ask-${++ids}`;
    socket.send(JSON.stringify({ t, id, kind, payload }));
    return next(`the home to answer ${kind}`, (frame) => frame.id === id);
  };
  const task = async (taskId: string) => {
    socket.send(JSON.stringify({ t: "follow", stream: "task", taskId }));
    const shown = await next(
      "the home to show the chat",
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    socket.send(JSON.stringify({ t: "unfollow", stream: "task", taskId }));
    return shown as { turns: Frame[]; messages: Frame[]; requests: Frame[] };
  };
  const shell = async () => {
    socket.send(JSON.stringify({ t: "follow", stream: "shell" }));
    const shown = await next("the engine to show its bots", (frame) => frame.t === "shell");
    socket.send(JSON.stringify({ t: "unfollow", stream: "shell" }));
    return shown as { bots: Frame[]; tasks: Frame[]; work?: { move?: Frame } };
  };
  /** A command the engine takes; what it made. */
  const done = async (kind: string, payload: Frame) => {
    const result = await ask("command", kind, payload);
    if (result.ok !== true) throw new Error(`The engine refused ${kind}: ${result.reason}`);
    return result.made as string[];
  };
  /** A bot named Pip, ready, and a chat of its own. */
  const makePip = async () => {
    const [botId] = await done("bot.create", { name: "Pip", job: "Helps.", agent: "codex" });
    const [taskId] = await waitFor(
      "the bot to be ready",
      async () => {
        const result = await ask("command", "task.create", { botId, title: "Plan" });
        return result.ok === true ? (result.made as string[]) : undefined;
      },
      saw,
    );
    return { botId: botId!, taskId: taskId! };
  };
  return { ask, task, shell, done, makePip };
}

interface Did {
  did: "started" | "answered" | "stopped" | "ended";
  words: string;
  outcome?: string;
  /** Where the bot works, and whether what it was told as it started names `send_file`. */
  folder?: string;
  toldToSend?: boolean;
  /** Where its program reaches the engine's tools, and with what. */
  tools?: { url: string; bearerToken: string };
}

/** What an engine prints once it has started. */
const started = (engine: ReturnType<typeof start>) =>
  waitFor(
    "the engine to start",
    () => {
      const line = /^\{.*\}$/m.exec(engine.said())?.[0];
      if (line !== undefined) return JSON.parse(line) as { port: number; engineId: string };
      if (engine.code() !== undefined) throw new Error(`The engine ended. ${engine.said()}`);
      return undefined;
    },
    engine.said,
  );

/** The home, and the other computer joined to it over the road. */
async function joined(sides: Sides) {
  const dir = tempDir("two-engines-");
  const atHome = join(dir, "home");
  const away = join(dir, "away");
  const homeRoot = sources(sides.home);
  const awayRoot = sources(sides.there);
  mkdirSync(atHome);
  mkdirSync(away);
  const did = (folder: string): Did[] =>
    readFileSync(join(folder, "journal.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Did);

  // The home answers to the road's address, so the road is there first.
  const way = await road();
  const address = `127.0.0.1:${way.port}`;
  const engine = start(homeRoot, atHome, ["home", join(atHome, "engine"), SECRET, address]);
  /** Read last: the chat, why the bot wasn't placed, and the other computer's programs. */
  const last: { chat?: unknown; placing?: unknown; there: ReturnType<typeof start>[] } = {
    there: [],
  };
  /** What a failed wait shows: what was read last, and what each side did and said. */
  const saw = () => ({
    ...last,
    home: { did: did(atHome), said: engine.said() },
    there: { did: did(away), said: last.there.map((each) => each.said()) },
  });
  const { port, engineId } = await started(engine);
  way.lead(port);
  const me = await owner(port, address, saw);

  /** A `clawtrate-engine work` command of the other side's, run to its end; what it said. */
  const command = async (args: string[], input?: string) => {
    const run = start(awayRoot, away, ["work", ...args], input);
    const code = await waitFor(`"work ${args[0]}" to end`, () => run.code(), run.said);
    if (code !== 0) throw new Error(`"work ${args[0]}" ended with ${code}. ${run.said()}`);
    return run.said().trim();
  };
  await command(["on"]);
  const made = (await me.ask("call", "machine.code.create")).value as { code: string };
  const to = ["--address", `ws://${address}`, "--engine", engineId];
  await command(["join", ...to, "--name", COMPUTER], `${made.code}\n`);
  /** A program of the other computer's that goes on running. */
  const run = (args: string[]) => {
    const program = start(awayRoot, away, args);
    last.there.push(program);
    return program;
  };
  /** The other computer as the home lists it, once it is connected. */
  const connected = () =>
    waitFor(
      `${COMPUTER} to connect to the home`,
      async () => {
        const list = (await me.ask("read", "machines.list")).value as Frame[];
        return list.find((each) => each.connected === true);
      },
      saw,
    );
  const joinFile = join(away, "user", ".clawtrate-work", JOINED_FILE);
  const { token } = JSON.parse(readFileSync(joinFile, "utf8")) as { token: string };
  return {
    ...{ atHome, away, did, way, engineId, me, last, saw, run, connected },
    /** A person at home removes the other computer. */
    async remove() {
      const [machine] = (await me.ask("read", "machines.list")).value as Frame[];
      expect(await me.ask("call", "machine.remove", { machineId: machine!.id })).toMatchObject({
        value: null,
      });
      expect((await me.ask("read", "machines.list")).value).toEqual([]);
    },
    /** The other computer has let go of its join, and what it joined with opens nothing at home. */
    async leftHome() {
      await waitFor("the join to be gone there", () => !existsSync(joinFile) || undefined, saw);
      const socket = new WebSocket(`ws://${address}/ws`);
      onTestFinished(() => socket.terminate());
      const said: Frame[] = [];
      socket.on("message", (data) => said.push(JSON.parse(String(data)) as Frame));
      socket.on("error", () => {});
      socket.on("open", () =>
        socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token })),
      );
      await waitFor("the home to answer what it joined with", () => said[0], saw);
      expect(said[0]!.t).toBe("refused");
    },
  };
}

/** The two sides, joined over the road, with Pip at home and a chat of its own. */
async function pair(sides: Sides = {}) {
  const both = await joined(sides);
  const { atHome, away, did, way, me, last, saw, run, connected } = both;
  const work = run(["work"]);
  const machine = await connected();
  const { botId, taskId } = await me.makePip();
  const { done } = me;
  const look = async () => {
    const shown = await me.task(taskId);
    last.chat = {
      runs: shown.turns.map(({ status, failureMessage }) => ({ status, failureMessage })),
      messages: shown.messages.map(({ role, text }) => ({ role, text })),
      requests: shown.requests.map(({ id, status }) => ({ id, status })),
    };
    return shown;
  };
  return {
    ...{ me, botId, road: way, done, look, remove: both.remove, leftHome: both.leftHome },
    /** Its program stands still and nothing passes, as on a computer asleep. */
    sleep: () => {
      way.silence();
      work.signal("SIGSTOP");
    },
    wake: () => {
      way.open();
      work.signal("SIGCONT");
    },
    /** Asks the home to have the bot work on the other computer. */
    place: async () => {
      const on = { botId, worksOn: machine.id, subscription: "codex" };
      const result = await me.ask("command", "bot.relocate", on);
      last.placing = result.reason;
      return result;
    },
    send: (text: string) => done("message.send", { taskId, text }),
    /** What the bot said in the chat, in order. */
    replies: async () =>
      (await look()).messages.filter(({ role }) => role === "bot").map(({ text }) => text),
    /** The files the bot sent, as the chat shows them, and what it said last. */
    sent: async () => (await look()).messages.flatMap(({ file }) => (file ? [file as Frame] : [])),
    told: async () =>
      (await look()).messages.findLast(({ role, file, line }) => role === "bot" && !file && !line)
        ?.text,
    /** The bytes the home gives of a file in the chat. */
    bytes: async (fileId: unknown) => {
      const read: Buffer[] = [];
      for (let offset = 0, whole = false; !whole; offset += read.at(-1)!.byteLength) {
        const answer = await me.ask("read", "task.file", { taskId, fileId, offset });
        if (answer.value === undefined) throw new Error(`No file came: ${JSON.stringify(answer)}`);
        const piece = answer.value as { bytes: string; done: boolean };
        read.push(Buffer.from(piece.bytes, "base64"));
        whole = piece.done;
      }
      return Buffer.concat(read);
    },
    /** What the home keeps of files. */
    kept: () => listed(join(atHome, "engine", "files")),
    /** What the runs there did, in order. */
    there: () => did(away),
    /** What runs on the home's own agent did. */
    here: () => did(atHome),
    until: <T>(what: string, when: () => Promise<T | undefined> | T | undefined, ms?: number) =>
      waitFor(what, when, saw, ms),
    /** The chat's run `at`, once its status is one of `statuses`. */
    run: (at: number, statuses: string[], ms?: number) =>
      waitFor(
        `run ${at + 1} to be ${statuses.join(" or ")}`,
        async () => {
          const turn = (await look()).turns[at];
          return statuses.includes(String(turn?.status)) ? turn! : undefined;
        },
        saw,
        ms,
      ),
  };
}

type Pair = Awaited<ReturnType<typeof pair>>;

/** The pair with Pip working on the other computer. */
async function placed(sides?: Sides): Promise<Pair> {
  const at = await pair(sides);
  // Refused until the other computer has said what is signed in there.
  await at.until("Pip to be placed on the other computer", async () =>
    (await at.place()).ok === true ? true : undefined,
  );
  return at;
}

const HELLO = "Say hello.";
const HELLO_SAID = "Hello from the agent.";
const NOTE = "Write the note.";
const LONG = "Work until you're stopped.";
const LONG_SAID = "I've started.";

/** The long run, once the chat shows what it says first. */
async function longRun(at: Pair) {
  await at.send(LONG);
  await at.until("the run's first words in the chat", async () =>
    (await at.replies()).includes(LONG_SAID) ? true : undefined,
  );
  return at.run(0, ["running"]);
}

const starts = (at: Pair) =>
  at
    .there()
    .filter(({ did }) => did === "started")
    .map(({ words }) => words);
const endings = (at: Pair, words: string) =>
  at.there().filter((each) => each.did === "ended" && each.words === words);

/** After a cut: a next message runs once, and nothing of the run before it is played again. */
async function goesOn(at: Pair, run = 1) {
  await at.run(run, ["finished"]);
  expect(await at.replies()).toEqual([LONG_SAID, HELLO_SAID]);
  expect(starts(at)).toEqual([LONG, HELLO]);
  expect(endings(at, LONG)).toHaveLength(1);
  expect(at.here()).toEqual([]);
}

const PAIRS: { name: string; sides: Sides }[] = [
  { name: "both on this version", sides: {} },
  { name: `the home on ${NEWEST.tag}`, sides: { home: NEWEST } },
  { name: `the other computer on ${NEWEST.tag}`, sides: { there: NEWEST } },
];

describe.each(PAIRS)("two engines, $name", { timeout: 300_000 }, ({ sides }) => {
  it("#2531: a message at home runs on the other computer, and its reply is in the chat", async () => {
    const at = await placed(sides);
    await at.send(HELLO);
    await at.run(0, ["finished"]);
    expect(await at.replies()).toEqual([HELLO_SAID]);
    expect(starts(at)).toEqual([HELLO]);
    expect(at.here()).toEqual([]);
  });

  it("#2531: an approval answered at home while the run waits reaches the other computer", async () => {
    const at = await placed(sides);
    await at.send(NOTE);
    const request = await at.until("the approval in the chat", async () =>
      (await at.look()).requests.find(({ status }) => status === "open"),
    );
    const turn = await at.run(0, ["running"]);
    expect(at.there().map(({ did }) => did)).toEqual(["started"]);
    const answer = { optionId: "allow" };
    await at.done("request.answer", { turnId: turn.id, requestId: request.id, answer });
    await at.run(0, ["finished"]);
    expect(await at.replies()).toEqual(["The note is written."]);
    expect(at.there()).toMatchObject([
      { did: "started", words: NOTE },
      { did: "answered", words: NOTE, answer },
      { did: "ended", words: NOTE, outcome: "finished" },
    ]);
  });

  it("#2531: a run cut off by a closed connection ends and says so, what it said stays, and a message sent meanwhile runs once", async () => {
    const at = await placed(sides);
    await longRun(at);
    at.road.close();
    const cut = await at.run(0, ["failed", "finished", "stopped"]);
    // The line is the home's: a release's own may not say yet to check first what the bot did.
    const failureMessage = sides.home
      ? expect.stringMatching(
          /^Spare laptop disconnected\. We couldn't confirm how this run ended\./,
        )
      : cutOffLine("Pip", COMPUTER);
    expect(cut).toMatchObject({ status: "failed", failureMessage });
    await at.until("the run to end on the other computer", () => endings(at, LONG)[0]);
    await at.send(HELLO);
    await at.run(1, ["queued"]);
    expect(starts(at)).toEqual([LONG]);
    at.road.open();
    await goesOn(at);
    expect(await at.run(0, ["failed"])).toMatchObject({ failureMessage });
  });

  it("#2531: a Stop pressed while nothing passes ends the run there once the connection is back", async () => {
    const at = await placed(sides);
    const turn = await longRun(at);
    at.road.silence();
    await at.done("turn.stop", { turnId: turn.id });
    expect(await at.run(0, ["running"])).toMatchObject({ id: turn.id });
    expect(at.there().map(({ did }) => did)).toEqual(["started"]);
    at.road.open();
    await at.run(0, ["stopped"]);
    expect(at.there().map(({ did }) => did)).toEqual(["started", "stopped", "ended"]);
    await at.send(HELLO);
    await goesOn(at);
  });
});

describe("two engines, both on this version", { timeout: 300_000 }, () => {
  it("#2531: a Stop pressed while nothing passes, and nothing does again, ends the run at home and on the other computer", async () => {
    const at = await placed();
    const turn = await longRun(at);
    at.road.silence();
    await at.done("turn.stop", { turnId: turn.id });
    const ended = await at.run(0, ["failed", "finished", "stopped"], QUIET_MS);
    // Whichever the home's record has first: its wait for the Stop, or the connection's end.
    expect(ended.status).toBe("failed");
    expect([STOP_UNCONFIRMED, cutOffLine("Pip", COMPUTER)]).toContain(ended.failureMessage);
    await at.until("the run to end there by itself", () => endings(at, LONG)[0], QUIET_MS);
    // It was never told of the Stop.
    expect(at.there().map(({ did }) => did)).toEqual(["started", "ended"]);
    at.road.open();
    await at.send(HELLO);
    await goesOn(at);
  });
});

const ASK_DAY = "Ask which day.";
/** Longer than either side waits to hear from the other. */
const ASLEEP_MS = LINK_QUIET_MS + 5_000;

describe("the other computer asleep for more than a minute", { timeout: 300_000 }, () => {
  it("#2532: a run, an approval and a question open meanwhile end or wait as the home says, and each goes on once after it wakes", async () => {
    const at = await placed();
    const chat = async (words: string) => {
      const [taskId] = await at.done("task.create", { botId: at.botId, title: words });
      await at.done("message.send", { taskId, text: words });
      return {
        shown: () => at.me.task(taskId!),
        send: (text: string) => at.done("message.send", { taskId, text }),
      };
    };
    const open = ({ requests }: { requests: Frame[] }) =>
      requests.some(({ status }) => status === "open") || undefined;
    const run = await chat(LONG);
    const approval = await chat(NOTE);
    const question = await chat(ASK_DAY);
    await at.until("the run's first words", async () =>
      (await run.shown()).messages.some(({ text }) => text === LONG_SAID) ? true : undefined,
    );
    await at.until("the approval", async () => open(await approval.shown()));
    await at.until("the question", async () => open(await question.shown()));

    at.sleep();
    const since = Date.now();
    for (const each of [run, approval, question]) {
      const cut = await at.until(
        "the run to end at home",
        async () => {
          const [turn] = (await each.shown()).turns;
          return turn!.status === "running" ? undefined : turn;
        },
        QUIET_MS,
      );
      expect(cut).toMatchObject({ status: "failed", failureMessage: cutOffLine("Pip", COMPUTER) });
    }
    const asked = await approval.shown();
    expect(asked.requests).toMatchObject([{ status: "closed" }]);
    const allow = {
      ...{ turnId: asked.turns[0]!.id, requestId: asked.requests[0]!.id },
      answer: { optionId: "allow" },
    };
    expect(await at.me.ask("command", "request.answer", allow)).toMatchObject({ ok: false });
    const which = await question.shown();
    expect(which.requests).toMatchObject([{ status: "open" }]);
    await at.done("request.answer", {
      ...{ turnId: which.turns[0]!.id, requestId: which.requests[0]!.id },
      answer: { text: "Friday" },
    });
    await run.send(HELLO);
    expect((await run.shown()).turns).toMatchObject([{ status: "failed" }, { status: "queued" }]);
    expect(at.there().map(({ did }) => did)).toEqual(["started", "started", "started"]);
    await new Promise((resolve) => setTimeout(resolve, since + ASLEEP_MS - Date.now()));

    at.wake();
    for (const each of [run, question]) {
      await at.until("what waited to run", async () =>
        (await each.shown()).turns[1]?.status === "finished" ? true : undefined,
      );
    }
    const said = async (each: typeof run) =>
      (await each.shown()).messages.flatMap(({ role, text }) => (role === "bot" ? [text] : []));
    expect(await said(run)).toEqual([LONG_SAID, HELLO_SAID]);
    expect((await said(question)).at(-1)).toContain("Friday");
    expect((await approval.shown()).turns).toMatchObject([{ status: "failed" }]);
    // There, each run from before ended once, none was answered, and nothing was played again.
    for (const words of [LONG, NOTE, ASK_DAY]) {
      await at.until(`"${words}" to end there`, () => endings(at, words)[0]);
      expect(endings(at, words)).toHaveLength(1);
      expect(starts(at).filter((each) => each === words)).toHaveLength(1);
    }
    expect(at.there().filter(({ did }) => did === "answered")).toEqual([]);
    expect(starts(at)).toHaveLength(5);
    expect(at.here()).toEqual([]);
  });
});

const SEND = "Send the report.";
const REPORT = "report.pdf";
/** The folder the bot works in there, once a run has started. */
const folderOf = (at: Pair) => at.there()[0]!.folder!;

/** The run is on, and the road is silent with the second part of the file half way home. */
async function halfSent(at: Pair) {
  // A part is a third larger on the road, as text.
  at.road.silenceAfter(CARRY_PART_BYTES * 1.8);
  await at.send(SEND);
  await at.until("half of the file to pass", () => at.road.silent() || undefined);
  await at.run(0, ["running"]);
  expect(await at.sent()).toEqual([]);
}

/** The file came whole: one in the chat, the same as on the other computer, and nothing beside it. */
async function cameWhole(at: Pair) {
  const there = readFileSync(join(folderOf(at), REPORT));
  const files = await at.sent();
  expect(files).toMatchObject([{ name: REPORT, size: there.byteLength }]);
  expect((await at.bytes(files[0]!.id)).equals(there)).toBe(true);
  expect(await at.told()).toContain(`Sent ${REPORT}`);
  // Kept where the tests below look for what is left of one that didn't come.
  expect(at.kept()).toHaveLength(1);
  nothingHalfThere(at);
}

/** The other computer has the bot's own file, and nothing of one on its way. */
function nothingHalfThere(at: Pair) {
  const folder = folderOf(at);
  expect(listed(folder)).toEqual([REPORT]);
  expect(listed(join(folder, "../../..", INCOMING_FOLDER))).toEqual([]);
}

describe("a file a bot on the other computer sends", { timeout: 300_000 }, () => {
  it("#2531: it comes whole into the chat at home", async () => {
    const at = await placed();
    await at.send(SEND);
    await at.run(0, ["finished"]);
    await cameWhole(at);
    expect(at.there()[0]).toMatchObject({ words: SEND, toldToSend: true });
  });

  it("#2531: one that changes while it is sent doesn't come, the bot is told, and the new one comes whole when it is sent again", async () => {
    const at = await placed();
    await halfSent(at);
    const path = join(folderOf(at), REPORT);
    writeFileSync(path, randomBytes(readFileSync(path).byteLength));
    at.road.open();
    await at.run(0, ["finished"]);
    expect(await at.told()).toBe(
      `${REPORT} changed or was moved before all of it was sent. Nothing was sent.`,
    );
    expect(await at.sent()).toEqual([]);
    expect(at.kept()).toEqual([]);
    nothingHalfThere(at);

    await at.send(SEND);
    await at.run(1, ["finished"]);
    await cameWhole(at);
  });

  it("#2531: a connection closed half way ends the run, nothing half sent stays on either computer, and the file comes whole once it is back", async () => {
    const at = await placed();
    await halfSent(at);
    at.road.close();
    expect(await at.run(0, ["failed", "finished", "stopped"])).toMatchObject({
      status: "failed",
      failureMessage: cutOffLine("Pip", COMPUTER),
    });
    await at.until("the run to end on the other computer", () => endings(at, SEND)[0]);
    expect(await at.sent()).toEqual([]);
    expect(at.kept()).toEqual([]);
    nothingHalfThere(at);

    at.road.open();
    await at.send(SEND);
    await at.run(1, ["finished"]);
    await cameWhole(at);
    expect(starts(at)).toEqual([SEND, SEND]);
  });

  it.each<[string, Sides]>([
    ["at home", { home: BEFORE_FILES }],
    ["on the other computer", { there: BEFORE_FILES }],
  ])(
    `#2531: with ${BEFORE_FILES.tag}, from before this, %s, the bot isn't given send_file nor told of it, and nothing comes`,
    async (_where, sides) => {
      const at = await placed(sides);
      await at.send(SEND);
      await at.run(0, ["finished"]);
      expect(at.there()[0]).toMatchObject({ words: SEND, toldToSend: false });
      // It tries all the same.
      expect(await at.told()).toContain("send_file not found");
      expect(await at.sent()).toEqual([]);
      expect(at.kept()).toEqual([]);
      nothingHalfThere(at);
    },
  );
});

describe(
  `two engines, one on ${BEFORE.tag}, from before runs on another computer`,
  {
    timeout: 300_000,
  },
  () => {
    it("#2531: the home says why Pip stays where it was, and Pip goes on working at home", async () => {
      const at = await pair({ there: BEFORE });
      expect(await at.place()).toMatchObject({
        ok: false,
        reason: notConnectedLine(COMPUTER, "Pip"),
      });
      await at.send(HELLO);
      await at.run(0, ["finished"]);
      expect(await at.replies()).toEqual([HELLO_SAID]);
      expect(at.here().map(({ did }) => did)).toEqual(["started", "ended"]);
      expect(at.there()).toEqual([]);
    });
  },
);

/** What a program on the other computer gets from the engine's tools, as the bot's own reaches them. */
const toolsAnswer = ({ url, bearerToken }: NonNullable<Did["tools"]>): Promise<number | "none"> =>
  fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearerToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }).then(
    ({ status }) => status,
    () => "none",
  );

describe("the other computer removed at home", { timeout: 300_000 }, () => {
  it("#2531: during a run, with nothing passing, the run ends at home at once, and no program there reaches the home again", async () => {
    const at = await placed();
    await longRun(at);
    const tools = at.there()[0]!.tools!;
    expect(await toolsAnswer(tools)).toBe(200);
    at.road.silence();
    const asked = toolsAnswer(tools);
    await at.remove();
    expect(await at.run(0, ["failed", "finished", "stopped"])).toMatchObject({
      status: "failed",
      // Its name went with it.
      failureMessage: cutOffLine("Pip"),
    });
    at.road.open();
    await at.until("the run to end there", () => endings(at, LONG)[0]);
    await at.leftHome();
    expect(await asked).not.toBe(200);
    expect(await toolsAnswer(tools)).toBe("none");
    expect(starts(at)).toEqual([LONG]);
    expect(at.here()).toEqual([]);
  });

  it("#2531: while a bot there sends a file, nothing of the file stays at home or on its way there", async () => {
    const at = await placed();
    await halfSent(at);
    await at.remove();
    await at.run(0, ["failed"]);
    expect(at.kept()).toEqual([]);
    at.road.open();
    await at.until("the run to end there", () => endings(at, SEND)[0]);
    await at.leftHome();
    expect(await at.sent()).toEqual([]);
    expect(at.kept()).toEqual([]);
    nothingHalfThere(at);
  });

  it("#2531: while its own engine moves a bot, the bot stays there whole and works, and the one at home starts nothing", async () => {
    const at = await withOwnEngine();
    const own = await at.startOwn();
    const from = await at.pip(own);
    const large = join(at.folder, "bots", from, "memory", "large.md");
    mkdirSync(dirname(large), { recursive: true });
    writeFileSync(large, "a".repeat(900_000));
    at.way.silenceAfter(600_000);
    await at.move(own, from);
    await waitFor("half of the bot to pass", () => at.way.silent() || undefined, at.saw);
    await at.remove();
    at.way.open();
    expect(await at.ended(own)).toMatchObject({ state: "stopped", moved: 0 });
    await at.leftHome();

    const pip = (await own.me.shell()).bots.find(({ id }) => id === from);
    expect(pip).toMatchObject({ status: "ready" });
    expect(readFileSync(join(at.folder, "bots", from, "notes.txt"), "utf8")).toBe("Draft.");
    expect(readFileSync(large, "utf8")).toHaveLength(900_000);
    const [taskId] = await own.me.done("task.create", { botId: from, title: "Next", text: HELLO });
    await waitFor(
      "Pip to work on its own engine",
      async () => (await own.me.task(taskId!)).turns.find(({ status }) => status === "finished"),
      at.saw,
    );
    const [landing] = await at.pips();
    expect(
      await at.me.ask("command", "task.create", { botId: landing!.id, title: "Next", text: HELLO }),
    ).toMatchObject({ ok: false });
    expect(at.did(at.atHome)).toEqual([]);
  });
});

/** The other computer with an engine of its own, which keeps Pip and moves Pip home. */
async function withOwnEngine(sides: Sides = {}) {
  const at = await joined(sides);
  const { away, me, saw, engineId } = at;
  const folder = join(away, "engine");
  const startOwn = async (...more: string[]) => {
    const program = at.run(["own", folder, SECRET, ...more]);
    const { port } = await started(program);
    return { program, me: await owner(port, `127.0.0.1:${port}`, saw) };
  };
  type Own = Awaited<ReturnType<typeof startOwn>>;
  const pips = async () => (await me.shell()).bots.filter(({ name }) => name === "Pip");
  return {
    ...{ ...at, folder, startOwn, pips },
    /** Pip there, with a chat, a memory, a routine and a file of its own. */
    async pip(own: Own) {
      const { botId, taskId } = await own.me.makePip();
      await own.me.done("message.send", { taskId, text: HELLO });
      await waitFor(
        "Pip's reply on its own engine",
        async () => (await own.me.task(taskId)).turns.find(({ status }) => status === "finished"),
        saw,
      );
      const name = "MEMORY.md";
      const { hash } = (await own.me.ask("read", "bot.file", { botId, name })).value as Frame;
      await own.me.ask("call", "bot.file.write", { botId, name, text: MEMORY, hash });
      const schedule = { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" };
      await own.me.done("checkin.create", { botId, name: "Morning", text: HELLO, schedule });
      writeFileSync(join(folder, "bots", botId, "notes.txt"), "Draft.");
      mkdirSync(join(folder, "bots", botId, "memory"), { recursive: true });
      writeFileSync(join(folder, "bots", botId, "memory", "2026-12-24.md"), DATED);
      return botId;
    },
    /** Asks its engine to move Pip, and has the home allow it. */
    async move(own: Own, botId: string) {
      const asked = await own.me.ask("call", "bots.move", { botIds: [botId] });
      expect(asked.value).toMatchObject({ moveId: expect.any(String) });
      const { id: machineId } = await at.connected();
      await waitFor(
        "the home to allow the move",
        async () => {
          const answer = await me.ask("call", "machine.move.allow", { machineId, bots: 1 });
          return "value" in answer ? true : undefined;
        },
        saw,
      );
    },
    /** How the move ended, as its engine shows it. */
    ended: (own: Own) =>
      waitFor(
        "the move to end",
        async () => {
          const move = (await own.me.shell()).work?.move;
          return move === undefined || move.state === "moving" ? undefined : move;
        },
        saw,
      ),
    /** Where the other computer keeps a bot of the home's. */
    placeOf: (botId: unknown) =>
      join(away, "user", ".clawtrate-work", "bots", engineId, String(botId)),
  };
}

const MEMORY = "The launch is on Friday.";
const DATED = "The tide turns at noon.";
const READ_NOTE = "Read your note.";

/**
 * Pip lives at home, whole and once, and works on the other computer, where it opens its dated
 * note.
 */
async function movedHome(at: Awaited<ReturnType<typeof withOwnEngine>>, from: string) {
  const { me, saw } = at;
  // One deleted there is still listed, as deleted.
  const [pip, ...others] = (await at.pips()).filter(({ status }) => status !== "removed");
  expect(others).toEqual([]);
  expect(pip).toMatchObject({ status: "ready", subscription: "codex" });
  const botId = pip!.id;
  expect((await me.ask("read", "bot.file", { botId, name: "MEMORY.md" })).value).toMatchObject({
    text: MEMORY,
  });
  expect((await me.ask("read", "checkins.list", { botId })).value).toMatchObject({
    checkIns: [{ name: "Morning", enabled: true }],
  });
  const place = at.placeOf(botId);
  expect(readFileSync(join(place, "notes.txt"), "utf8")).toBe("Draft.");
  expect(existsSync(join(at.folder, "bots", from))).toBe(false);

  const plans = (await me.shell()).tasks.filter(
    (task) => task.botId === botId && task.title === "Plan",
  );
  expect(plans).toHaveLength(1);
  const taskId = String(plans[0]!.id);
  at.run(["work"]);
  await at.connected();
  await me.done("message.send", { taskId, text: READ_NOTE });
  const chat = await waitFor(
    "Pip's reply at home",
    async () => {
      const shown = await me.task(taskId);
      return shown.messages.filter(({ role }) => role === "bot").length > 1 ? shown : undefined;
    },
    saw,
  );
  expect(chat.messages.map(({ role, text }) => [role, text])).toEqual([
    ["person", HELLO],
    ["bot", HELLO_SAID],
    ["person", READ_NOTE],
    ["bot", DATED],
  ]);
  const folders = at.did(at.away).flatMap(({ did, folder }) => (did === "started" ? [folder] : []));
  expect(folders).toEqual([join(at.folder, "bots", from), place]);
  expect(at.did(at.atHome)).toEqual([]);
}

describe("a bot moved from the other computer's own engine", { timeout: 300_000 }, () => {
  it("#2531: it lives at home with its chat, memory and routine, and works on the other computer in its own folder", async () => {
    const at = await withOwnEngine();
    const own = await at.startOwn();
    const from = await at.pip(own);
    await at.move(own, from);
    expect(await at.ended(own)).toMatchObject({ state: "moved", moved: 1 });
    await movedHome(at, from);
  });

  it(`#2531: it does so too with ${NEWEST.tag} on the home`, async () => {
    const at = await withOwnEngine({ home: NEWEST });
    const own = await at.startOwn();
    const from = await at.pip(own);
    await at.move(own, from);
    expect(await at.ended(own)).toMatchObject({ state: "moved", moved: 1 });
    await movedHome(at, from);
  });

  it(`#5510: with ${BEFORE_FILES.tag} on the other computer, which doesn't say all that limits it, it stays there whole, and that computer is told to update`, async () => {
    const at = await withOwnEngine({ there: BEFORE_FILES });
    const own = await at.startOwn();
    const from = await at.pip(own);
    await at.move(own, from);
    expect(await at.ended(own)).toMatchObject({
      ...{ state: "stopped", moved: 0 },
      reason: updateFirst(COMPUTER),
    });
    expect((await own.me.shell()).bots.find(({ id }) => id === from)).toMatchObject({
      status: "ready",
    });
    expect(readFileSync(join(at.folder, "bots", from, "notes.txt"), "utf8")).toBe("Draft.");
    expect(await at.pips()).toEqual([]);
  });

  it.each(["kept", "deleted", "deleted for good"])(
    "#2531: after a crash before the drop is recorded, the move finishes once the unfinished copy is removed (initially %s)",
    async (first) => {
      const at = await withOwnEngine();
      const killed = await at.startOwn("ends-at-drop");
      const from = await at.pip(killed);
      await at.move(killed, from);
      await waitFor(
        "the engine to be killed",
        () => killed.program.code() === null || undefined,
        at.saw,
      );
      const [landing] = await at.pips();
      const botId = landing!.id;
      expect(readFileSync(join(at.placeOf(botId), "notes.txt"), "utf8")).toBe("Draft.");
      expect(existsSync(join(at.folder, "bots", from))).toBe(false);
      // The folder moved, but the source never recorded the drop. A retry brings it back
      // and leaves the unfinished copy alone until the person removes it (#7260).
      const own = await at.startOwn();
      if (first === "kept") {
        await at.move(own, from);
        expect(await at.ended(own)).toMatchObject({
          state: "stopped",
          moved: 0,
          reason: expect.stringContaining("An unfinished copy of Pip"),
        });
        expect(readFileSync(join(at.folder, "bots", from, "notes.txt"), "utf8")).toBe("Draft.");
        expect(await at.pips()).toMatchObject([{ id: botId, status: "ready" }]);
      }
      await at.me.done("bot.remove", { botId });
      await waitFor(
        "Pip to be deleted at home",
        async () => (await at.pips()).every(({ status }) => status === "removed") || undefined,
        at.saw,
      );
      if (first === "deleted for good") {
        await at.me.done("bot.purge", { botId });
        await waitFor(
          "Pip to be gone at home",
          async () => (await at.pips()).length === 0 || undefined,
          at.saw,
        );
      }

      await at.move(own, from);
      expect(await at.ended(own)).toMatchObject({ state: "moved", moved: 1 });
      await movedHome(at, from);
    },
  );
});
