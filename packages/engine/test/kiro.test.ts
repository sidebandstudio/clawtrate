// Kiro on an engine that offers it, as every released build does. Its row has its own install
// line and sign-in command, never another program's, and tells the app it can't hold asks first;
// its sign-in goes by a code alone; it runs on one subscription; and a
// bot on it starts on Kiro's own model, is given no permission mode and isn't told it asks first,
// as Kiro asks as its own settings say. The adapter here is a stand-in with the Kiro adapter's own
// capabilities, and the look's answer is the test's. The programs started are a script written here
// that prints a made-up page and code, and Node running the adapter's made-up Kiro.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpAdapter,
  KIRO,
  ScriptedAgent,
  SignInNeededError,
  type AgentAdapter,
  type AgentLook,
  type DeviceSignIn,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as transport from "../../agents/src/codex/transport.ts";
import { ScriptedAcp } from "../../agents/test/acp/scripted.ts";
import { KIRO_LINES, signInNeededLine } from "../src/agents/installers.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ownEnvironment } from "../src/real.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  CHOICE_NEEDED_LINE,
  isOffered,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Its models, as its look lists them from a session: auto is its own current one. */
const MODELS = [
  { id: "claude-sonnet", name: "claude-sonnet", isDefault: false, efforts: [], fast: false },
  { id: "auto", name: "auto", isDefault: true, efforts: [], fast: false },
];

/** The Kiro adapter's own capabilities, read from it: nothing is started for that. */
const KIRO_CAPABILITIES = new AcpAdapter({ agent: KIRO, version: "0.0.0-test" }).capabilities();

/** A sign-in by a page and a code that waits; both are made up. */
const DEVICE: DeviceSignIn = {
  url: "https://view.awsapps.com/start/#/device?user_code=MADE-UPAA",
  code: "MADE-UPAA",
  ended: new Promise(() => {}),
  exited: Promise.resolve(),
  stop: async () => {},
};

/** Kiro as the engine sees it: the adapter's capabilities, a look, and scripted turns. */
function kiro(look: AgentLook, turns: ScriptStep[][], refuse?: Error) {
  const agent = new ScriptedAgent({
    turns,
    sessionId: "ses_kiro",
    capabilities: KIRO_CAPABILITIES,
  });
  const opened: OpenSessionInput[] = [];
  /** The kind of account each sign-in was started with. */
  const told: unknown[] = [];
  const adapter: AgentAdapter = {
    kind: "kiro",
    capabilities: () => agent.capabilities(),
    look: async () => look,
    signInAccounts: ["google", "github", "builder-id"],
    deviceSignIn: async ({ account }) => {
      told.push(account);
      return { started: DEVICE };
    },
    async openSession(input) {
      opened.push(input);
      if (refuse !== undefined) throw refuse;
      return agent.openSession(input);
    },
  };
  return { adapter, opened, agent, told };
}

/** A stand-in for every program the engine could start for a sign-in or an install. */
function setUpStand() {
  const started: unknown[] = [];
  return {
    started,
    start: (launch: unknown) => {
      started.push(launch);
      return { exited: new Promise<never>(() => {}), end: async () => {} };
    },
  };
}

