// Antigravity on an engine that offers it: the check-only switch turns it on here, as no released
// build does yet. Its row has its maker's own install line, which the engine only shows, and its
// own sign-in command, which the person runs; it runs on one subscription; a bot on it starts on
// Antigravity's own model, is held to its mode and offered no asking first yet. A message whose
// first word is a slash command is never sent to it, whoever sends it. The adapter is a stand-in
// with the Antigravity adapter's own capabilities, and the look's answer is the test's; one check
// runs the adapter itself on a made-up program named `agy` that is an editor's launcher.
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  AcpAdapter,
  ANTIGRAVITY,
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { installLine, signInCommand, signInNeededLine } from "../src/agents/installers.ts";
import { SIGN_INS } from "../src/agents/setup.ts";
import { startEngine, type EngineRecord, type Payload, type ShellAgent } from "../src/index.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  isOffered,
  KNOWN_AGENTS,
  NOT_OFFERED_LINE,
  offerUnreleased,
  SLASH_COMMAND_LINES,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Its models, as its look lists them from a session: gemini-neon is its own current one. */
const MODELS = [
  { id: "gemini-helium", name: "gemini-helium", isDefault: false, efforts: [], fast: false },
  { id: "gemini-neon", name: "gemini-neon", isDefault: true, efforts: [], fast: false },
];

const LINE = "Antigravity bots don't take slash commands. Start your message with a word.";

/** Its maker's own install line for macOS and Linux. */
const INSTALL = "curl -fsSL https://antigravity.google/cli/install.sh | bash";

/** The Antigravity adapter's own capabilities, read from it: nothing is started for that. */
const CAPABILITIES = new AcpAdapter({ agent: ANTIGRAVITY, version: "0.0.0-test" }).capabilities();

