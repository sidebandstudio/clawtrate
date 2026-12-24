// Two engines on one computer, each a program of its own with its own home and user folder: the
// home keeps the bot, and `clawtrate-engine work` runs its runs on the scripted agent. They reach
// each other over one road, which a test closes or silences and opens again (two-engines-road.ts).
// Each check is this checkout on both sides, or a release pinned in two-engines.json on one. The
// release from before runs on another computer is checked as the other computer only.
//
// It covers what the home's record and the other side's own journal say of each run. It doesn't
// cover a real network, a Mac going to sleep, two operating systems, two clocks, or the encrypted
// connection on a local network.
//
// Not part of `pnpm test`: it needs the releases' sources prepared first, which needs the network,
// and it waits out the engines' own time limits. `.github/workflows/two-engines.yml` runs it. Here:
//   bash packages/engine/test/older-clients-prepare.sh /tmp/two-engines "" packages/engine/test/two-engines.json
//   CLAWTRATE_TWO_ENGINES=/tmp/two-engines pnpm test:two-engines
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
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
import { cutOffLine } from "../src/remote.ts";
import { STOP_UNCONFIRMED } from "../src/turns/runner.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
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
/** The newest release, and the last from before a bot's runs could go to another computer. */
const [NEWEST, BEFORE] = JSON.parse(
  readFileSync(new URL("./two-engines.json", import.meta.url), "utf8"),
) as [Release, Release];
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
    const late = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await ended;
    clearTimeout(late);
  });
  return { said: () => said, code: () => code };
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
  return { ask, task };
}

interface Did {
  did: "started" | "answered" | "stopped" | "ended";
  words: string;
  outcome?: string;
}

/** The two sides, joined over the road, with Pip at home and a chat of its own. */
async function pair(sides: Sides = {}) {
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
  let work: ReturnType<typeof start> | undefined;
  let chat: unknown;
  let placing: unknown;
  /** What a failed wait shows: the chat as last read, and what each side did and said. */
  const saw = () => ({
    ...(placing !== undefined && { placing }),
    chat,
    home: { did: did(atHome), said: engine.said() },
    there: { did: did(away), said: work?.said() },
  });
  const { port, engineId } = await waitFor(
    "the home to start",
    () => {
      const line = /^\{.*\}$/m.exec(engine.said())?.[0];
      if (line !== undefined) return JSON.parse(line) as { port: number; engineId: string };
      if (engine.code() !== undefined) throw new Error(`The home ended. ${engine.said()}`);
      return undefined;
    },
    () => engine.said(),
  );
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
  work = start(awayRoot, away, ["work"]);
  const machine = await waitFor(
    `${COMPUTER} to connect to the home`,
    async () => {
      const list = (await me.ask("read", "machines.list")).value as Frame[];
      return list.find((each) => each.connected === true);
    },
    saw,
  );

  const done = async (kind: string, payload: Frame) => {
    const result = await me.ask("command", kind, payload);
    if (result.ok !== true) throw new Error(`The home refused ${kind}: ${result.reason}`);
    return result.made as string[];
  };
  const [botId] = await done("bot.create", { name: "Pip", job: "Helps.", agent: "codex" });
  const [taskId] = await waitFor(
    "the bot to be ready",
    async () => {
      const result = await me.ask("command", "task.create", { botId, title: "Plan" });
      return result.ok === true ? (result.made as string[]) : undefined;
    },
    saw,
  );
  const look = async () => {
    const shown = await me.task(taskId!);
    chat = {
      runs: shown.turns.map(({ status, failureMessage }) => ({ status, failureMessage })),
      messages: shown.messages.map(({ role, text }) => ({ role, text })),
      requests: shown.requests.map(({ id, status }) => ({ id, status })),
    };
    return shown;
  };
  return {
    ...{ road: way, done, look },
    /** Asks the home to have the bot work on the other computer. */
    place: async () => {
      const on = { botId, worksOn: machine.id, subscription: "codex" };
      const result = await me.ask("command", "bot.relocate", on);
      placing = result.reason;
      return result;
    },
    send: (text: string) => done("message.send", { taskId, text }),
    /** What the bot said in the chat, in order. */
    replies: async () =>
      (await look()).messages.filter(({ role }) => role === "bot").map(({ text }) => text),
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
    expect(cut).toMatchObject({ status: "failed", failureMessage: cutOffLine(COMPUTER) });
    await at.until("the run to end on the other computer", () => endings(at, LONG)[0]);
    await at.send(HELLO);
    await at.run(1, ["queued"]);
    expect(starts(at)).toEqual([LONG]);
    at.road.open();
    await goesOn(at);
    expect(await at.run(0, ["failed"])).toMatchObject({
      failureMessage: cutOffLine(COMPUTER),
    });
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
    expect([STOP_UNCONFIRMED, cutOffLine(COMPUTER)]).toContain(ended.failureMessage);
    await at.until("the run to end there by itself", () => endings(at, LONG)[0], QUIET_MS);
    // It was never told of the Stop.
    expect(at.there().map(({ did }) => did)).toEqual(["started", "ended"]);
    at.road.open();
    await at.send(HELLO);
    await goesOn(at);
  });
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
