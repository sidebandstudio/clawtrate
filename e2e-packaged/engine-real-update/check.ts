// The engine's real update check (docs/development/releases.md, "Check that the engine updates
// itself from the app"). Run only on a disposable Mac, such as a GitHub-hosted runner: it installs
// a released engine as this user's launchd service (`dev.clawtrate.engine`) in `~/.clawtrate-engine`,
// lets it replace itself, and removes it at the end.
//
//   node e2e-packaged/engine-real-update/check.ts --previous <version> --candidate <version>
//     --round idle|busy --out <dir> [--stand-in]
//
// A round installs `previous`'s engine from its release, pairs a device session with it, makes a
// bot and a task, and updates it through the two calls a paired app uses, `engine.update.check` and
// `engine.update`: `idle` with nothing running; `busy` with a turn running on a stand-in agent
// (fake-codex.mjs), where `engine.update` must first refuse `turns-running` (the app's "Update when
// it finishes / Update now") and then go with `now`. It watches the service the whole time, then
// reconnects with the same session and reads the bot, the task and its runs back.
//
// It writes <out>/<round>.json. Its `verdict` is `passed` when the engine came back on `candidate`
// with its record readable and its service never unloaded; `skipped` when `previous`'s engine has
// the two calls switched off (it answers them as calls it has never heard of), as the release
// before the first one with them on does; `inconclusive` when the feed offered a newer release than
// `candidate`; and `failed` otherwise. With `--stand-in`, an engine with the calls off is updated by
// the very commands the calls run, `clawtrate-engine update [--check] --json`, in a session of
// their own: for checking this workflow against releases from before the calls were on.
// It exits 1 only for `failed`.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { endedWithout, saidEnd, tornFeed, type EndedWithout } from "./last-update.ts";

const { values } = parseArgs({
  options: {
    previous: { type: "string" },
    candidate: { type: "string" },
    round: { type: "string" },
    out: { type: "string" },
    "stand-in": { type: "boolean", default: false },
  },
});
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const round = values.round as "idle" | "busy";
if (
  !values.previous ||
  !values.candidate ||
  !values.out ||
  !VERSION.test(values.previous) ||
  !VERSION.test(values.candidate)
) {
  throw new Error("--previous and --candidate (versions) and --out are required");
}
const previous: string = values.previous;
const candidate: string = values.candidate;
const out: string = values.out;
if (round !== "idle" && round !== "busy") throw new Error("--round is idle or busy");
const standIn = values["stand-in"] === true;
mkdirSync(out, { recursive: true });

const REPO = process.env.GITHUB_REPOSITORY ?? "sidebandstudio/clawtrate";
const HOME = join(homedir(), ".clawtrate-engine");
const ROOT = join(HOME, "program");
const BIN = join(homedir(), ".local", "bin", "clawtrate-engine");
const TARGET = `darwin-${process.arch === "arm64" ? "arm64" : "x64"}`;
const LABEL = `gui/${process.getuid?.() ?? 0}/dev.clawtrate.engine`;
/** How long the engine has to come back on the candidate once the update started. */
const BACK_WITHIN_MS = 10 * 60_000;
/** How long the feed has to offer the candidate, a release just published reaching it late. */
const OFFERED_WITHIN_MS = 20 * 60_000;
/**
 * How long the feed and its signature, two files, may come from two releases once a new one is
 * offered: the site's cache keeps each up to ten minutes.
 */
const TOGETHER_WITHIN_MS = 12 * 60_000;

type Verdict = "passed" | "failed" | "skipped" | "inconclusive";
const result: Record<string, unknown> & { steps: string[] } = {
  previous,
  candidate,
  round,
  standIn,
  startedAt: new Date().toISOString(),
  steps: [],
};
const save = () =>
  writeFileSync(join(out, `${round}.json`), JSON.stringify(result, null, 2) + "\n");
