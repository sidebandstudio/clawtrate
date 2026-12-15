// OpenCode on an engine that offers it: the check-only switch turns it on here, as no released
// build does yet. Its row has its own install line and sign-in command, never another program's;
// the engine never runs that install or starts that sign-in; it runs on one subscription; and a
// bot on it runs on the model the person chose, given no permission mode, its session opened anew
// on the same conversation when the model changes. No program is started: the adapter here is a
// stand-in with OpenCode's capabilities, and the look's answer is the test's.
import { join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OPENCODE_LINE } from "../src/agents/installers.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  CHOICE_NEEDED_LINE,
  isOffered,
  KNOWN_AGENTS,
  NOT_OFFERED_LINE,
  offerUnreleased,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const MODELS = [
  { id: "bravo/small", name: "bravo/small", isDefault: false, efforts: [], fast: false },
  { id: "bravo/large", name: "bravo/large", isDefault: false, efforts: [], fast: false },
];

/** OpenCode as the engine sees it: the ACP adapter's capabilities, a look, and scripted turns. */
function openCode(look: AgentLook, turns: ScriptStep[][]) {
  const agent = new ScriptedAgent({
    turns,
    sessionId: "ses_one",
    capabilities: {
      canResumeAfterRestart: true,
      ownPermissions: true,
      modelPerSession: true,
    },
  });
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "opencode",
    capabilities: () => agent.capabilities(),
    look: async () => look,
    async openSession(input) {
      // Refused as the ACP adapter refuses it.
      if (input.permissionMode !== undefined) throw new Error("a permission mode was given");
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

async function engineWith(adapter: AgentAdapter) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("engine-opencode-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["opencode", adapter]]),
    env: { PATH: tempDir("path-") },
    clock: manualClock(),
    setUp: {
      start: setUp.start,
      platform: "darwin",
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

describe("the switch", () => {
  it("offers only the released agents until a check turns it on, and again after", () => {
    expect([...AGENTS]).toEqual(["codex", "claude"]);
    expect(isOffered("opencode")).toBe(false);
    offerUnreleased(true);
    expect([...AGENTS]).toEqual([...KNOWN_AGENTS]);
    expect(isOffered("opencode")).toBe(true);
    offerUnreleased(false);
    expect([...AGENTS]).toEqual(["codex", "claude"]);
    expect(isOffered("opencode")).toBe(false);
  });

  it("off, an engine with OpenCode's adapter lists no row for it and makes no bot on it", async () => {
    const { adapter } = openCode({ found: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(rowOf(shell)).toBeUndefined();
    expect(
      (shell.subscriptions as ShellSubscription[]).some((each) => each.agent === "opencode"),
    ).toBe(false);
    const made = await send(peer, "command", "bot.create", {
      name: "Otto",
      job: "Helps.",
      agent: "opencode",
    });
    expect(made).toMatchObject({ ok: false, reason: NOT_OFFERED_LINE });
  });
});

describe("OpenCode, offered", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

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

  it("there: its sign-in unknown, its models listed, and its sign-in left to its own command", async () => {
    const { adapter } = openCode({ found: true, models: MODELS }, []);
    const { peer, setUp } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "unknown",
      modelsListed: true,
      signInCommand: "opencode auth login",
      canSignIn: false,
    });
    expect(row.models.map((model) => model.id)).toEqual(["bravo/small", "bravo/large"]);
    for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
      const asked = await send(peer, "call", kind, { agent: "opencode" });
      expect(asked, kind).toMatchObject({
        ok: true,
        value: { result: "failed", reason: "not-supported" },
      });
    }
    expect(setUp.started).toEqual([]);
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

  it("a bot on it runs on the chosen model, with no permission mode, and opens anew on another", async () => {
    const { adapter, opened, agent } = openCode({ found: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello ", "there."] }],
      [{ type: "say", pieces: ["Still here."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const made = await send(peer, "command", "bot.create", {
      name: "Otto",
      job: "Helps.",
      agent: "opencode",
      permissions: "ask",
    });
    expect(made).toMatchObject({ ok: true });
    const botId = (made.made as string[])[0]!;
    await shellWith(peer, (frame) =>
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    const task = await send(peer, "command", "task.create", { botId, title: "Plan" });
    const taskId = (task.made as string[])[0]!;

    // No model chosen: nothing is sent.
    const refused = await send(peer, "command", "message.send", { taskId, text: "Hello" });
    expect(refused).toMatchObject({ ok: false, reason: CHOICE_NEEDED_LINE });
    expect(opened).toEqual([]);

    expect(
      await send(peer, "command", "bot.update", { botId, model: "bravo/small" }),
    ).toMatchObject({ ok: true });
    peer.send({ t: "follow", stream: "task", taskId });
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    await until(
      peer,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as { kind: string; payload: Frame }[]).some(
          (event) => event.kind === "turn.ended",
        ),
    );
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ model: "bravo/small", fast: false });
    expect(opened[0]!.permissionMode).toBeUndefined();
    expect(opened[0]!.resumeSessionId).toBeUndefined();
    expect(opened[0]!.instructions).toContain("Helps.");
    // Its own settings say what it asks: it is never told it asks first.
    expect(opened[0]!.instructions).not.toContain(ASKS_FIRST_TEXT);

    // Another model: the session opens anew on the same conversation.
    expect(
      await send(peer, "command", "bot.update", { botId, model: "bravo/large" }),
    ).toMatchObject({ ok: true });
    expect(await send(peer, "command", "message.send", { taskId, text: "Again" })).toMatchObject({
      ok: true,
    });
    await until(peer, () => opened.length === 2 && agent.started.length === 2);
    expect(opened[1]).toMatchObject({ model: "bravo/large", resumeSessionId: "ses_one" });
    expect(opened[1]!.permissionMode).toBeUndefined();
  });
});
