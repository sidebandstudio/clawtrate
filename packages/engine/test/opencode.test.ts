// OpenCode on an engine, which every build offers. Its row has its own install line and sign-in command, never another program's;
// the engine never runs that install or starts that sign-in; it runs on one subscription; and a
// bot on it runs on the model the person chose, given no permission mode, its session opened anew
// on the same conversation when the model changes. No program is started: the adapter here is a
// stand-in with OpenCode's capabilities, and the look's answer is the test's.
import { join } from "node:path";
import {
  ProgramNeedsError,
  programNeedsLine,
  ScriptedAgent,
  UntriedVersionError,
  type AgentAdapter,
  type AgentLook,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { withContext } from "../../agents/src/context.ts";
import { OPENCODE_LINES, signInNeededLine } from "../src/agents/installers.ts";
import { onceChosen } from "../src/bots/record.ts";
import { IMPORT_DECIDERS } from "../src/import/record.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ASKS_FIRST_TEXT, NOTE_OPEN } from "../src/situation.ts";
import {
  AGENTS,
  CHOICE_NEEDED_LINE,
  isOffered,
  KNOWN_AGENTS,
  offeredBy,
  offerUnreleased,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Its models, as its look lists them: bravo/large is its own default. */
const MODELS = [
  { id: "bravo/small", name: "bravo/small", isDefault: false, efforts: [], fast: false },
  { id: "bravo/large", name: "bravo/large", isDefault: true, efforts: [], fast: false },
];

/** OpenCode as the engine sees it: the ACP adapter's capabilities, a look, and scripted turns. */
function openCode(look: AgentLook, turns: ScriptStep[][]) {
  const agent = new ScriptedAgent({
    turns,
    sessionId: "ses_one",
    capabilities: {
      canResumeAfterRestart: true,
      permissionModes: ["ask", "full-access"],
      modelPerSession: true,
    },
  });
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "opencode",
    capabilities: () => agent.capabilities(),
    look: async () => look,
    async openSession(input) {
      opened.push(input);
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

async function engineWith(
  adapter: AgentAdapter,
  home = join(tempDir("engine-opencode-"), "home"),
  host?: string,
) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["opencode", adapter]]),
    env: { PATH: tempDir("path-") },
    clock: manualClock(),
    ...(host !== undefined && { computer: { host, os: "macOS", arch: "arm64" } }),
    setUp: {
      start: setUp.start,
      platform: "darwin",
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
  const id = `oc-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => frame.t === answer && frame.id === id);
}

const shellWith = (peer: Peer, match: (frame: Frame) => boolean) =>
  until(peer, (frame) => frame.t === "shell" && match(frame));

const rowOf = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((row) => row.agent === "opencode");

const settled = (frame: Frame) => {
  const row = rowOf(frame);
  return row !== undefined && row.state !== "looking";
};

describe("released", () => {
  it("is offered by every build, with no check's switch, and the switch leaves it on", () => {
    expect([...AGENTS]).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(isOffered("opencode")).toBe(true);
    offerUnreleased(true);
    expect([...AGENTS]).toEqual([...KNOWN_AGENTS]);
    offerUnreleased(false);
    expect([...AGENTS]).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(isOffered("opencode")).toBe(true);
    expect(offeredBy({})("opencode")).toBe(true);
  });

  it("an engine with OpenCode's adapter lists its row and its subscription, and makes a bot on it", async () => {
    const { adapter } = openCode({ found: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(rowOf(shell)).toMatchObject({ agent: "opencode", state: "unknown" });
    expect(
      (shell.subscriptions as ShellSubscription[]).some((each) => each.agent === "opencode"),
    ).toBe(true);
    const made = await send(peer, "command", "bot.create", {
      name: "Otto",
      job: "Helps.",
      agent: "opencode",
    });
    expect(made).toMatchObject({ ok: true });
  });
});

describe("OpenCode, offered", () => {
  it("#5467: not on this computer: the engine offers to install it, from its maker's own address", async () => {
    const { adapter } = openCode({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: OPENCODE_LINES.posix,
      canInstall: true,
      signInCommand: "opencode auth login",
      canSignIn: false,
      installing: false,
    });
    expect(OPENCODE_LINES).toEqual({
      posix: "curl -fsSL https://opencode.ai/install | bash -s -- --version 1.19.6",
      windows: "npm install -g opencode-ai@1",
    });
    expect(fetched).toEqual([]);
    const asked = await send(peer, "call", "agent.install", { agent: "opencode" });
    expect(asked).toMatchObject({
      ok: true,
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetched).toEqual(["https://opencode.ai/install"]);
    expect(setUp.started).toEqual([]);
  });

  it("#5467: with only its own free models, they are offered until the person chooses them, and stay chosen", async () => {
    const { adapter } = openCode({ found: true, onlyFree: true, models: MODELS }, []);
    const { engine, peer } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    // Never ready, before or after: it isn't signed in.
    expect(row).toMatchObject({ state: "unknown", freeModels: "offered" });
    expect(await send(peer, "command", "settings.set", { freeModels: false })).toMatchObject({
      ok: false,
    });
    const later = await owner(engine.port);
    later.send({ t: "follow", stream: "shell" });
    expect(rowOf(await shellWith(later, settled))).toMatchObject({ freeModels: "offered" });
    expect(await send(peer, "command", "settings.set", { freeModels: true })).toMatchObject({
      ok: true,
    });
    const chosen = await shellWith(later, (frame) => rowOf(frame)?.freeModels === "chosen");
    expect(rowOf(chosen)).toMatchObject({ state: "unknown" });
    expect(chosen.settings).toMatchObject({ freeModels: true });
    // Another setting's change leaves it.
    await send(peer, "command", "settings.set", { turnLimitMinutes: 7 });
    const after = await shellWith(
      later,
      (frame) => (frame.settings as Frame | undefined)?.turnLimitMinutes === 7,
    );
    expect(rowOf(after)).toMatchObject({ freeModels: "chosen" });
  });

  it("#5467: no bot is made on its free models or moved to them before they are chosen", async () => {
    const { adapter } = openCode({ found: true, onlyFree: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const bot = { name: "Otto", job: "Helps.", agent: "opencode" };
    const waits = { ok: false, reason: "OpenCode isn't set up yet." };
    expect(await send(peer, "command", "bot.create", bot)).toMatchObject(waits);
    const { botId } = await botOn(peer, { name: "Cody", agent: "codex", model: "gpt-x" });
    const move = { botId, agent: "opencode" };
    expect(await send(peer, "command", "bot.update", move)).toMatchObject(waits);
    await send(peer, "command", "settings.set", { freeModels: true });
    expect(await send(peer, "command", "bot.create", bot)).toMatchObject({ ok: true });
    expect(await send(peer, "command", "bot.update", move)).toMatchObject({ ok: true });
  });

  it("#5467: after a start, the kept models say whether they wait to be chosen, until a look has finished", async () => {
    const bot = { name: "Otto", job: "Helps.", agent: "opencode" };
    const waits = { ok: false, reason: "OpenCode isn't set up yet." };
    const own = (id: string, free?: boolean) => ({
      ...MODELS[0]!,
      ...{ id: `opencode/${id}`, name: id },
      ...(free === undefined ? {} : { free }),
    });
    /** The answer to a first bot after a restart, with no look since, of an engine that kept `look`. */
    const madeAfter = async (look: AgentLook, choose = false) => {
      const home = join(tempDir("engine-opencode-"), "home");
      const first = await engineWith(openCode(look, []).adapter, home);
      await shellWith(first.peer, settled);
      if (choose) await send(first.peer, "command", "settings.set", { freeModels: true });
      await first.engine.close();
      const { adapter } = openCode(look, []);
      const never = { ...adapter, look: () => new Promise<never>(() => {}) };
      const { engine } = await engineWith(never, home);
      return send(await owner(engine.port), "command", "bot.create", bot);
    };
    const free: AgentLook = {
      found: true,
      onlyFree: true,
      models: [own("one-free", true), own("two")],
    };
    expect(await madeAfter(free)).toMatchObject(waits);
    expect(await madeAfter(free, true)).toMatchObject({ ok: true });
    // Signed in to OpenCode's own provider, or with another one's models.
    const paid = {
      found: true,
      signedIn: true,
      models: [own("one-free", true), own("big", false)],
    };
    expect(await madeAfter(paid as AgentLook)).toMatchObject({ ok: true });
    expect(await madeAfter({ found: true, models: MODELS })).toMatchObject({ ok: true });
    // Nothing kept: nothing is known yet.
    expect(await madeAfter({ found: false })).toMatchObject(waits);
  });

  it("#5467: a bot already on it keeps running once only its free models are left, chosen or not", async () => {
    const looks: { now: AgentLook } = { now: { found: true, signedIn: true, models: MODELS } };
    const { adapter } = openCode(looks.now, [[{ type: "say", pieces: ["Hello."] }]]);
    const { peer } = await engineWith({ ...adapter, look: async () => looks.now });
    await shellWith(peer, settled);
    const { botId, taskId } = await botOn(peer);
    looks.now = { found: true, onlyFree: true, models: MODELS };
    peer.send({ t: "call", id: "look", kind: "agents.look", payload: { fresh: true } });
    await shellWith(peer, (frame) => rowOf(frame)?.freeModels === "offered");
    const update = { botId, model: "bravo/small" };
    expect(await send(peer, "command", "bot.update", update)).toMatchObject({ ok: true });
    expect(await send(peer, "command", "message.send", { taskId, text: "Hi" })).toMatchObject({
      ok: true,
    });
    const end = ((await ended(peer)).events as { kind: string; payload: Frame }[]).find(
      (event) => event.kind === "turn.ended",
    )!;
    expect(end.payload).toMatchObject({ status: "finished" });
  });

  it("#5467: a bot already on its free models makes no other bot there before they are chosen, and none comes from a copy or an import", async () => {
    const looks: { now: AgentLook } = { now: { found: true, signedIn: true, models: MODELS } };
    const makes = (name: string): ScriptStep[] => [
      { type: "tool", id: "one", tool: "make_bot", input: { name, job: "Fly." }, tell: true },
    ];
    const { adapter } = openCode(looks.now, [makes("Scout"), makes("Scout")]);
    const { peer } = await engineWith({ ...adapter, look: async () => looks.now });
    await shellWith(peer, settled);
    const { botId } = await botOn(peer, { permissions: "full" });
    peer.send({ t: "follow", stream: "shell" });
    const { tasks } = await shellWith(peer, () => true);
    const taskId = String((tasks as Frame[]).find((each) => each.isMain === true)?.id);
    peer.send({ t: "follow", stream: "task", taskId });
    looks.now = { found: true, onlyFree: true, models: MODELS };
    peer.send({ t: "call", id: "look", kind: "agents.look", payload: { fresh: true } });
    await shellWith(peer, (frame) => rowOf(frame)?.freeModels === "offered");
    const waits = { ok: false, reason: "OpenCode isn't set up yet." };
    const copy = { botId, name: "Otto Two" };
    expect(await send(peer, "command", "bot.duplicate", copy)).toMatchObject(waits);
    // What the bot's own tool told it, once its turn is over.
    const asks = async () => {
      await send(peer, "command", "message.send", { taskId, text: "Make a bot for flights." });
      const told: unknown[] = [];
      await until(peer, (frame) => {
        if (frame.t === "task.events") told.push(...(frame.events as unknown[]));
        return JSON.stringify(told).includes('"turn.ended"');
      });
      return JSON.stringify(told);
    };
    expect(await asks()).toContain(waits.reason);
    await send(peer, "command", "settings.set", { freeModels: true });
    expect(await asks()).toContain("Made Scout, id scout.");
    expect(await send(peer, "command", "bot.duplicate", copy)).toMatchObject({ ok: true });

    // An import is refused before anything of it starts.
    const start = onceChosen(IMPORT_DECIDERS["import.start"]!, (agent) => agent === "opencode");
    const brings = (agent: unknown, freeModels?: true) =>
      start(
        { settings: () => ({ freeModels }), runningImport: () => undefined } as never,
        {
          id: "i",
          at: 1,
          payload: { home: `openclaw-${"0".repeat(16)}`, bots: ["one"], agent },
        } as never,
        () => "new",
      );
    for (const agent of ["opencode", { one: "opencode" }]) {
      expect(brings(agent)).toEqual({ refused: waits.reason });
      expect(brings(agent, true)).toMatchObject({ made: ["new"] });
    }
    expect(brings("codex")).toMatchObject({ made: ["new"] });
  });

  it("#6388: a copy made on another computer is judged by that computer's agents, never by this one's", () => {
    const bot = { id: "otto-two", agent: "opencode" };
    /** A new bot on OpenCode, which this computer found with only its free models, `worksOn` where it goes. */
    const makes = (worksOn?: string | null) =>
      onceChosen(
        () => ({
          events: [
            { kind: "bot.reserved", payload: { bot } },
            ...(worksOn === undefined
              ? []
              : [{ kind: "bot.relocated", payload: { botId: bot.id, worksOn } }]),
          ],
          effects: [],
          made: [bot.id],
        }),
        (agent) => agent === "opencode",
      )({ settings: () => ({}) } as never, {} as never, () => "new");
    const waits = { refused: "OpenCode isn't set up yet." };
    expect(makes("studio")).toMatchObject({ made: [bot.id] });
    expect(makes()).toEqual(waits);
    expect(makes(null)).toEqual(waits);
  });

  it("#5467: signed in, or with another provider's models, nothing is said of its free ones", async () => {
    for (const look of [
      { found: true, signedIn: true, models: MODELS },
      { found: true, models: MODELS },
    ] as const) {
      const { peer } = await engineWith(openCode(look, []).adapter);
      expect(rowOf(await shellWith(peer, settled))).not.toHaveProperty("freeModels");
    }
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
        models: MODELS,
      };
      const { adapter } = openCode(look, []);
      const { peer, setUp } = await engineWith(adapter);
      const row = rowOf(await shellWith(peer, settled))!;
      expect(row, state).toMatchObject({
        state,
        signInCommand: "opencode auth login",
        canSignIn: false,
      });
      for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
        const asked = await send(peer, "call", kind, { agent: "opencode" });
        expect(asked, kind).toMatchObject({
          ok: true,
          value: { result: "failed", reason: "not-supported" },
        });
      }
      expect(setUp.started).toEqual([]);
    }
  });

  it("lists the models its look gave, its own default marked", async () => {
    const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toEqual(["codex", "claude", "opencode", "kiro"]);
    const row = rowOf(shell)!;
    expect(row.modelsListed).toBe(true);
    expect(row.models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
      { id: "bravo/small", isDefault: false },
      { id: "bravo/large", isDefault: true },
    ]);
  });

  it("runs on one subscription: its default, and no second", async () => {
    const { adapter } = openCode({ found: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "opencode", agent: "opencode", isDefault: true }),
    );
    const added = await send(peer, "command", "subscription.add", {
      agent: "opencode",
      name: "Work",
    });
    expect(added).toMatchObject({
      ok: false,
      reason: "OpenCode has one subscription on each computer.",
    });
  });

  /** A ready bot on OpenCode made over `peer`, and a task of it followed. */
  async function botOn(peer: Peer, more: Frame = {}) {
    const made = await send(peer, "command", "bot.create", {
      name: "Otto",
      job: "Helps.",
      agent: "opencode",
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

  it("a new bot starts on its own default model, asks first as set, and opens anew on another model", async () => {
    const { adapter, opened, agent } = openCode({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello ", "there."] }],
      [{ type: "say", pieces: ["Still here."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId, taskId, bot } = await botOn(peer, {
      permissions: "ask",
      instructions: "Answer in short words.",
    });
    // No model named: OpenCode's own default, so nothing asks for one first.
    expect(bot.model).toBe("bravo/large");
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    await ended(peer);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ model: "bravo/large", fast: false, permissionMode: "ask" });
    expect(opened[0]!.resumeSessionId).toBeUndefined();
    expect(opened[0]!.instructions).toContain("Helps.");
    // Its AGENTS.md, which OpenCode reads from no folder, is handed to it with the rest.
    expect(opened[0]!.instructions).toContain("Answer in short words.");
    // It asks first, and is told so.
    expect(opened[0]!.instructions).toContain(ASKS_FIRST_TEXT);

    // Another model: the session opens anew on the same conversation.
    expect(
      await send(peer, "command", "bot.update", { botId, model: "bravo/small" }),
    ).toMatchObject({ ok: true });
    expect(await send(peer, "command", "message.send", { taskId, text: "Again" })).toMatchObject({
      ok: true,
    });
    await until(peer, () => opened.length === 2 && agent.started.length === 2);
    expect(opened[1]).toMatchObject({
      model: "bravo/small",
      resumeSessionId: "ses_one",
      permissionMode: "ask",
    });
  });

  it("#5467: a program's text always begins with words of the engine's own: a second message, another model, a routine", async () => {
    const said: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
    const { adapter, agent } = openCode(
      { found: true, signedIn: true, models: MODELS },
      Array.from({ length: 4 }, () => said),
    );
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId, taskId } = await botOn(peer);
    const text = "/etc/hosts has a bad line";
    const given = async (kind: string, payload: Frame) => {
      const answer = await send(peer, "command", kind, payload);
      expect(answer).toMatchObject({ ok: true });
      return answer;
    };
    for (const words of ["Hello", text]) {
      await given("message.send", { taskId, text: words });
      await ended(peer);
    }
    await given("bot.update", { botId, model: "bravo/small" });
    await given("message.send", { taskId, text });
    await ended(peer);
    const routine = await given("checkin.create", {
      ...{ botId, name: "Morning", text },
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    await given("checkin.run", { checkInId: (routine.made as string[])[0]! });
    await expect.poll(() => agent.started.length).toBe(4);
    for (const turn of agent.started) {
      expect(turn.command).toBeUndefined();
      // The conversation so far comes first where a new session takes it up.
      const first = turn.history === undefined ? NOTE_OPEN : "<task-history>";
      expect(withContext(turn).startsWith(first)).toBe(true);
    }
    expect(agent.started.slice(1).map((turn) => turn.text)).toEqual([text, text, text]);
  });

  it("a new bot starts on the first model listed when OpenCode names no default of its own", async () => {
    const plain = MODELS.map((model) => ({ ...model, isDefault: false }));
    const { adapter } = openCode({ found: true, signedIn: true, models: plain }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { bot } = await botOn(peer);
    expect(bot.model).toBe("bravo/small");
  });

  it("a model the person names is the one it starts on", async () => {
    const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { bot } = await botOn(peer, { model: "bravo/small" });
    expect(bot.model).toBe("bravo/small");
  });

  it("a bot moved onto it starts on its own default, unless the move names a model", async () => {
    const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId } = await botOn(peer, { agent: "codex", model: "gpt-x" });
    const modelOf = async (payload: Frame) => {
      expect(await send(peer, "command", "bot.update", { botId, ...payload })).toMatchObject({
        ok: true,
      });
      const shell = await shellWith(peer, (frame) =>
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.agent === payload.agent),
      );
      return (shell.bots as Frame[]).find((bot) => bot.id === botId)!.model;
    };
    expect(await modelOf({ agent: "opencode" })).toBe("bravo/large");
    expect(await modelOf({ agent: "codex", model: null })).toBeNull();
    expect(await modelOf({ agent: "opencode", model: "bravo/small" })).toBe("bravo/small");
  });

  it("a turn it refuses for want of a sign-in says to run its own sign-in", async () => {
    const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, [
      [
        {
          type: "end",
          outcome: "failed",
          failure: { kind: "auth_required", choice: "bravo/large", message: "Unauthorized" },
        },
      ],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    const frame = await ended(peer);
    const end = (frame.events as { kind: string; payload: Frame }[]).find(
      (event) => event.kind === "turn.ended",
    )!;
    expect(end.payload).toMatchObject({
      status: "failed",
      failureKind: "auth-required",
      failureChoice: "bravo/large",
      failureMessage: signInNeededLine("opencode"),
    });
    expect(signInNeededLine("opencode")).toBe(
      "OpenCode isn't signed in. Sign in to it in Settings, then try again.",
    );
  });

  it.each([
    ["Studio.local", "asks", "Update OpenCode on Studio to use Ask before changes."],
    ["Studio.local", "runs", "Update OpenCode on Studio to use this bot."],
    ["Studio.local", "version", "Couldn't check OpenCode's version on Studio. Try again."],
    [undefined, "asks", "Update OpenCode on this computer to use Ask before changes."],
  ] as const)(
    "#5467: on %s, a turn its program can't run as it is (%s) says what to do, and where",
    async (host, needs, line) => {
      const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, []);
      adapter.openSession = async () => {
        throw new ProgramNeedsError(programNeedsLine("OpenCode", needs), needs);
      };
      const { peer } = await engineWith(adapter, undefined, host);
      await shellWith(peer, settled);
      const { taskId } = await botOn(peer);
      await send(peer, "command", "message.send", { taskId, text: "Hello" });
      const { events } = (await ended(peer)) as { events: { kind: string; payload: Frame }[] };
      const end = events.find((event) => event.kind === "turn.ended")!;
      expect(end.payload).toMatchObject({
        ...{ status: "failed", failureKind: "other", failureMessage: line },
      });
    },
  );

  it.each([
    ["Studio.local", true, "Update OpenCode on Studio to use this bot."],
    [undefined, true, "Update OpenCode on this computer to use this bot."],
    ["Studio.local", undefined, undefined],
  ] as const)(
    "#5648: on %s, a turn its program ended at once says to update it only where it is too old: %s",
    async (host, tooOld, line) => {
      const failure = { kind: "process_ended", ...(tooOld && { tooOld }) } as const;
      const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, [
        [{ type: "end", outcome: "failed", failure }],
      ]);
      const { peer } = await engineWith(adapter, undefined, host);
      await shellWith(peer, settled);
      const { taskId } = await botOn(peer);
      await send(peer, "command", "message.send", { taskId, text: "Hello" });
      const { events } = (await ended(peer)) as { events: { kind: string; payload: Frame }[] };
      const { payload } = events.find((event) => event.kind === "turn.ended")!;
      expect(payload).toMatchObject({
        status: "failed",
        failureKind: line === undefined ? "process-ended" : "other",
        failureMessage: line ?? null,
      });
    },
  );

  it.each([
    [false, "Otto can't run on OpenCode 2 yet. Let Otto run on something else."],
    [
      true,
      "Ask before changes doesn't work with OpenCode 2 yet. Turn it off for Otto, or let Otto run on something else.",
    ],
  ])("#5467: a turn on an OpenCode not tried yet says so in the chat, %#", async (asks, line) => {
    const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, []);
    adapter.openSession = async () => {
      throw new UntriedVersionError("Not these words.", { major: 2, asks });
    };
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer);
    await send(peer, "command", "message.send", { taskId, text: "Hello" });
    const { events } = (await ended(peer)) as { events: { kind: string; payload: Frame }[] };
    expect(events.find((event) => event.kind === "turn.ended")!.payload).toMatchObject({
      ...{ status: "failed", failureKind: "other", failureMessage: line },
    });
  });

  it("#5467: its row says what it is too old for, also after a look that failed", async () => {
    const usable = { found: true, signedIn: true, models: MODELS } as const;
    const looks: { now: AgentLook } = { now: { ...usable, needs: "asks" } };
    const { adapter } = openCode(looks.now, []);
    const { engine, peer } = await engineWith({ ...adapter, look: async () => looks.now });
    await shellWith(peer, settled);
    /** The row as an app that comes now reads it, after another look. */
    const after = async (look: AgentLook) => {
      looks.now = look;
      await send(peer, "call", "agents.look", { subscription: "opencode", fresh: true });
      const later = await owner(engine.port);
      later.send({ t: "follow", stream: "shell" });
      return rowOf(await shellWith(later, settled));
    };
    const old = { state: "ready", programNeeds: "asks" };
    expect(await after(looks.now)).toMatchObject(old);
    const failed = await after({ found: true, couldNotLook: true });
    expect(failed).toMatchObject({ ...old, checkFailed: "could-not-look" });
    const updated = await after(usable);
    expect(updated).not.toHaveProperty("programNeeds");
  });

  it("#5467: its row says a version no bot runs on yet, also after a look that failed, until another is there", async () => {
    const looks: { now: AgentLook } = { now: { found: true, untried: 2 } };
    const { adapter } = openCode(looks.now, []);
    const { engine, peer } = await engineWith({ ...adapter, look: async () => looks.now });
    expect(rowOf(await shellWith(peer, settled))).toMatchObject({ programUntried: 2 });
    /** The row as an app that comes now reads it, after another look. */
    const after = async (look: AgentLook) => {
      looks.now = look;
      await send(peer, "call", "agents.look", { subscription: "opencode", fresh: true });
      const later = await owner(engine.port);
      later.send({ t: "follow", stream: "shell" });
      return rowOf(await shellWith(later, settled));
    };
    const failed = await after({ found: true, couldNotLook: true });
    expect(failed).toMatchObject({ programUntried: 2, checkFailed: "could-not-look" });
    const first = await after({ found: true, signedIn: true, models: MODELS });
    expect(first).toMatchObject({ state: "ready" });
    expect(first).not.toHaveProperty("programUntried");
  });

  it("with no list of its models kept yet, a bot has none and nothing is sent", async () => {
    const { adapter, opened } = openCode({ found: true, signedIn: true }, []);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId, bot } = await botOn(peer);
    expect(bot.model ?? null).toBeNull();
    const refused = await send(peer, "command", "message.send", { taskId, text: "Hello" });
    expect(refused).toMatchObject({ ok: false, reason: CHOICE_NEEDED_LINE });
    expect(opened).toEqual([]);
  });
});