const log = (line: string) => {
  console.log(`[${new Date().toISOString()}] ${line}`);
  result.steps.push(line);
  save();
};
const finish = (verdict: Verdict, why: string): never => {
  result.verdict = verdict;
  result.why = why;
  result.endedAt = new Date().toISOString();
  log(`${verdict}: ${why}`);
  if (verdict === "skipped") console.log(`::notice::Engine real update (${round}) skipped: ${why}`);
  if (verdict === "inconclusive") console.log(`::warning::Engine real update (${round}): ${why}`);
  process.exit(verdict === "failed" ? 1 : 0);
};

/** `clawtrate-engine <args>`, its status, output and error. */
function engine(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const ran = spawnSync(BIN, args, { encoding: "utf8", env });
  return { code: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

/** What `status --json` says: running and on which version, or nothing. */
function status(): { running: boolean; version?: string | undefined; port?: number | undefined } {
  const ran = engine(["status", "--json"]);
  try {
    const said = JSON.parse(ran.stdout) as { running?: boolean; version?: string; port?: number };
    return { running: said.running === true, version: said.version, port: said.port };
  } catch {
    return { running: false };
  }
}

const loaded = (): boolean => spawnSync("launchctl", ["print", LABEL]).status === 0;

async function until<T>(what: string, ms: number, look: () => T | undefined): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found !== undefined) return found;
    if (Date.now() > end) finish("failed", `${what} did not happen within ${ms / 1000} s`);
    await sleep(500);
  }
}

/** `previous`'s engine, from its release, where the engine's installer puts it, as a service. */
async function install(): Promise<void> {
  if (existsSync(HOME) || loaded()) finish("failed", "an engine is already installed here");
  const base = `https://github.com/${REPO}/releases/download/v${previous}`;
  const file = `clawtrate-engine-${previous}-${TARGET}.tar.gz`;
  const work = mkdtempSync(join(tmpdir(), "engine-real-update-"));
  const fetched = async (name: string) => {
    const response = await fetch(`${base}/${name}`);
    if (!response.ok) finish("failed", `${name} of v${previous}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const archive = await fetched(file);
  const sums = (await fetched("engine-SHA256SUMS")).toString("utf8");
  const sum = createHash("sha256").update(archive).digest("hex");
  if (!sums.split("\n").some((line) => line.trim() === `${sum}  ${file}`)) {
    finish("failed", `${file} is not the one engine-SHA256SUMS names`);
  }
  writeFileSync(join(work, file), archive);
  execFileSync("tar", ["-xzf", join(work, file), "-C", work]);
  mkdirSync(ROOT, { recursive: true });
  renameSync(join(work, `clawtrate-engine-${previous}-${TARGET}`), join(ROOT, previous));
  symlinkSync(previous, join(ROOT, "current"));
  mkdirSync(join(homedir(), ".local", "bin"), { recursive: true });
  rmSync(BIN, { force: true });
  symlinkSync(join(ROOT, "current", "bin", "clawtrate-engine"), BIN);
  // The stand-in agent, first on the service's path: the only `codex` its engine finds.
  const bin = join(work, "bin");
  mkdirSync(bin);
  const fake = new URL("./fake-codex.mjs", import.meta.url).pathname;
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const installed = engine(["service", "install"], {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
  });
  log(`service install: exit ${installed.code}\n${installed.stdout}${installed.stderr}`);
  if (installed.code !== 0) finish("failed", "the previous engine's service did not install");
  await until("the previous engine running", 120_000, () => {
    const now = status();
    return now.running && now.version === previous ? now : undefined;
  });
  log(`v${previous}'s engine runs as ${LABEL}`);
}

type Frame = Record<string, unknown>;

/** A device session on the engine's socket, frames kept in order. */
async function session(port: number, hello: Frame) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const queue: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  socket.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as Frame;
    const waiter = waiting.shift();
    if (waiter) waiter(frame);
    else queue.push(frame);
  });
  const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The socket did not open.")), {
      once: true,
    });
  });
  const next = (): Promise<Frame> =>
    queue.length > 0
      ? Promise.resolve(queue.shift()!)
      : new Promise((resolve) => waiting.push(resolve));
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const frame = await next();
      if (match(frame)) return frame;
    }
  };
  socket.send(JSON.stringify({ t: "hello", protocol: 1, ...hello }));
  const welcome = await until((frame) => frame.t === "welcome" || frame.t === "error");
  if (welcome.t !== "welcome")
    finish("failed", `the engine refused the session: ${JSON.stringify(welcome)}`);
  let ids = 0;
  const send = (frame: Frame) => socket.send(JSON.stringify(frame));
  return {
    welcome,
    closed,
    send,
    until,
    async command(kind: string, payload: Frame): Promise<Frame> {
      const id = `c-${++ids}`;
      send({ t: "command", id, kind, payload });
      const answer = await until((frame) => frame.t === "result" && frame.id === id);
      if (answer.ok !== true) finish("failed", `${kind} was refused: ${JSON.stringify(answer)}`);
      return answer;
    },
    async call(kind: string, payload: Frame): Promise<Frame> {
      const id = `a-${++ids}`;
      send({ t: "call", id, kind, payload });
      return until((frame) => frame.t === "answer" && frame.id === id);
    },
    close: () => socket.close(),
  };
}
type Session = Awaited<ReturnType<typeof session>>;