/** Antigravity as the engine sees it: the adapter's capabilities, a look, and scripted turns. */
function antigravity(look: AgentLook, turns: ScriptStep[][]) {
  const agent = new ScriptedAgent({ turns, sessionId: "agy-1", capabilities: CAPABILITIES });
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "antigravity",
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

/** An engine with `adapter` for Antigravity; its agents' PATH has `agy` (`program`) alone. */
async function engineWith(adapter: AgentAdapter, program = "#!/bin/sh\nexit 3\n") {
  const setUp = setUpStand();
  const fetched: string[] = [];
  const path = tempDir("path-");
  writeFileSync(join(path, "agy"), program);
  chmodSync(join(path, "agy"), 0o755);
  const engine = await startEngine({
    home: join(tempDir("engine-antigravity-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["antigravity", adapter]]),
    env: { PATH: path },
    clock: manualClock(),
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
  const id = `antigravity-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => frame.t === answer && frame.id === id);
}

const shellWith = (peer: Peer, match: (frame: Frame) => boolean) =>
  until(peer, (frame) => frame.t === "shell" && match(frame));

const rowOf = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((row) => row.agent === "antigravity");

const settled = (frame: Frame) => {
  const row = rowOf(frame);
  return row !== undefined && row.state !== "looking";
};

describe("Antigravity, not offered", () => {
  it("#6989: is known to this engine and offered by no released build", () => {
    expect(KNOWN_AGENTS).toContain("antigravity");
    expect([...AGENTS]).not.toContain("antigravity");
    expect(isOffered("antigravity")).toBe(false);
    offerUnreleased(true);
    expect(isOffered("antigravity")).toBe(true);
    offerUnreleased(false);
    expect(isOffered("antigravity")).toBe(false);
  });

  it("#6989: has its own sign-in, `agy login`, and its maker's own install line for each system", () => {
    for (const platform of ["darwin", "linux"] as const)
      expect(signInCommand("antigravity", platform)).toBe("agy login");
    expect(signInCommand("antigravity", "win32")).toBe(
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& agy login"',
    );
    expect(SIGN_INS.antigravity).toEqual({ program: "agy", args: ["login"], homeVariable: null });
    for (const platform of ["darwin", "linux"] as const)
      expect(installLine("antigravity", platform)).toBe(INSTALL);
    expect(installLine("antigravity", "win32")).toBe(
      "irm https://antigravity.google/cli/install.ps1 | iex",
    );
    expect(installLine("antigravity", "aix")).toBeUndefined();
  });

  it("#6989: an engine with its adapter lists no row, subscription, install or sign-in for it, makes no bot on it and runs nothing", async () => {
    const { adapter, opened } = antigravity({ found: true, signedIn: true, models: MODELS }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(shell.offered).not.toContain("antigravity");
    expect(rowOf(shell)).toBeUndefined();
    expect(
      (shell.subscriptions as ShellSubscription[]).some((each) => each.agent === "antigravity"),
    ).toBe(false);
    const made = await send(peer, "command", "bot.create", {
      name: "Ada",
      job: "Helps.",
      agent: "antigravity",
    });
    expect(made).toMatchObject({ ok: false, reason: NOT_OFFERED_LINE });
    for (const kind of ["agent.install", "agent.sign-in", "agent.sign-in.away"]) {
      const asked = await send(peer, "call", kind, { agent: "antigravity" });
      expect(asked, kind).not.toMatchObject({ ok: true, value: { result: "started" } });
    }
    expect(setUp.started).toEqual([]);
    expect(fetched).toEqual([]);
    expect(opened).toEqual([]);
  });
});

describe("Antigravity, offered", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

  it("#6989: not on this computer: its row shows its maker's own install line, which the engine doesn't run", async () => {
    const { adapter } = antigravity({ found: false }, []);
    const { peer, setUp, fetched } = await engineWith(adapter);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({
      state: "not-found",
      installCommand: INSTALL,
      canInstall: false,
      signInCommand: "agy login",
      canSignIn: false,
      installing: false,
    });
    const asked = await send(peer, "call", "agent.install", { agent: "antigravity" });
    expect(asked).toMatchObject({
      ok: true,
      value: { result: "failed", reason: "not-supported" },
    });
    expect(fetched).toEqual([]);
    expect(setUp.started).toEqual([]);
  });

  it("#6989: there: signed in, signed out or not known, as its look says; its sign-in is `agy login`, the person's own", async () => {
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
      const { adapter } = antigravity(look, []);
      const { peer, setUp } = await engineWith(adapter);
      const row = rowOf(await shellWith(peer, settled))!;
      expect(row, state).toMatchObject({ state, signInCommand: "agy login", canSignIn: false });
      expect(row, state).not.toHaveProperty("signsInBy");
      for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
        const asked = await send(peer, "call", kind, { agent: "antigravity" });
        expect(asked, `${state} ${kind}`).not.toMatchObject({
          ok: true,
          value: { result: "started" },
        });
      }
      expect(setUp.started, state).toEqual([]);
    }
  });

  it("#6989: lists the models its look gave, its own marked, runs on one subscription, and offers no asking first yet", async () => {
    const { adapter } = antigravity({ found: true, signedIn: true, models: MODELS }, []);
    const { peer } = await engineWith(adapter);
    const shell = await shellWith(peer, settled);
    expect(shell.offered).toContain("antigravity");
    const row = rowOf(shell)!;
    // Its adapter can hold ask first, but the offer waits until it is checked on the real program.
    expect(CAPABILITIES.permissionModes).toEqual(["ask", "full-access"]);
    expect(row.canAskFirst).toBe(false);
    expect(row.models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
      { id: "gemini-helium", isDefault: false },
      { id: "gemini-neon", isDefault: true },
    ]);
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "antigravity", agent: "antigravity", isDefault: true }),
    );
    const added = await send(peer, "command", "subscription.add", {
      agent: "antigravity",
      name: "Work",
    });
    expect(added).toMatchObject({
      ok: false,
      reason: "Antigravity has one subscription on each computer.",
    });
  });

  /** A ready bot on Antigravity made over `peer`, and a task of it followed. */
  async function botOn(peer: Peer, more: Frame = {}) {
    const made = await send(peer, "command", "bot.create", {
      name: "Ada",
      job: "Helps.",
      agent: "antigravity",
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

  it("#6989: a new bot that asks first starts on Antigravity's own model, held to ask and told so", async () => {
    const { adapter, opened } = antigravity({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId, bot } = await botOn(peer, {
      permissions: "ask",
      instructions: "Answer in short words.",
    });
    expect(bot.model).toBe("gemini-neon");
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    await ended(peer);
    expect(opened[0]).toMatchObject({ model: "gemini-neon", permissionMode: "ask" });
    expect(opened[0]!.instructions).toContain(ASKS_FIRST_TEXT);
    // Antigravity reads the bot's AGENTS.md itself: the engine doesn't hand it over again.
    expect(opened[0]!.instructions).not.toContain("Answer in short words.");
  });

  it("#6989: a bot at full access is held to it", async () => {
    const { adapter, opened } = antigravity({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Hello."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer, { permissions: "full" });
    await send(peer, "command", "message.send", { taskId, text: "Hello" });
    await ended(peer);
    expect(opened[0]).toMatchObject({ permissionMode: "full-access" });
  });

  it("#6989: a person's message whose first word is a slash command is refused, kept nowhere; a path goes", async () => {
    const { adapter, opened } = antigravity({ found: true, signedIn: true, models: MODELS }, [
      [{ type: "say", pieces: ["Looking."] }],
    ]);
    const { peer } = await engineWith(adapter);
    await shellWith(peer, settled);
    const { botId, taskId } = await botOn(peer);
    for (const text of ["/usage", "  /Model gemini-helium", "/auto"])
      expect(await send(peer, "command", "message.send", { taskId, text }), text).toMatchObject({
        ok: false,
        reason: LINE,
      });
    expect(
      await send(peer, "command", "task.create", { botId, title: "", text: "/usage" }),
    ).toMatchObject({ ok: false, reason: LINE });
    expect(opened).toEqual([]);
    expect(
      await send(peer, "command", "message.send", { taskId, text: "/etc/hosts has a bad line" }),
    ).toMatchObject({ ok: true });
    await ended(peer);
    expect(opened).toHaveLength(1);
  });

  it("#6989: a turn it refuses for want of a sign-in says to sign in to it", () => {
    expect(signInNeededLine("antigravity")).toBe("Antigravity isn't signed in.");
  });

  it("#6989: an editor's launcher named agy is no Antigravity: its row says it isn't there, and only its version was asked", async () => {
    const fake = fileURLToPath(
      new URL("../../agents/test/acp/fake-antigravity.mjs", import.meta.url),
    );
    const log = join(tempDir("agy-log-"), "starts");
    const program = `#!/bin/sh\nFAKE_AGY_LAUNCHER=1 FAKE_AGY_LOG='${log}' exec '${process.execPath}' '${fake}' "$@"\n`;
    const real = new AcpAdapter({ agent: ANTIGRAVITY, version: "1" });
    const { peer, setUp } = await engineWith(real, program);
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({ state: "not-found", installCommand: INSTALL, canInstall: false });
    const starts = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    expect(starts.length).toBeGreaterThan(0);
    expect(new Set(starts)).toEqual(new Set(["--version"]));
    expect(setUp.started).toEqual([]);
  });
});

describe("a slash command sent to an Antigravity bot by another bot or a routine", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

  const commit = (record: EngineRecord, kind: string, payload: Payload) =>
    record.commit({ id: randomUUID(), kind, payload, at: 5000 });
  const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
  const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;

  /** A record with Codex's `bot-1`, a ready Antigravity bot with its model, and a task of each. */
  function record() {
    const path = recordPath();
    const made = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription,
         model, model_subscription)
       VALUES ('ag', 'Ada', 'null', 'antigravity', 'ask', 1, 'ready', 'antigravity', 'gemini-neon',
         'antigravity')`,
    ).run();
    const codexTask = madeId(commit(made, "task.create", { botId: "bot-1", title: "Codex" }));
    const counts = () =>
      ["tasks", "messages", "turns"].map((table) =>
        Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n),
      );
    return { record: made, codexTask, counts };
  }

  it("#6989: a task another bot starts is refused with the line, nothing kept; words first go", () => {
    const { record: r, codexTask, counts } = record();
    const before = counts();
    const by = { botId: "bot-1", taskId: codexTask };
    expect(refusal(commit(r, "task.start", { botId: "ag", text: "/usage", startedBy: by }))).toBe(
      LINE,
    );
    expect(counts()).toEqual(before);
    expect(
      refusal(commit(r, "task.start", { botId: "ag", text: "Please help", startedBy: by })),
    ).toBeNull();
  });

  it("#6989: a routine's Run now is refused, and its due run kept as failed with the line, nothing sent", () => {
    const { record: r, counts } = record();
    const at = 10_000_000;
    const created = commit(r, "checkin.create", {
      botId: "ag",
      name: "Morning",
      text: "/usage",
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
    expect(ran.run).toMatchObject({ status: "failed", reason: LINE, taskId: null, turnId: null });
    expect(counts()).toEqual(before);
  });

  it("#6989: names Antigravity's own line beside Copilot's", () => {
    expect(SLASH_COMMAND_LINES.antigravity).toBe(LINE);
    expect(Object.keys(SLASH_COMMAND_LINES).sort()).toEqual(["antigravity", "copilot"]);
  });
});