async function engineWith(
  adapter: AgentAdapter,
  others: [string, AgentAdapter][] = [],
  path = tempDir("path-"),
  windows?: Record<string, string>,
) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("engine-kiro-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["kiro", adapter], ...others]),
    env: windows ?? { PATH: path },
    clock: manualClock(),
    setUp: {
      start: setUp.start,
      platform: windows ? "win32" : "darwin",
      home: tempDir("person-"),
      fetch: async (url) => {
        fetched.push(String(url));
        throw new Error("nothing is fetched here");
      },
      canRun: () => true,
    },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  return { engine, peer, setUp, fetched };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const id = `kiro-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => frame.t === answer && frame.id === id);
}

const shellWith = (peer: Peer, match: (frame: Frame) => boolean) =>
  until(peer, (frame) => frame.t === "shell" && match(frame));

const rowOf = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((row) => row.agent === "kiro");

const settled = (frame: Frame) => {
  const row = rowOf(frame);
  return row !== undefined && row.state !== "looking";
};

describe("Kiro, released", () => {
  it("is offered by a released build, with no switch turned on", () => {
    expect([...AGENTS]).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(isOffered("kiro")).toBe(true);
  });

  it("an engine with Kiro's adapter lists its row and its subscription, and tells the app it can't hold asks first", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(rowOf(shell)).toMatchObject({ state: "ready", canAskFirst: false });
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "kiro", agent: "kiro", isDefault: true }),
    );
  });
});

describe("Kiro, offered", () => {
  it("#5467: not on this computer: the engine offers to install it, from its maker's own address", async () => {
    const { adapter } = kiro({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: KIRO_LINES.posix,
      canInstall: true,
      signInCommand: "kiro-cli login",
      canSignIn: false,
      installing: false,
    });
    expect(KIRO_LINES).toEqual({
      posix: "curl -fsSL https://cli.kiro.dev/install | bash -s -- --version 3.14.0",
      windows: "irm 'https://cli.kiro.dev/install.ps1' | iex",
    });
    expect(fetched).toEqual([]);
    const asked = await send(peer, "call", "agent.install", { agent: "kiro" });
    expect(asked).toMatchObject({
      ok: true,
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetched).toEqual(["https://cli.kiro.dev/install"]);
    expect(setUp.started).toEqual([]);
  });

  /** Kiro installed on Windows after the engine started: its PATH, `env`, has none. */
  function installedLater() {
    const local = "D:\\Local Data";
    const env = ownEnvironment({ Path: "D:\\Tools", LocalAppData: local }, "win32", "D:\\Home");
    const program = `${local}\\Kiro-Cli\\kiro-cli.exe`;
    const there = { installed: false };
    const host = {
      platform: "win32" as const,
      exists: (file: string) => there.installed && file.toLowerCase() === program.toLowerCase(),
    };
    return { env, program, there, host };
  }

  it("#3056: on Windows, Check again finds a Kiro installed since the engine started, then its sign-in, with every PATH as it was", async () => {
    const { env, program, there, host } = installedLater();
    const before = { ...env };
    let signedIn = false;
    const started: { command: string; args: readonly string[] }[] = [];
    const paths: unknown[] = [];
    const starts = (launch: { command: string; args: readonly string[]; env: object }) => {
      started.push({ command: launch.command, args: launch.args });
      paths.push((launch.env as Record<string, string>).Path);
    };
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      host,
      startProgram(call) {
        starts(call);
        const said = signedIn ? "Logged in with Builder ID" : "";
        return { ended: Promise.resolve({ code: signedIn ? 0 : 1, stdout: said }), stop() {} };
      },
      start(launch) {
        starts(launch);
        const acp = new ScriptedAcp();
        if (!signedIn)
          acp.on("session/new", (call) => call.fail(-32000, "Authentication required"));
        return acp.process;
      },
    });
    const { peer, setUp, fetched } = await engineWith(adapter, [], undefined, env);
    expect(rowOf(await shellWith(peer, settled))).toMatchObject({
      state: "not-found",
      installCommand: KIRO_LINES.windows,
      canInstall: false,
    });
    expect(started).toEqual([]);
    const check = async () => {
      const answer = await send(peer, "call", "agents.look", { fresh: true });
      expect(answer.ok).toBe(true);
      return rowOf(answer.value as Frame);
    };
    there.installed = true;
    expect(await check()).toMatchObject({
      state: "not-signed-in",
      signInCommand: "kiro-cli login",
      canSignIn: false,
    });
    signedIn = true;
    expect(await check()).toMatchObject({ state: "ready", modelsListed: true });
    const look = [
      { command: program, args: ["whoami"] },
      { command: program, args: KIRO.args },
    ];
    expect(started).toEqual([...look, ...look]);
    expect(env).toEqual(before);
    expect(paths).toEqual(started.map(() => before.Path));
    expect(setUp.started).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("#5467: there: signed in, signed out or not known, as its look says, and its sign-in by a code alone", async () => {
    for (const [signedIn, state] of [
      [true, "ready"],
      [false, "not-signed-in"],
      [undefined, "unknown"],
    ] as const) {
      const look: AgentLook = {
        found: true,
        ...(signedIn === undefined ? {} : { signedIn }),
        ...(signedIn === false ? {} : { models: MODELS }),
      };
      const { adapter, told } = kiro(look, []);
      const { peer, setUp } = await engineWith(adapter);
      const row = rowOf(await shellWith(peer, settled))!;
      // An app that doesn't know `signsInBy` has its command to show.
      expect(row, state).toMatchObject({
        state,
        signInCommand: "kiro-cli login",
        canSignIn: false,
        signsInBy: "code",
        signInAccounts: ["google", "github", "builder-id"],
      });
      const here = await send(peer, "call", "agent.sign-in", { agent: "kiro" });
      expect(here).toMatchObject({
        ok: true,
        value: { result: "failed", reason: "not-supported" },
      });
      // Never started on an account the person didn't choose.
      for (const account of [undefined, "someone", 4]) {
        const asked = await send(peer, "call", "agent.sign-in.away", { agent: "kiro", account });
        expect(asked.value).toEqual({
          result: "failed",
          reason: "account-needed",
          line: "Sign in to Kiro on your computer in Clawtrate.",
        });
      }
      expect(told).toEqual([]);
      const chosen = { agent: "kiro", account: "google" };
      const { value } = await send(peer, "call", "agent.sign-in.away", chosen);
      expect(told).toEqual(signedIn === true ? [] : ["google"]);
      expect(value, state).toMatchObject(
        signedIn === true
          ? { result: "already" }
          : { result: "started", way: "device", url: DEVICE.url, code: DEVICE.code },
      );
      expect(setUp.started).toEqual([]);
    }
  });

  it("#5467: a sign-in stopped while its code waits ends its program, and the next has a code of its own", async () => {
    // Writes down its process and how it was asked, gives each start its own code, and says that it
    // is done as it is told to end.
    const path = tempDir("path-");
    const log = join(path, "log");
    writeFileSync(log, "");
    const script = [
      "#!/bin/sh",
      `trap 'exit 0' TERM`,
      `echo "$$ $*" >> '${log}'`,
      `echo "Code: MADE-UPA$(/usr/bin/grep -c '' '${log}')"`,
      `echo "Open this URL: ${DEVICE.url}"`,
      "while :; do /bin/sleep 0.02; done",
      "",
    ].join("\n");
    writeFileSync(join(path, "kiro-cli"), script);
    chmodSync(join(path, "kiro-cli"), 0o755);
    const runs = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => ({ pid: Number(line.split(" ")[0]), asked: line.split(" ").at(-1) }));
    const isRunning = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    const real = new AcpAdapter({ agent: KIRO, version: "0.0.0-test" });
    const { adapter } = kiro({ found: true, signedIn: false }, []);
    const { peer } = await engineWith(
      { ...adapter, deviceSignIn: (input) => real.deviceSignIn!(input) },
      [],
      path,
    );
    await shellWith(peer, settled);
    const start = async (account: string) =>
      (await send(peer, "call", "agent.sign-in.away", { agent: "kiro", account })).value as Frame;
    const stop = () => send(peer, "call", "agent.sign-in.away.stop", { agent: "kiro" });

    const first = await start("google");
    expect(first).toMatchObject({ result: "started", code: "MADE-UPA1" });
    expect(isRunning(runs()[0]!.pid)).toBe(true);
    expect((await stop()).value).toEqual({ result: "stopped" });
    await vi.waitFor(() => expect(isRunning(runs()[0]!.pid)).toBe(false));

    // The first one's end, which said it was done, is not the second's.
    const second = await start("github");
    expect(second).toMatchObject({ result: "started", code: "MADE-UPA2" });
    expect(second.id).not.toBe(first.id);
    expect(runs().map(({ asked }) => asked)).toEqual(["google", "github"]);
    expect(isRunning(runs()[1]!.pid)).toBe(true);
    const looked = await send(peer, "call", "agents.look", {});
    expect((looked.value as Frame).agents).toContainEqual(
      expect.objectContaining({
        ...{ agent: "kiro", state: "not-signed-in", signingIn: true },
        ...{ lastSignIn: "not-finished", lastSignInId: first.id },
      }),
    );
    await stop();
    await vi.waitFor(() => expect(isRunning(runs()[1]!.pid)).toBe(false));
  });

  it("lists the models its look gave, its own marked", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toContain("kiro");
    const row = rowOf(shell)!;
    expect(row.modelsListed).toBe(true);
    expect(row.models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
      { id: "claude-sonnet", isDefault: false },
      { id: "auto", isDefault: true },
    ]);
  });

  it("#5570: its row marks each model as one a bot with a Google account can't have, and so does its subscription", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(rowOf(shell)!.models.map((each) => each.noGoogle)).toEqual([true, true]);
    const plan = (shell.subscriptions as ShellSubscription[]).find((each) => each.id === "kiro");
    expect(plan?.noGoogle).toBe(true);
  });

  it("runs on one subscription: its default, and no second", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "kiro", agent: "kiro", isDefault: true }),
    );
    const added = await send(peer, "command", "subscription.add", { agent: "kiro", name: "Work" });
    expect(added).toMatchObject({
      ok: false,
      reason: "Kiro has one subscription on each computer.",
    });
  });

  /** A ready bot on Kiro made over `peer`, and a task of it followed. */
  async function botOn(peer: Peer, more: Frame = {}) {
    const made = await send(peer, "command", "bot.create", {
      name: "Kira",
      job: "Helps.",
      agent: "kiro",
      ...more,
    });
    expect(made).toMatchObject({ ok: true });
    const botId = (made.made as string[])[0]!;
    const shell = await shellWith(peer, (frame) =>
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    const bot = (shell.bots as Frame[]).find((each) => each.id === botId)!;
    const task = await send(peer, "command", "task.create", { botId, title: "Plan" });
    const taskId = (task.made as string[])[0]!;
    peer.send({ t: "follow", stream: "task", taskId });
    return { botId, taskId, bot };
  }

  const ended = (peer: Peer) =>
    until(
      peer,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as { kind: string }[]).some((event) => event.kind === "turn.ended"),
    );

  const endOf = (frame: Frame) =>
    (frame.events as { kind: string; payload: Frame }[]).find(
      (event) => event.kind === "turn.ended",
    )!.payload;

  it("#3056: on Windows, a task runs a Kiro installed since the engine started, and one stopped reads back with no second reply", async () => {
    const { env, program, there, host } = installedLater();
    const file = fileURLToPath(new URL("../../agents/test/acp/fake-kiro.mjs", import.meta.url));
    const exits: Promise<void>[] = [];
    const said: string[] = [];
    // A `start` of the test's own would skip the search for the program, so Node running the made-up
    // Kiro takes its place only as it is started.
    const { spawnCodex } = transport;
    const spawn = vi.spyOn(transport, "spawnCodex").mockImplementation((launch) => {
      const child = spawnCodex({
        ...launch,
        command: process.execPath,
        args: [file, ...launch.args],
      });
      exits.push(new Promise((resolve) => child.transport.onExit(() => resolve())));
      child.transport.onFrame((frame) => said.push(JSON.stringify(frame)));
      return child;
    });
    onTestFinished(() => spawn.mockRestore());
    const real = new AcpAdapter({ agent: KIRO, version: "1", host });
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer, engine } = await engineWith(
      { ...adapter, openSession: (input) => real.openSession(input) },
      [],
      undefined,
      env,
    );
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    const message = async (text: string) =>
      expect(await send(peer, "command", "message.send", { taskId, text })).toMatchObject({
        ok: true,
      });
    there.installed = true;
    await message("Hello");
    const first = endOf(await ended(peer));
    // A failed run names its reason and all that the program said, its list of models included.
    const why = [first.failureMessage, "The program said:", ...said].join("\n");
    expect(first.status, why).toBe("finished");
    const [launch] = spawn.mock.calls[0]!;
    expect(launch).toMatchObject({ command: program, args: KIRO.args });
    expect(launch.env.Path).toBe(env.Path);

    await message("Ask before running the shell");
    // Its question is up, so the prompt has reached the program.
    const question = (frame: Frame) =>
      (frame.events as { kind: string; payload: Frame }[] | undefined)?.find(
        ({ kind, payload }) => kind === "request.changed" && payload.status === "open",
      );
    const asked = await until(peer, (frame) => frame.t === "task.events" && !!question(frame));
    const { turnId } = question(asked)!.payload;
    expect(await send(peer, "command", "turn.stop", { turnId })).toMatchObject({ ok: true });
    expect(endOf(await ended(peer)).status).toBe("stopped");

    const again = await owner(engine.port);
    again.send({ t: "follow", stream: "task", taskId });
    const history = await until(again, (frame) => frame.t === "task.snapshot");
    expect(history.turns).toMatchObject([
      { status: "finished" },
      { id: turnId, status: "stopped" },
    ]);
    expect((history.messages as Frame[]).map(({ text }) => text)).toEqual([
      "Hello",
      "On auto.",
      "Ask before running the shell",
    ]);
    await engine.close();
    expect(exits).toHaveLength(1);
    await Promise.all(exits);
  });

  it("#3747: a new bot that names no permissions asks first on Claude Code, and on Kiro, which can't ask first, is full", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const claude = new ScriptedAgent({ turns: [] });
    const { peer } = await engineWith(adapter, [["claude", claude]]);
    await shellWith(peer, settled);
    const made = async (name: string, agent: string) => {
      const answer = await send(peer, "command", "bot.create", { name, job: "Helps.", agent });
      expect(answer).toMatchObject({ ok: true });
      const botId = (answer.made as string[])[0]!;
      const shell = await shellWith(peer, (frame) =>
        (frame.bots as Frame[]).some((bot) => bot.id === botId),
      );
      return (shell.bots as Frame[]).find((bot) => bot.id === botId)!.permissions;
    };
    expect(await made("Cora", "claude")).toBe("ask");
    expect(await made("Kira", "kiro")).toBe("full");
  });

  it("#2990: the engine changes a bot that asks before changes to Kiro only with the yes to it, and turns asking on for none there", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter, [["claude", new ScriptedAgent({ turns: [] })]]);
    await shellWith(peer, settled);
    const { botId } = await botOn(peer, { agent: "claude" });
    const update = (payload: Frame) => send(peer, "command", "bot.update", { botId, ...payload });
    const move = { agent: "kiro", subscription: "kiro", model: null, effort: null };
    expect(await update(move)).toMatchObject({
      ok: false,
      reason:
        "Kira asks before changes, but Kiro decides that by itself. To use Kiro, turn off Ask before changes first. Nothing was changed.",
    });
    expect(await update({ ...move, withoutAsking: "kiro" })).toMatchObject({ ok: true });
    expect(await update({ permissions: "full" })).toMatchObject({ ok: true });
    expect(await update({ permissions: "ask" })).toMatchObject({
      ok: false,
      reason: "Kiro decides by itself when it asks. Nothing was changed.",
    });
  });

  it("a new bot starts on Kiro's own model, is given no permission mode and isn't told it asks first", async () => {
    const { adapter, opened, agent } = kiro({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello ", "there."] }],
      [{ type: "say", pieces: ["Still here."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId, taskId, bot } = await botOn(peer, {
      permissions: "ask",
      instructions: "Answer in short words.",
    });
    // No model named: Kiro's own, so nothing asks for one first.
    expect(bot.model).toBe("auto");
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    await ended(peer);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ model: "auto", fast: false });
    // Kiro asks as its own settings say: no mode, and the bot is not told it asks first.
    expect(opened[0]!.permissionMode).toBeUndefined();
    expect(opened[0]).not.toHaveProperty("engineAsks");
    expect(opened[0]!.instructions).toContain("Helps.");
    expect(opened[0]!.instructions).not.toContain(ASKS_FIRST_TEXT);
    // Kiro reads its folder's AGENTS.md itself: the engine doesn't hand it a second time.
    expect(opened[0]!.instructions).not.toContain("Answer in short words.");

    // Another model: the same session takes it for the next turn.
    expect(
      await send(peer, "command", "bot.update", { botId, model: "claude-sonnet" }),
    ).toMatchObject({ ok: true });
    expect(await send(peer, "command", "message.send", { taskId, text: "Again" })).toMatchObject({
      ok: true,
    });
    await until(peer, () => agent.started.length === 2);
    expect(opened).toHaveLength(1);
    expect(agent.started[1]!.choice).toMatchObject({ model: "claude-sonnet" });
  });

  it("a new bot starts on the first model listed when Kiro names none of its own", async () => {
    const plain = MODELS.map((model) => ({ ...model, isDefault: false }));
    const { adapter } = kiro({ found: true, signedIn: true, models: plain }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { bot } = await botOn(peer);
    expect(bot.model).toBe("claude-sonnet");
  });

  it("a turn it refuses for want of a sign-in says to run its own sign-in", async () => {
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, [
      [
        {
          type: "end",
          outcome: "failed",
          failure: { kind: "auth_required", choice: "auto", message: "Authentication required" },
        },
      ],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    expect(endOf(await ended(peer))).toMatchObject({
      status: "failed",
      failureKind: "auth-required",
      failureChoice: "auto",
      failureMessage: signInNeededLine("kiro"),
    });
    expect(signInNeededLine("kiro")).toBe(
      "Kiro isn't signed in. Sign in to it in Settings, then try again.",
    );
  });

  it("a session it won't open for want of a sign-in says to run its own sign-in", async () => {
    const refusal = new SignInNeededError("Authentication required");
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, [], refusal);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    expect(endOf(await ended(peer))).toMatchObject({
      status: "failed",
      failureKind: "auth-required",
      failureMessage: signInNeededLine("kiro"),
    });
  });

  it("with no list of its models kept yet, a bot has none and nothing is sent", async () => {
    const { adapter, opened } = kiro({ found: true, signedIn: true }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId, bot } = await botOn(peer);
    expect(bot.model ?? null).toBeNull();
    const refused = await send(peer, "command", "message.send", { taskId, text: "Hello" });
    expect(refused).toMatchObject({ ok: false, reason: CHOICE_NEEDED_LINE });
    expect(opened).toEqual([]);
  });
});