/** What the calls answer, or, standing in for calls an engine doesn't have, what the command prints. */
function standInOutcome(printed: string): Frame {
  const said = JSON.parse(printed.trim().split("\n").at(-1) ?? "{}") as Frame;
  if (typeof said.available === "string") return { result: "available", newest: said.available };
  if (said.updated === false) return { result: "current", current: said.current };
  return { result: "failed", reason: String(said.refused ?? "failed") };
}

/**
 * The update's offer, once the feed offers one: `engine.update.check`, as the app's check; and
 * whether the engine has the calls, or the commands stood in for them.
 */
async function offer(device: Session): Promise<{ outcome: Frame; called: boolean }> {
  const end = Date.now() + OFFERED_WITHIN_MS;
  for (;;) {
    const answered = await device.call("engine.update.check", {});
    let outcome: Frame;
    const called = !(answered.ok === false && answered.reason === "unknown call");
    if (!called) {
      if (!standIn) {
        finish(
          "skipped",
          `v${previous}'s engine has the in-app update switched off: it answers the button's calls as calls it has never heard of, so there is no switched-on release before v${candidate} to update from`,
        );
      }
      outcome = standInOutcome(engine(["update", "--check", "--json"]).stdout);
      log(`stand-in check: ${JSON.stringify(outcome)}`);
    } else {
      outcome = answered.value as Frame;
      log(`engine.update.check: ${JSON.stringify(outcome)}`);
    }
    if (outcome.result === "available" && outcome.newest === candidate) return { outcome, called };
    if (outcome.result === "available") {
      finish("inconclusive", `the feed offered v${String(outcome.newest)}, not v${candidate}`);
    }
    if (Date.now() > end) {
      finish(
        "failed",
        `the feed did not offer v${candidate} within ${OFFERED_WITHIN_MS / 60_000} minutes`,
      );
    }
    await sleep(15_000);
  }
}

/** How the stand-in's update program ended: its exit code and what it printed last. */
interface StandInEnd {
  code: number | null;
  said: Frame;
}

/**
 * Starts the update as `engine.update` does, `now` or not; the engine's restart ends the call.
 * Standing in, the very command the call runs, in a session of its own, its output to a file: gives
 * how it ended, once it has.
 */
function update(device: Session, now: boolean, called: boolean): Promise<StandInEnd> | undefined {
  if (called) {
    device.send({ t: "call", id: "update", kind: "engine.update", payload: now ? { now } : {} });
    log(`engine.update ${now ? "{ now: true }" : "{}"} sent`);
    return undefined;
  }
  const path = join(out, `${round}-update.out`);
  const output = openSync(path, "w");
  const child = spawn(BIN, ["update", "--home", HOME, "--json"], {
    detached: true,
    stdio: ["ignore", output, output],
  });
  log("stand-in: `clawtrate-engine update --json` started");
  return new Promise((resolve) => {
    child.once("exit", (code) => {
      let said: Frame = {};
      try {
        said = JSON.parse(readFileSync(path, "utf8").trim().split("\n").at(-1) ?? "{}") as Frame;
      } catch {
        // Said nothing a program reads.
      }
      resolve({ code, said });
    });
  });
}

