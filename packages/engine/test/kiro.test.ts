// Kiro on an engine that offers it, as every released build does. Its row has its own install
// line and sign-in command, never another program's, and tells the app it can't hold asks first;
// the engine never runs that install or starts that sign-in; it runs on one subscription; and a
// bot on it starts on Kiro's own model, is given no permission mode and isn't told it asks first,
// as Kiro asks as its own settings say. Only the cancellation check starts a child,
// Node running the scripted ACP fixture.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpAdapter,
  KIRO,
  ScriptedAgent,
  SignInNeededError,
  type AgentAdapter,
  type AgentLook,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as transport from "../../agents/src/codex/transport.ts";
import { ScriptedAcp } from "../../agents/test/acp/scripted.ts";
import { KIRO_LINES } from "../src/agents/installers.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ownEnvironment } from "../src/real.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  CHOICE_NEEDED_LINE,
  isOffered,
  signInNeededLine,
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

/** Kiro as the engine sees it: the adapter's capabilities, a look, and scripted turns. */
function kiro(look: AgentLook, turns: ScriptStep[][], refuse?: Error) {
  const agent = new ScriptedAgent({
    turns,
    sessionId: "ses_kiro",
    capabilities: KIRO_CAPABILITIES,
  });
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "kiro",
    capabilities: () => agent.capabilities(),
    look: async () => look,
    async openSession(input) {
      opened.push(input);
      if (refuse !== undefined) throw refuse;
      return agent.openSession(input);
    },
  };
  return { adapter, opened, agent };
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

