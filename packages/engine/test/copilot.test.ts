// GitHub Copilot on an engine that offers it: the check-only switch turns it on here, as no
// released build does yet. Its row has its own install line and sign-in command, never another
// program's; its sign-in opens its page here or goes by a code; it runs on one
// subscription; a bot on it starts on Copilot's own model and is held to its mode. A message whose
// first word is a slash command is never sent to it, whoever sends it. No program is started: the
// adapter here is a stand-in with the Copilot adapter's own capabilities, and the look's answer is
// the test's.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AcpAdapter,
  COPILOT,
  COPILOT_SIGN_IN,
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type DeviceSignIn,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { COPILOT_LINES, signInNeededLine } from "../src/agents/installers.ts";
import { SIGN_IN_DONE_WAIT_MS } from "../src/agents/setup.ts";
import {
  SIGN_IN_LOOK_MS,
  startEngine,
  type EngineRecord,
  type Payload,
  type ShellAgent,
} from "../src/index.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  isOffered,
  NOT_OFFERED_LINE,
  offerUnreleased,
  SLASH_COMMAND_LINES,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

/** Its models, as its look lists them from a session: gpt-5-mini is its own current one. */
const MODELS = [
  { id: "claude-haiku-4.5", name: "claude-haiku-4.5", isDefault: false, efforts: [], fast: false },
  { id: "gpt-5-mini", name: "gpt-5-mini", isDefault: true, efforts: [], fast: false },
];

const LINE = "Copilot bots don't take slash commands. Start your message with a word.";

/** The Copilot adapter's own capabilities, read from it: nothing is started for that. */
const CAPABILITIES = new AcpAdapter({ agent: COPILOT, version: "0.0.0-test" }).capabilities();

/** A sign-in by a page and a code that waits; both are made up. */
const DEVICE: DeviceSignIn = {
  url: "https://github.com/login/device",
  code: "MADE-UPBB",
  ended: new Promise(() => {}),
  exited: Promise.resolve(),
  stop: async () => {},
};

/** Copilot as the engine sees it: the adapter's capabilities, a look, and scripted turns. */
function copilot(look: AgentLook, turns: ScriptStep[][]) {
  const agent = new ScriptedAgent({ turns, sessionId: "ses_copilot", capabilities: CAPABILITIES });
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "copilot",
    capabilities: () => agent.capabilities(),
    look: async () => look,
    deviceSignIn: async () => ({ started: DEVICE }),
    signInLaunch: async ({ env, cwd }) => ({
      command: join(env.PATH!, "copilot"),
      args: COPILOT_SIGN_IN,
      cwd,
      env: { ...env },
    }),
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
      const { promise: exited, resolve } = Promise.withResolvers<{
        code: null;
        signal: "SIGTERM";
        started: true;
      }>();
      const end = async () => resolve({ code: null, signal: "SIGTERM", started: true });
      return { exited, end };
    },
  };
}