/** Whether the updater is done: its lock let go, and no switch of it left in the home. */
const updaterDone = (): boolean =>
  !existsSync(join(ROOT, ".update.lock")) &&
  !existsSync(join(HOME, "update-switch.json")) &&
  !existsSync(join(HOME, "update-back.json"));

/** An update never unloads the service, however it ends. */
function leftLoaded(unloaded: number): void {
  if (unloaded > 0)
    finish("failed", `the service was unloaded at ${unloaded} looks: the engine was left down`);
}

/** The updater's own note of its last run; undefined where there is none. */
function leftOf(): string | undefined {
  try {
    return readFileSync(join(ROOT, "last-update.json"), "utf8").trim();
  } catch {
    return undefined;
  }
}

/**
 * Watches the service from the update's start until the updater is done (it can still send the
 * engine back while it watches the new version), standing in until its program has ended too:
 * whether the service was ever unloaded, the longest stretch with no engine running, and when the
 * new version first ran. Then the engine must run on the candidate. Gives how the updater ended
 * instead, as soon as it has, when it ended without the new version in place. `asked`: when the
 * update was asked for.
 */
async function watch(
  ended: Promise<StandInEnd> | undefined,
  asked: number,
): Promise<EndedWithout | undefined> {
  const started = Date.now();
  let down: number | undefined;
  let longest = 0;
  let unloaded = 0;
  let firstRan: number | undefined;
  // The updater starts a moment after the call: done only once it was seen at work.
  let seenAtWork = false;
  let standInEnd: StandInEnd | undefined;
  void ended?.then((end) => (standInEnd = end));
  const seconds = (at: number) => Math.round((at - started) / 100) / 10;
  for (;;) {
    if (!loaded()) unloaded += 1;
    const now = status();
    const t = Date.now();
    if (!now.running) down ??= t;
    else if (down !== undefined) {
      longest = Math.max(longest, t - down);
      down = undefined;
    }
    if (now.running && now.version === candidate && firstRan === undefined) {
      firstRan = t;
      log(`v${candidate}'s engine first runs ${seconds(t)} s after the update started`);
    }
    result.downtime = { longestMs: longest, unloadedLooks: unloaded };
    const done = updaterDone();
    seenAtWork ||= !done;
    const left = leftOf();
    if (left !== undefined) result.lastUpdate = left;
    const without = endedWithout(left, asked);
    if (done && without !== undefined) {
      leftLoaded(unloaded);
      return without;
    }
    if (
      done &&
      seenAtWork &&
      firstRan !== undefined &&
      (ended === undefined || standInEnd !== undefined)
    ) {
      result.timings = {
        updateStartedAt: new Date(started).toISOString(),
        firstRanAfterS: seconds(firstRan),
        updaterDoneAfterS: seconds(t),
      };
      log(`the updater is done ${seconds(t)} s after the update started`);
      break;
    }
    if (t - started > BACK_WITHIN_MS) {
      finish(
        "failed",
        `the updater was not done ${BACK_WITHIN_MS / 60_000} minutes on (${JSON.stringify(now)})`,
      );
    }
    await sleep(250);
  }
  leftLoaded(unloaded);
  if (standInEnd !== undefined) {
    log(
      `stand-in: the update program ended ${standInEnd.code}: ${JSON.stringify(standInEnd.said)}`,
    );
    if (
      standInEnd.code !== 0 ||
      standInEnd.said.updated !== true ||
      standInEnd.said.to !== candidate
    ) {
      finish("failed", `the update program did not end updated to v${candidate}`);
    }
  }
  const now = status();
  if (!now.running || now.version !== candidate) {
    finish("failed", `once the updater was done, the engine is ${JSON.stringify(now)}`);
  }
  return undefined;
}