async function engineWith(adapter: AgentAdapter, windows?: Record<string, string>) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("engine-kiro-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["kiro", adapter]]),
    env: windows ?? { PATH: tempDir("path-") },
    clock: manualClock(),
    setUp: {
      start: setUp.start,
      platform: windows ? "win32" : "darwin",
      home: tempDir("person-"),
      fetch: async (url) => {
        fetched.push(String(url));
        throw new Error("never fetched");
      },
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
  it("not on this computer: its own install line to copy, which the engine never runs", async () => {
    const { adapter } = kiro({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: KIRO_LINES.posix,
      canInstall: false,
      signInCommand: "kiro-cli login",
      canSignIn: false,
      installing: false,
    });
    expect(KIRO_LINES).toEqual({
      posix: "curl -fsSL https://cli.kiro.dev/install | bash",
      windows: "irm 'https://cli.kiro.dev/install.ps1' | iex",
    });
    const asked = await send(peer, "call", "agent.install", { agent: "kiro" });
    expect(asked).toMatchObject({ ok: true, value: { result: "failed", reason: "not-supported" } });
    expect(setUp.started).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("F-757: Check again finds a fresh Windows install, then a sign-in, on the same engine", async () => {
    const env = ownEnvironment(
      { Path: "D:\\Tools", LocalAppData: "D:\\Local Data" },
      "win32",
      "D:\\Home",
    );
    const program = "D:\\Local Data\\Kiro-Cli\\kiro-cli.exe";
    let installed = false;
    let signedIn = false;
    const launches: string[][] = [];
    const paths: (string | undefined)[] = [];
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      host: {
        platform: "win32",
        exists: (file) => installed && file.toLowerCase() === program.toLowerCase(),
      },
      startProgram(call) {
        paths.push(call.env.Path);
        launches.push([call.command.toLowerCase(), ...call.args]);
        return {
          ended: Promise.resolve(
            signedIn ? { code: 0, stdout: "Logged in with Builder ID" } : { code: 1, stdout: "" },
          ),
          stop() {},
        };
      },
      start(launch) {
        paths.push(launch.env.Path);
        launches.push([launch.command.toLowerCase(), ...launch.args]);
        const acp = new ScriptedAcp();
        if (!signedIn)
          acp.on("session/new", (call) => call.fail(-32000, "Authentication required"));
        return acp.process;
      },
    });
    const { peer, setUp, fetched } = await engineWith(adapter, env);
    expect(rowOf(await shellWith(peer, settled))).toMatchObject({
      state: "not-found",
      installCommand: "irm 'https://cli.kiro.dev/install.ps1' | iex",
      canInstall: false,
    });
    expect(launches).toEqual([]);
    const check = async () => {
      const answer = await send(peer, "call", "agents.look", { fresh: true });
      expect(answer.ok).toBe(true);
      return rowOf(answer.value as Frame);
    };
    installed = true;
    expect(await check()).toMatchObject({
      state: "not-signed-in",
      signInCommand: "kiro-cli login",
      canSignIn: false,
    });
    signedIn = true;
    expect(await check()).toMatchObject({ state: "ready", canAskFirst: false, modelsListed: true });
    const look = [
      [program.toLowerCase(), "whoami"],
      [program.toLowerCase(), "acp", "--agent-engine=v3"],
    ];
    expect(launches).toEqual([...look, ...look]);
    // Check again finds Kiro without adding its folder to the engine's or any child's PATH.
    expect(env.Path?.split(";")).not.toContain("D:\\Local Data\\Kiro-Cli");
    expect(paths).toEqual(launches.map(() => env.Path));
    expect(setUp.started).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("there: signed in, signed out or not known, as its look says, and its sign-in left to its own command", async () => {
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
      const { adapter } = kiro(look, []);
      const { peer, setUp } = await engineWith(adapter);
      const row = rowOf(await shellWith(peer, settled))!;
      expect(row, state).toMatchObject({
        state,
        signInCommand: "kiro-cli login",
        canSignIn: false,
      });
      for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
        const asked = await send(peer, "call", kind, { agent: "kiro" });
        expect(asked, kind).toMatchObject({
          ok: true,
          value: { result: "failed", reason: "not-supported" },
        });
      }
      expect(setUp.started).toEqual([]);
    }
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

  it("F-097: Stop on Kiro leaves the first reply and no second reply when the task reopens", async () => {
    const file = fileURLToPath(new URL("../../agents/test/acp/fake-kiro.mjs", import.meta.url));
    const env = ownEnvironment({ Path: "", LocalAppData: "D:\\Local Data" }, "win32", "D:\\Home");
    const installed = "D:\\Local Data\\Kiro-Cli\\kiro-cli.exe";
    const exits: Promise<void>[] = [];
    // Supplying start to the adapter skips program lookup. Substitute Node only at spawn time.
    const { spawnCodex } = transport;
    const spawn = vi.spyOn(transport, "spawnCodex").mockImplementation((launch) => {
      const child = spawnCodex({
        ...launch,
        command: process.execPath,
        args: [file, ...launch.args],
      });
      exits.push(new Promise((resolve) => child.transport.onExit(() => resolve())));
      return child;
    });
    onTestFinished(() => spawn.mockRestore());
    const program = new AcpAdapter({
      agent: KIRO,
      version: "1",
      host: {
        platform: "win32",
        exists: (path) => path.toLowerCase() === installed.toLowerCase(),
      },
    });
    const { adapter } = kiro({ found: true, signedIn: true, models: MODELS }, []);
    const { peer, engine } = await engineWith(
      {
        ...adapter,
        openSession: (input) => program.openSession(input),
      },
      env,
    );
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    const message = async (text: string) => {
      expect(await send(peer, "command", "message.send", { taskId, text })).toMatchObject({
        ok: true,
      });
    };
    await message("Hello");
    expect(endOf(await ended(peer)).status).toBe("finished");
    const [launch] = spawn.mock.calls[0]!;
    expect(launch.command.toLowerCase()).toBe(installed.toLowerCase());
    expect(launch.env.Path).toBe(env.Path);
    await message("Ask before running the shell");
    // Wait for the prompt to reach the child before pressing Stop.
    const asking = (frame: Frame) =>
      (frame.events as { kind: string; payload: Frame }[]).find(
        ({ kind, payload }) => kind === "request.changed" && payload.status === "open",
      );
    const shown = await until(peer, (frame) => frame.t === "task.events" && !!asking(frame));
    const turnId = asking(shown)!.payload.turnId;
    expect(await send(peer, "command", "turn.stop", { turnId })).toMatchObject({ ok: true });
    expect(endOf(await ended(peer)).status).toBe("stopped");

    peer.socket.terminate();
    const reopened = await owner(engine.port);
    reopened.send({ t: "follow", stream: "task", taskId });
    const history = await until(
      reopened,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    expect(history.turns).toMatchObject([
      { status: "finished" },
      { id: turnId, status: "stopped" },
    ]);
    expect((history.messages as Frame[]).map((row) => row.text)).toEqual([
      "Hello",
      "On auto.",
      "Ask before running the shell",
    ]);
    reopened.socket.terminate();
    await engine.close();
    expect(exits).toHaveLength(1);
    await Promise.all(exits);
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
      "Kiro isn't signed in for this model. Run kiro-cli login in Terminal, then try again.",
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
