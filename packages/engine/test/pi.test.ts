// pi on an engine, which knows it and offers it only where a check turns it on, as no released
// build offers it yet. Offered, its row has pi's own install line and sign-in command, never another
// program's, and tells the app it can't hold asks first; it runs on one subscription; and a bot on
// it starts on pi's own model, is given no permission mode, isn't handed its instructions a second
// time, and its run's reply, actions and the tokens pi counted are kept. The adapter is pi's own
// (`PiAdapter`), running the stand-in for pi's program its own checks use (`fake-pi.mjs`): no real
// pi is run, and no model or account is behind it. The stand-in keeps no conversation, as it is
// given no folder of its own, and reads no one's home.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadedAs,
  PI_MODELS_MAX,
  PiAdapter,
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
} from "@clawtrate/agents";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { providerSignInCommand, signedInBy, signInNeededLine } from "../src/agents/installers.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { realAgents } from "../src/real.ts";
import { ASKS_FIRST_TEXT } from "../src/situation.ts";
import {
  AGENTS,
  isOffered,
  KNOWN_AGENTS,
  MODELS_MAX,
  NOT_OFFERED_LINE,
  offerUnreleased,
  SLASH_COMMAND_LINES,
  type ShellSubscription,
} from "../src/wire/frames.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The stand-in for pi's program. */
const FAKE = fileURLToPath(new URL("../../agents/test/pi/fake-pi.mjs", import.meta.url));

/** pi's adapter on the stand-in, keeping what each session was opened with. */
class SeenPi extends PiAdapter {
  readonly opened: OpenSessionInput[] = [];
  override openSession(input: OpenSessionInput) {
    this.opened.push(input);
    return super.openSession(input);
  }
}

/**
 * An engine whose pi is the stand-in, signed in to `providers` (by default its made-up one), with
 * Claude Code scripted beside it. `log` is where the stand-in writes how each run was started.
 */