async function engineWith(adapter: AgentAdapter) {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const path = tempDir("path-");
  writeFileSync(join(path, "copilot"), "#!/bin/sh\nexit 3\n");
  chmodSync(join(path, "copilot"), 0o755);
  const clock = manualClock();
  const engine = await startEngine({
    home: join(tempDir("engine-copilot-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["copilot", adapter]]),
    env: { PATH: path },
    clock,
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
  return { engine, peer, setUp, fetched, clock };
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const id = `copilot-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => frame.t === answer && frame.id === id);
}

const shellWith = (peer: Peer, match: (frame: Frame) => boolean) =>
  until(peer, (frame) => frame.t === "shell" && match(frame));

const rowOf = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((row) => row.agent === "copilot");

const settled = (frame: Frame) => {
  const row = rowOf(frame);
  return row !== undefined && row.state !== "looking";
};

describe("GitHub Copilot, not offered", () => {
  it("is known to this engine and offered by no released build", () => {
    expect([...AGENTS]).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(isOffered("copilot")).toBe(false);
    offerUnreleased(true);
    expect(isOffered("copilot")).toBe(true);
    offerUnreleased(false);
    expect(isOffered("copilot")).toBe(false);
  });

  it("an engine with its adapter lists no row, subscription, install or sign-in for it, makes no bot on it and runs nothing", async () => {
    const { adapter, opened } = copilot({ found: true, signedIn: true, models: MODELS }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(shell.offered).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(rowOf(shell)).toBeUndefined();
    expect(
      (shell.subscriptions as ShellSubscription[]).some((each) => each.agent === "copilot"),
    ).toBe(false);
    const made = await send(peer, "command", "bot.create", {
      name: "Cora",
      job: "Helps.",
      agent: "copilot",
    });
    expect(made).toMatchObject({ ok: false, reason: NOT_OFFERED_LINE });
    for (const kind of ["agent.install", "agent.sign-in", "agent.sign-in.away"]) {
      const asked = await send(peer, "call", kind, { agent: "copilot" });
      expect(asked, kind).not.toMatchObject({ ok: true, value: { result: "started" } });
    }
    expect(setUp.started).toEqual([]);
    expect(fetched).toEqual([]);
    expect(opened).toEqual([]);
  });
});

describe("GitHub Copilot, offered", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

  it("#5467: not on this computer: the engine offers to install it, from its maker's own address", async () => {
    const { adapter } = copilot({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: COPILOT_LINES.posix,
      canInstall: true,
      signInCommand: "copilot login",
      canSignIn: false,
      installing: false,
    });
    expect(COPILOT_LINES).toEqual({
      posix: "curl -fsSL https://gh.io/copilot-install | VERSION=v1.0.129 bash",
      windows: "npm.cmd install -g @github/copilot@1",
    });
    expect(fetched).toEqual([]);
    const asked = await send(peer, "call", "agent.install", { agent: "copilot" });
    expect(asked).toMatchObject({
      ok: true,
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetched).toEqual(["https://gh.io/copilot-install"]);
    expect(setUp.started).toEqual([]);
  });

  it("#5467: there: signed in, signed out or not known, as its look says, and its sign-in opened here or by a code", async () => {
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
      const { adapter } = copilot(look, []);
      const { peer, setUp } = await engineWith(adapter);
      const row = rowOf(await shellWith(peer, settled))!;
      // An app that doesn't know `signsInBy` has its command to show.
      expect(row, state).toMatchObject({
        state,
        signInCommand: "copilot login",
        canSignIn: false,
        signsInBy: "page",
      });
      const agent = { agent: "copilot" };
      const by = signedIn === true ? "already" : "started";
      const here = await send(peer, "call", "agent.sign-in", agent);
      expect(here.value, state).toMatchObject({ result: by });
      expect(setUp.started, state).toMatchObject(by === "started" ? [{ args: ["login"] }] : []);
      await send(peer, "call", "agent.sign-in.stop", agent);
      const { value } = await send(peer, "call", "agent.sign-in.away", agent);
      expect(value, state).toMatchObject(
        by === "already"
          ? { result: "already" }
          : { result: "started", way: "device", url: DEVICE.url, code: DEVICE.code },
      );
    }
  });

  it("#5467: on a computer with no key store, no sign-in starts and the answer says so", async () => {
    const { adapter } = copilot({ found: true, signedIn: false }, []);
    const { peer, setUp } = await engineWith({ ...adapter, lacksKeyStore: async () => true });
    await shellWith(peer, settled);
    for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
      const { value } = await send(peer, "call", kind, { agent: "copilot" });
      expect(value, kind).toEqual({ result: "failed", reason: "no-key-store" });
    }
    expect(setUp.started).toEqual([]);
  });

  it("#5467: after the code, only its own look says it is signed in: it waits, then didn't finish", async () => {
    const look = { signedIn: false, made: 0 };
    const ends: ((end: "completed" | "failed") => void)[] = [];
    const { adapter } = copilot({ found: true }, []);
    const { peer, clock } = await engineWith({
      ...adapter,
      look: async () => {
        look.made += 1;
        return { found: true, signedIn: look.signedIn };
      },
      async deviceSignIn() {
        const { promise: ended, resolve } = Promise.withResolvers<"completed" | "failed">();
        ends.push(resolve);
        return { started: { ...DEVICE, ended } };
      },
    });
    await shellWith(peer, settled);
    const start = () => send(peer, "call", "agent.sign-in.away", { agent: "copilot" });
    const row = (match: (row: ShellAgent) => boolean) =>
      shellWith(peer, (frame) => match(rowOf(frame)!));

    /** Does `act`, and waits for the look it leads to and what the engine makes of it. */
    const looks = async (act: () => void) => {
      const before = look.made;
      act();
      await vi.waitFor(() => expect(look.made).toBeGreaterThan(before));
      await new Promise((resolve) => setTimeout(resolve, 20));
    };

    // It says it completed and its look doesn't: still waiting, then over.
    await start();
    await looks(() => ends[0]!("completed"));
    clock.advance(SIGN_IN_DONE_WAIT_MS - 1);
    expect((await send(peer, "call", "agents.look", {})).value).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ agent: "copilot", signingIn: true, lastSignIn: null }),
      ]),
    });
    clock.advance(1);
    await row((each) => each.lastSignIn === "failed" && !each.signingIn);

    // The look says so a moment after: signed in.
    await start();
    await looks(() => ends[1]!("completed"));
    look.signedIn = true;
    await looks(() => clock.advance(SIGN_IN_LOOK_MS));
    await row((each) => each.state === "ready" && each.lastSignIn === "finished");
  });

  it("lists the models its look gave, its own marked, and runs on one subscription", async () => {
    const { adapter } = copilot({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toContain("copilot");
    const row = rowOf(shell)!;
    // Its adapter can hold ask first, but the offer waits until it is checked on the real program.
    expect(CAPABILITIES.permissionModes).toEqual(["ask", "full-access"]);
    expect(row.canAskFirst).toBe(false);
    expect(row.models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
      { id: "claude-haiku-4.5", isDefault: false },
      { id: "gpt-5-mini", isDefault: true },
    ]);
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "copilot", agent: "copilot", isDefault: true }),
    );
    const added = await send(peer, "command", "subscription.add", {
      agent: "copilot",
      name: "Work",
    });
    expect(added).toMatchObject({
      ok: false,
      reason: "GitHub Copilot has one subscription on each computer.",
    });
  });

  /** A ready bot on Copilot made over `peer`, and a task of it followed. */
  async function botOn(peer: Peer, more: Frame = {}) {
    const made = await send(peer, "command", "bot.create", {
      name: "Cora",
      job: "Helps.",
      agent: "copilot",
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

  it("a new bot that asks first starts on Copilot's own model, held to ask and told so", async () => {
    const { adapter, opened } = copilot({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId, bot } = await botOn(peer, {
      permissions: "ask",
      instructions: "Answer in short words.",
    });
    expect(bot.model).toBe("gpt-5-mini");
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    await ended(peer);
    expect(opened[0]).toMatchObject({ model: "gpt-5-mini", permissionMode: "ask" });
    expect(opened[0]!.instructions).toContain(ASKS_FIRST_TEXT);
    // Copilot reads the bot's AGENTS.md itself: the engine doesn't hand it over again.
    expect(opened[0]!.instructions).not.toContain("Answer in short words.");
  });

  it("a bot at full access is held to it", async () => {
    const { adapter, opened } = copilot({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer, { permissions: "full" });
    await send(peer, "command", "message.send", { taskId, text: "Hello" });
    await ended(peer);
    expect(opened[0]).toMatchObject({ permissionMode: "full-access" });
  });

  it("a person's message whose first word is a slash command is refused, kept nowhere; a path goes", async () => {
    const { adapter, opened } = copilot({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Looking."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId, taskId } = await botOn(peer);
    for (const text of ["/allow-all", "  /YOLO please", "/compact"])
      expect(await send(peer, "command", "message.send", { taskId, text }), text).toMatchObject({
        ok: false,
        reason: LINE,
      });
    expect(
      await send(peer, "command", "task.create", { botId, title: "", text: "/allow-all" }),
    ).toMatchObject({ ok: false, reason: LINE });
    expect(opened).toEqual([]);
    expect(
      await send(peer, "command", "message.send", { taskId, text: "/etc/hosts has a bad line" }),
    ).toMatchObject({ ok: true });
    await ended(peer);
    expect(opened).toHaveLength(1);
  });

  it("a turn it refuses for want of a sign-in says to run its own sign-in", async () => {
    expect(signInNeededLine("copilot")).toBe("GitHub Copilot isn't signed in.");
  });
});

describe("a slash command sent to a Copilot bot by another bot or a routine", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

  const commit = (record: EngineRecord, kind: string, payload: Payload) =>
    record.commit({ id: randomUUID(), kind, payload, at: 5000 });
  const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
  const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;

  /** A record with Codex's `bot-1`, a ready Copilot bot with its model, and a task of each. */
  function record() {
    const path = recordPath();
    const made = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription,
         model, model_subscription)
       VALUES ('cp', 'Cora', 'null', 'copilot', 'ask', 1, 'ready', 'copilot', 'gpt-5-mini', 'copilot')`,
    ).run();
    const codexTask = madeId(commit(made, "task.create", { botId: "bot-1", title: "Codex" }));
    const counts = () =>
      ["tasks", "messages", "turns"].map((table) =>
        Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n),
      );
    return { record: made, db, codexTask, counts };
  }

  it("a task another bot starts is refused with the line, nothing kept; words first go", () => {
    const { record: r, codexTask, counts } = record();
    const before = counts();
    const by = { botId: "bot-1", taskId: codexTask };
    expect(
      refusal(commit(r, "task.start", { botId: "cp", text: "/allow-all", startedBy: by })),
    ).toBe(LINE);
    expect(counts()).toEqual(before);
    expect(
      refusal(commit(r, "task.start", { botId: "cp", text: "Please help", startedBy: by })),
    ).toBeNull();
  });

  it("a routine's Run now is refused, and its due run kept as failed with the line, nothing sent", () => {
    const { record: r, counts } = record();
    const at = 10_000_000;
    const created = commit(r, "checkin.create", {
      botId: "cp",
      name: "Morning",
      text: "/autopilot on",
      schedule: { kind: "every", ms: 3_600_000, anchor: at },
    });
    expect(refusal(created)).toBeNull();
    const checkIn = created.events[0]?.payload.checkIn as { id: string; nextRunAt: number };
    const before = counts();
    expect(refusal(commit(r, "checkin.run", { checkInId: checkIn.id }))).toBe(LINE);
    const due = checkIn.nextRunAt;
    const fired = r.commit({
      id: `effect:checkin:${checkIn.id}:${due}`,
      kind: "checkin.fire",
      payload: { checkInId: checkIn.id, slot: due },
      at: due,
    });
    const ran = fired.events.find((event) => event.kind === "checkin.ran")?.payload as {
      run: { status: string; reason: string; taskId: string | null; turnId: string | null };
    };
    const { taskId } = ran.run;
    expect(ran.run).toMatchObject({ status: "failed", reason: LINE, turnId: null });
    // No turn, and nothing of the routine's message: a chat with the one line that says why (#9532).
    expect(fired.events.map((event) => event.kind)).toEqual([
      "task.created",
      "message.sent",
      "checkin.ran",
    ]);
    expect(counts()).toEqual([before[0]! + 1, before[1]! + 1, before[2]!]);
    expect(r.snapshot(taskId!).messages.map(({ role, text }) => [role, text])).toEqual([
      [
        "system",
        "“Morning” didn't run: Its message starts with a slash command, which Cora doesn't take. Change it in Routines to start with a word.",
      ],
    ]);
  });

  it("names only Copilot", () => {
    expect(SLASH_COMMAND_LINES).toEqual({ copilot: LINE });
  });
});
