// OpenCode on an engine, which every build offers. Its row has its own install line and sign-in command, never another program's;
// the engine never runs that install or starts that sign-in; it runs on one subscription; and a
// bot on it runs on the model the person chose, given no permission mode, its session opened anew
// on the same conversation when the model changes. No program is started: the adapter here is a
// stand-in with OpenCode's capabilities, and the look's answer is the test's.
import { join } from "node:path";
import {
  AcpAdapter,
  OPENCODE,
  ScriptedAgent,
  SignInNeededError,
  type AgentAdapter,
  type AgentLook,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OPENCODE_LINE } from "../src/agents/installers.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  CHOICE_NEEDED_LINE,
  isOffered,
  KNOWN_AGENTS,
  offeredBy,
  offerUnreleased,
  signInNeededLine,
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
  platform: NodeJS.Platform = "darwin",
  env: Record<string, string> = { PATH: tempDir("path-") },
) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("engine-opencode-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["opencode", adapter]]),
    env,
    clock: manualClock(),
    setUp: {
      start: setUp.start,
      platform,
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
  it("F-753: the engine chooses both OpenCode commands for its own system", async () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      const { adapter } = openCode({ found: false }, []);
      const { peer, setUp } = await engineWith(adapter, platform);
      const row = rowOf(await shellWith(peer, settled));
      const suffix = platform === "win32" ? ".cmd" : "";
      expect(row).toMatchObject({
        state: "not-found",
        installCommand: "npm" + suffix + " install -g opencode-ai@1",
        signInCommand: "opencode" + suffix + " auth login",
        canInstall: false,
        canSignIn: false,
      });
      expect(setUp.started).toEqual([]);
    }
  });

  it("not on this computer: its own install line to copy, which the engine never runs", async () => {
    const { adapter } = openCode({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: OPENCODE_LINE,
      canInstall: false,
      signInCommand: "opencode auth login",
      canSignIn: false,
      installing: false,
    });
    const asked = await send(peer, "call", "agent.install", { agent: "opencode" });
    expect(asked).toMatchObject({ ok: true, value: { result: "failed", reason: "not-supported" } });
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

  it.each([
    ["win32", "standalone", "opencode.exe"],
    ["win32", "npm", "opencode.cmd"],
    ["win32", "standalone;npm", "opencode.exe"],
    ["win32", "npm;standalone", "opencode.cmd"],
    ["win32", "custom;npm", "opencode.bat"],
    ["win32", "override", "opencode.cmd"],
    ["win32", "untrusted", "opencode"],
    ["darwin", "npm;standalone", "opencode"],
    ["linux", "npm;standalone", "opencode"],
  ] as const)(
    "F-753: setup and both sign-in refusals use the launcher on %s with %s",
    async (platform, order, program) => {
      const folder = (name: string) => `D:\\Tools & Test\\${name}`;
      const files = ["standalone\\opencode.exe", "npm\\opencode.cmd", "custom\\opencode.bat"].map(
        folder,
      );
      const env = {
        Path: (order === "override" ? "standalone" : order).split(";").map(folder).join(";"),
      };
      const custom = folder("work\\opencode.cmd");
      const unknown = folder("untrusted\\opencode.cmd & other");
      files.push(custom, unknown);
      const agent = new AcpAdapter({
        agent: OPENCODE,
        version: "1",
        ...(order === "override" ? { programPath: custom } : {}),
        ...(order === "untrusted" ? { programPath: unknown } : {}),
        host: {
          platform,
          exists: (path) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
        },
      });
      const { adapter } = openCode({ found: true, signedIn: true, models: MODELS }, [
        [
          {
            type: "end",
            outcome: "failed",
            failure: { kind: "auth_required", message: "private" },
          },
        ],
      ]);
      let first = true;
      const scripted = Object.assign(agent, {
        look: adapter.look!,
        async openSession(input: OpenSessionInput) {
          if (!first) return adapter.openSession(input);
          first = false;
          throw new SignInNeededError("private");
        },
      });
      const { peer } = await engineWith(scripted, platform, env);
      const row = rowOf(await shellWith(peer, settled))!;
      const command = `${program} auth login`;
      expect(row.signInCommand).toBe(command);
      const { taskId } = await botOn(peer);
      for (const text of ["Open", "Prompt"]) {
        expect(await send(peer, "command", "message.send", { taskId, text })).toMatchObject({
          ok: true,
        });
        const frame = await ended(peer);
        const end = (frame.events as { kind: string; payload: Frame }[]).find(
          (event) => event.kind === "turn.ended",
        )!;
        expect(end.payload, text).toMatchObject({
          status: "failed",
          failureKind: "auth-required",
          failureMessage: `OpenCode isn't signed in for this model. Run ${command} in Terminal, then try again.`,
        });
      }
    },
  );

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
      "OpenCode isn't signed in for this model. Run opencode auth login in Terminal, then try again.",
    );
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