await install();
const paired = engine(["pair", "--here", "--json"]);
const code = JSON.parse(paired.stdout) as { code: string; port: number };
const device = await session(code.port, { pair: { code: code.code, name: "Real update check" } });
const token = (device.welcome.device as { token: string }).token;
device.send({ t: "follow", stream: "shell" });
const made = await device.command("bot.create", {
  name: "Ada",
  job: "Helps.",
  agent: "codex",
  // The stand-in agent can't ask before changes.
  permissions: "full",
});
const botId = (made.made as string[])[0]!;
await device.until(
  (frame) =>
    frame.t === "shell" &&
    (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
);
const task = await device.command("task.create", { botId, title: "Plan" });
const taskId = (task.made as string[])[0]!;
log(`bot ${botId} and task ${taskId} made`);
// The offer first: the feed can take minutes to offer a release just published, and a turn
// started before it would wait on the stand-in agent that long.
const { outcome: offered, called } = await offer(device);
log(`offered v${String(offered.newest)}`);
if (round === "busy") {
  await device.command("message.send", { taskId, text: "Hello" });
  device.send({ t: "follow", stream: "task", taskId });
  for (;;) {
    const frame = await device.until(
      (each) => (each.t === "task.snapshot" || each.t === "task.events") && each.taskId === taskId,
    );
    if (
      frame.t === "task.snapshot" &&
      (frame.turns as Frame[]).some((turn) => turn.status === "running")
    )
      break;
    device.send({ t: "follow", stream: "task", taskId });
  }
  log("the turn runs on the stand-in agent");
}
if (round === "busy") {
  if (called) {
    const asked = (await device.call("engine.update", {})).value as Frame;
    log(`engine.update {} with a turn running: ${JSON.stringify(asked)}`);
    if (asked.result !== "failed" || asked.reason !== "turns-running") {
      finish("failed", "engine.update did not ask first while a turn ran");
    }
  } else log("stand-in: the engine has no engine.update to refuse while a turn runs");
}
// As a person who presses again, for as long as the feed and its signature may not go together.
const pressedUntil = Date.now() + TOGETHER_WITHIN_MS;
for (;;) {
  const asked = Date.now();
  const without = await watch(update(device, round === "busy", called), asked);
  if (without === undefined) break;
  log(`the updater ended: ${saidEnd(without)}`);
  if (!tornFeed(without) || Date.now() > pressedUntil)
    finish("failed", `the updater ended without v${candidate}: ${saidEnd(without)}`);
  result.pressedAgain = ((result.pressedAgain as number | undefined) ?? 0) + 1;
  await sleep(30_000);
}
device.close();

// The same session, on the new engine: the record as it was.
const back = await session(status().port!, { credential: token });
if (back.welcome.version !== candidate)
  finish("failed", `the engine says it is v${String(back.welcome.version)}`);
if (readlinkSync(join(ROOT, "current")) !== candidate)
  finish("failed", "current does not name the candidate");
back.send({ t: "follow", stream: "shell" });
const shell = await back.until((frame) => frame.t === "shell");
const bots = (shell.bots as Frame[]).map((bot) => bot.id);
if (!bots.includes(botId)) finish("failed", "the bot is gone from the record");
back.send({ t: "follow", stream: "task", taskId });
const shown = await back.until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
const people = (shown.messages as Frame[]).filter((message) => message.role === "person");
const runs = shown.turns as Frame[];
result.record = { bots: bots.length, messages: people.length, runs: runs.map((run) => run.status) };
if (round === "busy" && (people.length !== 1 || runs.length !== 1)) {
  finish("failed", `the task reads ${people.length} messages and ${runs.length} runs, not 1 and 1`);
}
if (round === "idle" && (people.length !== 0 || runs.length !== 0)) {
  finish("failed", "the task reads messages or runs it never had");
}
back.close();
const removed = engine(["service", "uninstall"]);
log(`service uninstall: exit ${removed.code}`);
rmSync(HOME, { recursive: true, force: true });
rmSync(BIN, { force: true });
finish(
  "passed",
  called
    ? `v${previous} updated to v${candidate} through the app's calls, its record intact`
    : `stand-in: \`clawtrate-engine update\` commands updated v${previous} to v${candidate}, its record intact`,
);