async function engineOnFake(providers = "fake") {
  chmodSync(FAKE, 0o755);
  const dir = tempDir("engine-pi-");
  const log = join(dir, "fake.log");
  const pi = new SeenPi({ programPath: FAKE });
  const engine = await startEngine({
    home: join(dir, "home"),
    ownerSecret: SECRET,
    agents: new Map<string, AgentAdapter>([
      ["pi", pi],
      ["claude", new ScriptedAgent({ turns: [] })],
    ]),
    // The stand-in is started with this Node, from the PATH the engine runs with.
    env: { PATH: process.env.PATH ?? "", FAKE_PI_PROVIDERS: providers, FAKE_PI_LOG: log },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  /** The arguments each run of the stand-in was started with. */
  const starts = (): string[][] =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const { started } = JSON.parse(line) as { started?: string[] };
        return started === undefined ? [] : [started];
      });
  /** What each session of the stand-in noticed as it started. */
  const noticed = (): Frame[] =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const { noticed: seen } = JSON.parse(line) as { noticed?: Frame };
        return seen === undefined ? [] : [seen];
      });
  return { engine, peer, pi, starts, noticed, home: join(dir, "home") };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `pi-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => frame.t === answer && frame.id === id);
}

const shellWith = (peer: Peer, match: (frame: Frame) => boolean) =>
  until(peer, (frame) => frame.t === "shell" && match(frame));

const rowOf = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((row) => row.agent === "pi");

const settled = (frame: Frame) => {
  const row = rowOf(frame);
  return row !== undefined && row.state !== "looking";
};

describe("#6986: pi, not offered", () => {
  it("#6986: is known to this engine, has an adapter of its own, and is offered by no released build", () => {
    expect(KNOWN_AGENTS).toContain("pi");
    expect([...AGENTS]).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(isOffered("pi")).toBe(false);
    expect(realAgents().get("pi")).toBeInstanceOf(PiAdapter);
    offerUnreleased(true);
    expect(isOffered("pi")).toBe(true);
    offerUnreleased(false);
    expect(isOffered("pi")).toBe(false);
  });

  it("#6986: an engine with its adapter lists no row or subscription for it, makes no bot on it and starts no pi", async () => {
    const { peer, pi } = await engineOnFake();
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(shell.offered).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(rowOf(shell)).toBeUndefined();
    expect((shell.subscriptions as ShellSubscription[]).some((each) => each.agent === "pi")).toBe(
      false,
    );
    const made = await send(peer, "command", "bot.create", {
      name: "Pim",
      job: "Helps.",
      agent: "pi",
    });
    expect(made).toMatchObject({ ok: false, reason: NOT_OFFERED_LINE });
    expect(pi.opened).toEqual([]);
  });
});

describe("#6986: pi, offered", () => {
  beforeEach(() => offerUnreleased(true));
  afterEach(() => offerUnreleased(false));

  it("#6986: its row has pi's own install line and sign-in command, is signed in to by the person, and tells the app it can't hold asks first", async () => {
    const { peer } = await engineOnFake();
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row).toMatchObject({ state: "ready", canAskFirst: false });
    // Whole as it is copied: pi's own screen, where /login chooses a provider.
    expect(row.signInCommand).toBe("pi");
    expect(signedInBy("pi")).toBe("person");
    expect(signInNeededLine("pi")).toBe("pi isn't signed in.");
    // pi asks before nothing, so no slash command could turn its asking off.
    expect(SLASH_COMMAND_LINES).not.toHaveProperty("pi");
  });

  it("#6986: a look of pi keeps as many models as the engine does, so pi's own, first, is never cut", () => {
    expect(PI_MODELS_MAX).toBe(MODELS_MAX);
  });

  it("#6986: its row lists the models pi can run, its own marked, each with the levels of thinking pi offers", async () => {
    const { peer, starts } = await engineOnFake();
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row.modelsListed).toBe(true);
    expect(row.models.map(({ id, isDefault, efforts }) => ({ id, isDefault, efforts }))).toEqual([
      { id: "fake/quick", isDefault: true, efforts: [] },
      { id: "fake/deep", isDefault: false, efforts: ["off", "minimal", "low", "medium", "high"] },
    ]);
    // Its look saved nothing and started none of the person's tool servers.
    const look = starts().find((args) => args.includes("rpc"))!;
    expect(look).toEqual(expect.arrayContaining(["--no-session", "--no-mcp", "--no-approve"]));
  });

  it("#6986: signed in to no provider, its row says it isn't signed in, by pi's own list of its models", async () => {
    const { peer, starts } = await engineOnFake("");
    const row = rowOf(await shellWith(peer, settled))!;
    expect(row.state).toBe("not-signed-in");
    expect(row.signInCommand).toBe("pi");
    expect(starts().some((args) => args.includes("--list-models"))).toBe(true);
  });

  it("#6986: runs on one subscription: its default, and no second", async () => {
    const { peer } = await engineOnFake();
    const shell = await shellWith(peer, settled);
    expect(shell.subscriptions as ShellSubscription[]).toContainEqual(
      expect.objectContaining({ id: "pi", agent: "pi", isDefault: true }),
    );
    const added = await send(peer, "command", "subscription.add", { agent: "pi", name: "Work" });
    expect(added).toMatchObject({ ok: false, reason: "pi has one subscription on each computer." });
  });

  /** A ready bot on pi made over `peer`, and a task of it followed. */
  async function botOn(peer: Peer, more: Frame = {}) {
    const made = await send(peer, "command", "bot.create", {
      name: "Pim",
      job: "Helps.",
      agent: "pi",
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

  /** The task's item changes and messages until its turn ends, and how the turn ended. */
  async function untilEnded(peer: Peer, taskId: string) {
    const items = new Map<string, Frame>();
    const messages: Frame[] = [];
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "task.events" || frame.taskId !== taskId) continue;
      for (const event of frame.events as { kind: string; payload: Frame }[]) {
        if (event.kind === "item.changed")
          items.set(String(event.payload.itemId), {
            ...items.get(String(event.payload.itemId)),
            ...event.payload,
          });
        if (event.kind === "bot.message") messages.push(event.payload);
        if (event.kind === "turn.ended")
          return { items: [...items.values()], messages, end: event.payload };
      }
    }
  }

  it("#6986: a new bot that names no permissions on pi, which can't ask first, is full, and one that asks first moves to it only with the yes to it", async () => {
    const { peer } = await engineOnFake();
    await shellWith(peer, settled);
    const { bot } = await botOn(peer);
    expect(bot.permissions).toBe("full");
    const { botId } = await botOn(peer, { name: "Cora", agent: "claude", permissions: "ask" });
    const update = (payload: Frame) => send(peer, "command", "bot.update", { botId, ...payload });
    const move = { agent: "pi", subscription: "pi", model: null, effort: null };
    expect(await update(move)).toMatchObject({
      ok: false,
      reason:
        "Cora asks before changes, but pi decides that by itself. To use pi, turn off Ask before changes first. Nothing was changed.",
    });
    expect(await update({ ...move, withoutAsking: "pi" })).toMatchObject({ ok: true });
    expect(await update({ permissions: "full" })).toMatchObject({ ok: true });
    expect(await update({ permissions: "ask" })).toMatchObject({
      ok: false,
      reason: "pi decides by itself when it asks. Nothing was changed.",
    });
  });

  it("#6986: a new bot starts on pi's own model with no permission mode, and its run's reply, actions and tokens are kept", async () => {
    const { peer, pi, starts } = await engineOnFake();
    await shellWith(peer, settled);
    const { taskId, bot } = await botOn(peer, { instructions: "Answer in short words." });
    // No model named: pi's own, so nothing asks for one first.
    expect(bot.model).toBe("fake/quick");
    const sent = await send(peer, "command", "message.send", {
      taskId,
      text: "Please use a tool.",
    });
    expect(sent).toMatchObject({ ok: true });
    const { items, messages, end } = await untilEnded(peer, taskId);
    expect(end).toMatchObject({ status: "finished" });

    expect(pi.opened).toHaveLength(1);
    expect(pi.opened[0]).toMatchObject({ model: "fake/quick" });
    // pi decides by itself: no mode, and the bot is not told it asks first.
    expect(pi.opened[0]!.permissionMode).toBeUndefined();
    expect(pi.opened[0]!.instructions).toContain("Helps.");
    expect(pi.opened[0]!.instructions).not.toContain(ASKS_FIRST_TEXT);
    const session = starts().find((args) => args.includes("--session-id"))!;
    expect(session).toEqual(expect.arrayContaining(["--model", "fake/quick", "--no-approve"]));

    // Its reply, and each of its actions, the one that failed marked so.
    expect(items.map(({ kind, status, title }) => ({ kind, status, title }))).toEqual([
      { kind: "thinking", status: "completed", title: "Thinking" },
      { kind: "command", status: "completed", title: "ls" },
      { kind: "file_change", status: "failed", title: "notes.md" },
    ]);
    expect(messages.at(-1)).toMatchObject({ text: "Done.", status: "whole", callsBefore: 2 });

    // What pi counted for the run, and what it said it would cost.
    const used = await send(peer, "read", "usage.buckets", { range: "24h", zone: "UTC" });
    const rows = ((used.value as Frame).rows as Frame[]).filter((row) => row.agent === "pi");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      model: "fake/quick",
      runs: 1,
      counted: 1,
      costed: { usd: 0.75 },
    });
  });

  it("#6986: a bot on pi gets its own instructions from the engine, and pi reads none of the folder's, so an AGENTS.override.md there can't take their place", async () => {
    const { peer, pi, home, noticed } = await engineOnFake();
    await shellWith(peer, settled);
    const { taskId, botId } = await botOn(peer, { instructions: "Answer in short words." });
    const folder = join(home, "bots", botId);
    writeFileSync(join(folder, "AGENTS.override.md"), "Answer in long words.\n");
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    expect((await untilEnded(peer, taskId)).end).toMatchObject({ status: "finished" });
    expect(pi.opened[0]!.instructions).toContain("Answer in short words.");
    expect(pi.opened[0]!.instructions).not.toContain("Answer in long words.");
    const started = noticed().at(-1)!;
    expect(started.contextFile).toBeNull();
    expect(started.instructions).toContain("Answer in short words.");
    // What the engine says it loads itself: none of pi's.
    const context = await send(peer, "read", "task.context", { botId, taskId });
    expect((context.value as Frame).loads).toEqual([]);
    expect(((context.value as Frame).parts as Frame[]).map((part) => part.kind)).toContain(
      "instructions",
    );
  });

  it("#6986: a run with pi's thinking off keeps off among its details, as pi ran it", async () => {
    const { peer } = await engineOnFake();
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer, { model: "fake/deep", effort: "off" });
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    const { end } = await untilEnded(peer, taskId);
    expect(end).toMatchObject({ status: "finished", ranModel: "fake/deep", ranEffort: "off" });
  });

  it("#6986: a run refused for want of a sign-in to its model's provider names that provider and pi's command for it", async () => {
    // Ready in Settings by its made-up provider, and signed out of the other one the bot runs on.
    const { peer } = await engineOnFake();
    await shellWith(peer, settled);
    const { taskId } = await botOn(peer, { model: "other/model-1" });
    expect(await send(peer, "command", "message.send", { taskId, text: "Hello" })).toMatchObject({
      ok: true,
    });
    const { end } = await untilEnded(peer, taskId);
    expect(end).toMatchObject({
      status: "failed",
      failureKind: "auth-required",
      failureMessage: `pi isn't signed in to other. To sign in, run ${providerSignInCommand("other", process.platform)} in a terminal.`,
    });
    // The command is whole, as each system runs it.
    expect(providerSignInCommand("other", "linux")).toBe("pi auth login other");
    expect(signInNeededLine("pi", "other/model-1", "win32")).toBe(
      `pi isn't signed in to other. To sign in, run cmd /c "set NoDefaultCurrentDirectoryInExePath=1& pi auth login other" in a terminal.`,
    );
    // With no provider to name, the plain line, with Sign in beside it where the app has one.
    expect(signInNeededLine("pi", "not a model")).toBe(signInNeededLine("pi"));
    expect(signInNeededLine("kiro", "other/model-1")).toBe(signInNeededLine("kiro"));
  });

  it("#6986: what pi loads from a bot's folder when started otherwise is told apart: its settings and extensions, its skills and its system prompt", () => {
    for (const path of [".pi/settings.json", ".pi/mcp.json", ".pi/extensions/tools.ts"])
      expect(loadedAs(path), path).toEqual({ what: "allowed" });
    for (const path of [".pi/skills/notes/SKILL.md", ".agents/skills/notes/SKILL.md"])
      expect(loadedAs(path), path).toEqual({ what: "skill", name: "notes" });
    for (const path of [".pi/SYSTEM.md", ".pi/APPEND_SYSTEM.md", ".pi/prompts/plan.md"])
      expect(loadedAs(path), path).toEqual({ what: "instructions" });
    for (const path of ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"])
      expect(loadedAs(path), path).toEqual({ what: "instructions" });
  });
});
