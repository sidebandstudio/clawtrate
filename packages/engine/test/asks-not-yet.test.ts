// OpenCode where its bots can't ask before changes yet: no bot comes to ask first there, whichever
// way it would, nothing turns its setting off by itself, and one that is there already keeps its
// settings and says why when it should run. No program is started: the adapter is a stand-in that
// offers what OpenCode's own does on Windows.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  AcpAdapter,
  type AgentAdapter,
  asksNotYet,
  OPENCODE,
  ScriptedAgent,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { settingChange } from "../src/bots/own-settings.ts";
import { CAN_COME_TO_ASK, heldWhereItAsks } from "../src/bots/record.ts";
import { DECIDERS } from "../src/commands.ts";
import {
  createTurnRunner,
  ENGINE_PROTOCOL,
  Live,
  startEngine,
  type CheckIn,
  type ShellAgent,
} from "../src/index.ts";
import type { CantAskYet } from "../src/bots/ask-words.ts";
import { CANT_ASK_REFUSED } from "../src/devices/roles.ts";
import { failureFor } from "../src/devices/whose.ts";
import { moveSaid } from "../src/move.ts";
import type { From } from "../src/turns/speaker.ts";
import type { Decider, Payload } from "../src/types.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0);
const line = (name: string) =>
  `Asking before changes doesn't work with OpenCode on Windows yet. Choose another agent, or give ${name} full access.`;
const LIMITED =
  "Asking before changes doesn't work with OpenCode on Windows yet. This computer doesn't allow full access, so choose another agent for Ada.";
/** The same as someone reads it who can't change the bot. */
const FOR_A_MEMBER =
  "Asking before changes doesn't work with OpenCode on Windows yet. A Manager or the owner can choose another agent for Ada or give Ada full access.";
const capabilitiesOn = (platform: NodeJS.Platform) =>
  new AcpAdapter({
    ...{ agent: OPENCODE, version: "0.0.0-test" },
    host: { platform, exists: () => false },
  }).capabilities();

/**
 * A record of an engine on Windows, or on `here`, with Ada on Codex, or as `ada` says, and a
 * Windows machine.
 */
function onWindows(
  ada: { agent?: string; permissions?: "ask" | "full"; worksOn?: string | null } = {},
  here: "windows" | "linux" = "windows",
) {
  const path = recordPath();
  const cant: CantAskYet = (agent, worksOn) =>
    agent === "opencode" && (worksOn === "limited" ? "limited" : (worksOn ?? here) === "windows");
  const held = heldWhereItAsks(cant);
  const own: Record<string, Decider> = { "bot.setting.change": settingChange(() => true) };
  const record = testRecord(path, {
    newId: randomUUID,
    deciders: {
      ...Object.fromEntries(
        CAN_COME_TO_ASK.map((kind) => [kind, held(own[kind] ?? DECIDERS[kind]!)]),
      ),
      "move.said": moveSaid(() => true, cant),
    },
  });
  const db = new DatabaseSync(path);
  const { agent = "codex", permissions = "ask", worksOn = null } = ada;
  db.prepare(
    "UPDATE bots SET name = 'Ada', agent = ?, subscription = ?, model_subscription = ?, model = 'bravo/one', permissions = ?, works_on = ? WHERE id = 'bot-1'",
  ).run(agent, agent, agent, permissions, worksOn);
  db.close();
  let at = 5000;
  const send = (kind: string, payload: Payload) =>
    record.commit({ id: randomUUID(), kind, at: ++at, payload: { botId: "bot-1", ...payload } });
  const commit = (kind: string, payload: Payload) => {
    const { status, error } = send(kind, payload).receipt;
    return status === "accepted" ? "accepted" : error;
  };
  const bots = () => record.view((state) => state.bots());
  /** The person's message in Ada's main chat, its run going. */
  const asked = () => {
    send("task.main.check", {});
    const taskId = record.view((state) => state.mainTask("bot-1"))!.id;
    const { events: said, receipt } = send("message.send", { taskId, text: "Go" });
    expect(receipt.error).toBeNull();
    const turnId = String(said.find(({ kind }) => kind === "message.sent")!.payload.startsTurn);
    send("turn.begin", { turnId });
    send("turn.hand", { turnId });
    return { taskId, turnId };
  };
  return { record, commit, bots, ada: () => bots()[0]!, asked };
}
const TO_OPENCODE = { agent: "opencode", subscription: "opencode", model: "bravo/one" };

describe("a bot that asks before changes, on OpenCode on Windows", () => {
  it("isn't made by New bot, whether it says it asks or says nothing", () => {
    const { commit, bots } = onWindows();
    const make = { name: "Bea", job: "Helps.", agent: "opencode", model: "bravo/one" };
    expect(commit("bot.create", { ...make, permissions: "ask" })).toBe(line("Bea"));
    expect(commit("bot.create", make)).toBe(line("Bea"));
    expect(bots()).toHaveLength(1);
    expect(commit("bot.create", { ...make, permissions: "full" })).toBe("accepted");
    expect(bots().find(({ name }) => name === "Bea")!.permissions).toBe("full");
  });

  it("doesn't come from a change of agent, unless the person gives it full access with it", () => {
    const { commit, ada } = onWindows();
    expect(commit("bot.update", TO_OPENCODE)).toBe(line("Ada"));
    // Its yes to an agent that decides for itself is no yes to this.
    expect(commit("bot.update", { ...TO_OPENCODE, withoutAsking: "opencode" })).toBe(line("Ada"));
    expect(ada()).toMatchObject({ agent: "codex", permissions: "ask" });
    expect(commit("bot.update", { ...TO_OPENCODE, permissions: "full" })).toBe("accepted");
    expect(ada()).toMatchObject({ agent: "opencode", permissions: "full" });
  });

  it("doesn't come from turning the setting on, by the person or by the bot itself", () => {
    const { commit, ada, asked } = onWindows({ agent: "opencode", permissions: "full" });
    expect(commit("bot.update", { permissions: "ask" })).toBe(line("Ada"));
    const { taskId } = asked();
    expect(commit("bot.setting.change", { taskId, setting: "asking" })).toBe(line("Ada"));
    expect(ada().permissions).toBe("full");
  });

  it("isn't copied by Duplicate or by a bot, nor made by one that asks", () => {
    const { record, commit, bots, asked } = onWindows({ agent: "opencode" });
    expect(commit("bot.duplicate", { name: "Ada two" })).toBe(line("Ada two"));
    const run = asked();
    const copy = { ...run, sourceId: "bot-1", name: "Ada three" };
    expect(commit("bot.copy", copy)).toBe(line("Ada three"));
    expect(commit("bot.make", { ...run, name: "Scout", job: "Looks." })).toBe(line("Scout"));
    expect(bots()).toHaveLength(1);
    expect(record.view((state) => state.bots())[0]!.permissions).toBe("ask");
    const free = onWindows({ agent: "opencode", permissions: "full" });
    expect(free.commit("bot.duplicate", { name: "Ada two" })).toBe("accepted");
    expect(free.commit("bot.copy", { ...free.asked(), sourceId: "bot-1", name: "Ada 3" })).toBe(
      "accepted",
    );
  });

  it("#6247: a copy of a bot on another computer where it can ask is made there, though it can't ask here", () => {
    const { commit, bots, ada } = onWindows({ agent: "opencode", worksOn: "linux" });
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["opencode"] };
    expect(
      commit("bot.duplicate", { name: "Ada two", there, worksOn: "linux", copySource: ada() }),
    ).toBe("accepted");
    expect(bots().find(({ name }) => name === "Ada two")).toMatchObject({
      worksOn: "linux",
      permissions: "ask",
    });
  });

  it("#6247: a copy of a bot on a Windows computer isn't made there, though it can ask here, as a bot moved there isn't", () => {
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["opencode"] };
    const windows = onWindows({ agent: "opencode", worksOn: "windows" }, "linux");
    expect(
      windows.commit("bot.duplicate", {
        name: "Ada two",
        there,
        worksOn: "windows",
        copySource: windows.ada(),
      }),
    ).toBe(line("Ada two"));
    expect(windows.bots()).toHaveLength(1);
    // Nor with full access, where that computer doesn't allow it.
    const full = { agent: "opencode", permissions: "full", worksOn: "limited" } as const;
    const limited = onWindows(full, "linux");
    expect(
      limited.commit("bot.duplicate", {
        name: "Ada two",
        there,
        worksOn: "limited",
        copySource: limited.ada(),
      }),
    ).toBe(LIMITED.replace("for Ada.", "for Ada two."));
    expect(limited.bots()).toHaveLength(1);
    expect(
      onWindows({ agent: "opencode" }, "linux").commit("bot.duplicate", { name: "Ada two" }),
    ).toBe("accepted");
  });

  it("doesn't come from moving a bot to a Windows computer, and one can go to another", () => {
    const there = {
      ...{ known: true, name: "PC", runs: true, connected: true, reported: true },
      ready: ["opencode"],
    };
    const { commit, ada } = onWindows();
    const move = { subscription: "opencode", there };
    expect(commit("bot.relocate", { ...move, worksOn: "windows" })).toBe(line("Ada"));
    expect(ada()).toMatchObject({ agent: "codex", worksOn: null, permissions: "ask" });
    expect(commit("bot.relocate", { ...move, worksOn: "linux" })).toBe("accepted");
    expect(ada()).toMatchObject({ agent: "opencode", worksOn: "linux", permissions: "ask" });
    // There it asks, so nothing holds its other settings; back here, or on that computer, it can't.
    expect(commit("bot.update", { label: "Garden" })).toBe("accepted");
    expect(commit("bot.relocate", { ...move, worksOn: null })).toBe(line("Ada"));
    expect(commit("bot.relocate", { ...move, worksOn: "windows" })).toBe(line("Ada"));
  });

  it("doesn't go to a computer that doesn't allow full access either while it works without asking, and one that is there keeps its other settings", () => {
    const there = {
      ...{ known: true, name: "PC", runs: true, connected: true, reported: true },
      ready: ["opencode", "codex"],
    };
    const { commit, ada } = onWindows({ permissions: "full" });
    const move = { subscription: "opencode", there };
    expect(commit("bot.relocate", { ...move, worksOn: "limited" })).toBe(LIMITED);
    expect(ada()).toMatchObject({ agent: "codex", worksOn: null, permissions: "full" });
    expect(commit("bot.relocate", { ...move, worksOn: "windows" })).toBe("accepted");
    expect(ada()).toMatchObject({ agent: "opencode", worksOn: "windows", permissions: "full" });
    // There on another agent, it doesn't change to this one.
    const codex = onWindows({ permissions: "full", worksOn: "limited" });
    expect(codex.commit("bot.relocate", { ...move, worksOn: "limited" })).toBe(LIMITED);
    for (const permissions of ["full", "ask"] as const) {
      const stays = onWindows({ agent: "opencode", permissions, worksOn: "limited" });
      expect(stays.commit("bot.update", { label: "Garden" })).toBe("accepted");
      expect(stays.commit("bot.update", { permissions: "full" })).toBe("accepted");
      expect(stays.ada()).toMatchObject({ label: "Garden", permissions: "full" });
    }
  });

  it("doesn't come from Undo of a bot's own move", () => {
    const { record, commit, ada } = onWindows({ agent: "opencode", permissions: "full" });
    commit("task.main.check", {});
    const taskId = record.view((state) => state.mainTask("bot-1"))!.id;
    const own = { agent: "codex", subscription: "codex", model: null, by: "bot", taskId };
    const { receipt } = record.commit({
      ...{ id: "effect:move", kind: "bot.update", at: 9000 },
      payload: { botId: "bot-1", ...own },
    });
    expect(receipt.status).toBe("accepted");
    expect(commit("bot.update", { permissions: "ask" })).toBe("accepted");
    expect(commit("bot.runs-on.undo", { changeId: "effect:move" })).toBe(line("Ada"));
    expect(ada()).toMatchObject({ agent: "codex", permissions: "ask" });
  });

  it("keeps its settings when it is there already, and takes any other change", () => {
    const { commit, ada } = onWindows({ agent: "opencode" });
    expect(commit("bot.update", { label: "Garden" })).toBe("accepted");
    expect(commit("bot.update", { model: "bravo/two", permissions: "ask" })).toBe("accepted");
    expect(ada()).toMatchObject({ label: "Garden", agent: "opencode", permissions: "ask" });
    expect(commit("bot.update", { agent: "codex", subscription: "codex" })).toBe("accepted");
    expect(ada()).toMatchObject({ agent: "codex", permissions: "ask" });
    const free = onWindows({ agent: "opencode" });
    expect(free.commit("bot.update", { permissions: "full" })).toBe("accepted");
  });

  it("doesn't come from the bot itself on another computer that can't, and says the one way on where that has a limit", () => {
    for (const [worksOn, says] of [
      ["windows", line("Ada")],
      ["limited", LIMITED],
    ] as const) {
      const { commit, ada, asked } = onWindows({ agent: "opencode", permissions: "full", worksOn });
      const { taskId } = asked();
      expect(commit("bot.setting.change", { taskId, setting: "asking" })).toBe(says);
      expect(commit("bot.update", { permissions: "ask" })).toBe(says);
      expect(ada().permissions).toBe("full");
    }
    const { commit, asked } = onWindows({
      ...{ agent: "opencode", permissions: "full", worksOn: "linux" },
    });
    const { taskId } = asked();
    expect(commit("bot.setting.change", { taskId, setting: "asking" })).toBe("accepted");
  });

  it("says in its main chat, once it has moved here, that its runs don't start yet and why, and what to do only in the line, which knows its reader", () => {
    const said = (ada: Parameters<typeof onWindows>[0]) => {
      const { record, commit } = onWindows({ agent: "opencode", ...ada });
      commit("task.main.check", {});
      commit("move.said", { from: "PC" });
      const main = record.view((state) => state.mainTask("bot-1"))!.id;
      return record.snapshot(main).messages.find(({ role }) => role === "system")!;
    };
    const moved = "Ada moved here from another computer, and keeps working there.";
    const why =
      "Ada's runs don't start yet, because asking before changes doesn't work with OpenCode on Windows.";
    const asks = said({ worksOn: "windows" });
    // Every reader gets the same text, also one who can't change the bot.
    expect(asks.text).toBe(`${moved} It asks before changes. ${why}`);
    expect(asks.line).toMatchObject({ from: "PC", permissions: "ask", notYet: "OpenCode" });
    expect(asks.line).not.toHaveProperty("limited");
    const limited = said({ worksOn: "limited" });
    expect(limited.text).toBe(`${moved} It asks before changes. ${why}`);
    expect(limited.line).toMatchObject({ notYet: "OpenCode", limited: true });
    // With full access too: its computer doesn't allow it.
    expect(said({ worksOn: "limited", permissions: "full" }).text).toBe(
      `${moved} It works without asking. ${why}`,
    );
    for (const ada of [
      { worksOn: "linux" },
      { worksOn: "windows", permissions: "full" },
      { worksOn: "windows", agent: "codex" },
    ] as const)
      expect(said(ada).line).not.toHaveProperty("notYet");
  });

  it("is brought over from another product as before, with full access, and moved here as it was", () => {
    const { record, commit, bots } = onWindows();
    // What the person saw it start on: OpenCode's name alone brings none over (#6462).
    const seen = { engine: "gw", ...TO_OPENCODE, effort: null, permissions: "full" };
    expect(commit("import.bot", { source: "s", name: "Cy", agent: seen })).toBe("accepted");
    expect(bots().find(({ name }) => name === "Cy")!.permissions).toBe("full");
    const limits = { permissions: "ask", usesProfile: true };
    const moved = { source: "m", name: "Dot", agent: "opencode", limits };
    expect(commit("move.bot", moved)).toBe("accepted");
    expect(record.view((state) => state.bots()).find(({ name }) => name === "Dot")).toMatchObject({
      agent: "opencode",
      permissions: "ask",
    });
  });
});

it("OpenCode offers no asking before changes on Windows alone, and no other agent is meant", () => {
  expect(capabilitiesOn("win32").permissionModes).toEqual(["full-access"]);
  expect(asksNotYet(capabilitiesOn("win32"))).toBe(true);
  for (const platform of ["darwin", "linux"] as const)
    expect(asksNotYet(capabilitiesOn(platform))).toBe(false);
  // One that asks as its own settings say, and a stand-in that takes no mode.
  const none = { canSteer: false, canResumeAfterRestart: false, hasSpeedOption: false };
  expect(asksNotYet({ ...none, permissionModes: [], ownPermissions: true })).toBe(false);
  expect(asksNotYet({ ...none, permissionModes: [] })).toBe(false);
  expect(asksNotYet(undefined)).toBe(false);
});

// --- On a whole engine -------------------------------------------------------------------

const MODELS = [{ id: "bravo/one", name: "bravo/one", isDefault: true, efforts: [], fast: false }];

/**
 * OpenCode's own adapter for `platform`, its look and its program's start stood in for. Its program
 * is there, and no settings an administrator gave it.
 */
function openCodeOn(platform: NodeJS.Platform) {
  const started: unknown[] = [];
  const real = new AcpAdapter({
    ...{ agent: OPENCODE, version: "0.0.0-test" },
    host: { platform, exists: (path) => !/opencode\.jsonc?$/.test(path) },
    start: (launch) => {
      started.push(launch);
      throw new Error("nothing starts here");
    },
  });
  const adapter: AgentAdapter = {
    kind: "opencode",
    capabilities: () => real.capabilities(),
    look: async () => ({ found: true, signedIn: true, models: MODELS }),
    openSession: (input) => real.openSession(input),
  };
  return { adapter, started };
}

async function engineOn(platform: NodeJS.Platform, home: string) {
  const { adapter, started } = openCodeOn(platform);
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, env: { PATH: tempDir("path-") }, clock: manualClock() },
    agents: new Map<string, AgentAdapter>([
      ["opencode", adapter],
      ["claude", new ScriptedAgent({ turns: [] })],
    ]),
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  return { engine, peer, started };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
const send = (peer: Peer, kind: string, payload: Frame) => {
  const id = randomUUID();
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
};
const row = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find(({ agent }) => agent === "opencode");
const looked = (peer: Peer) =>
  until(peer, (frame) => frame.t === "shell" && row(frame)?.state === "ready");
const NEW = { name: "Ada", job: "Helps.", agent: "opencode", model: "bravo/one" };

it("on an engine on Windows, a bot on OpenCode that asks before changes says why it didn't run, starts nothing and keeps its message and settings, and runs once it has full access", async () => {
  const home = join(tempDir("engine-asks-"), "home");
  // Made where it could ask: as a bot there before, or one that came with its settings.
  const before = await engineOn("linux", home);
  expect(row(await looked(before.peer))).not.toHaveProperty("asksNotYet");
  const [botId] = (await send(before.peer, "bot.create", NEW)).made as string[];
  await until(before.peer, (frame) =>
    ((frame.bots as Frame[] | undefined) ?? []).some(
      ({ id, status }) => id === botId && status === "ready",
    ),
  );
  await before.engine.close();

  const { engine, peer, started } = await engineOn("win32", home);
  const shell = await looked(peer);
  expect(row(shell)).toMatchObject({ canAskFirst: true, asksNotYet: true });
  const taskId = (shell.tasks as Frame[]).find((task) => task.botId === botId)!.id;
  peer.send({ t: "follow", stream: "task", taskId });
  expect(await send(peer, "message.send", { taskId, text: "Hello" })).toMatchObject({ ok: true });
  const ended = await until(
    peer,
    (frame) =>
      frame.t === "task.events" &&
      (frame.events as { kind: string }[]).some(({ kind }) => kind === "turn.ended"),
  );
  const end = (ended.events as { kind: string; payload: Frame }[]).find(
    ({ kind }) => kind === "turn.ended",
  )!;
  expect(end.payload).toMatchObject({
    ...{ status: "failed", failureKind: "other", failureMessage: line("Ada") },
  });
  expect(started).toEqual([]);
  const again = await owner(engine.port);
  again.send({ t: "follow", stream: "task", taskId });
  const { messages } = await until(again, (frame) => frame.t === "task.snapshot");
  expect((messages as Frame[]).map(({ text }) => text)).toContain("Hello");

  // The engine holds each command to it, as the record above does.
  const refused = { ok: false, reason: line("Ada two") };
  expect(await send(peer, "bot.duplicate", { botId, name: "Ada two" })).toMatchObject(refused);
  expect(await send(peer, "bot.create", { ...NEW, name: "Ada two" })).toMatchObject(refused);
  expect(await send(peer, "bot.update", { botId, permissions: "full" })).toMatchObject({
    ok: true,
  });
  expect(await send(peer, "bot.update", { botId, permissions: "ask" })).toMatchObject({
    ...{ ok: false, reason: line("Ada") },
  });
  // With full access, the message sent again, as Try again does, goes to its program.
  expect(await send(peer, "message.send", { taskId, text: "Hello" })).toMatchObject({ ok: true });
  await expect.poll(() => started.length).toBeGreaterThan(0);
});

/** A record whose bots Ada and Bob run on OpenCode's own adapter for Windows, asking first or not. */
function runnerOnWindows(permissions: "ask" | "full") {
  const { adapter, started } = openCodeOn("win32");
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  const add = db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, subscription, model, model_subscription, permissions, created_at, status)
     VALUES (?, ?, 'null', 'opencode', 'opencode', 'studio/one', 'opencode', ?, 0, 'ready')`,
  );
  add.run("ada", "Ada", permissions);
  add.run("bob", "Bob", "full");
  onTestFinished(() => db.close());
  const runner = createTurnRunner({
    record,
    agents: new Map([["opencode", adapter]]),
    resolveBot: async (botId) => ({
      ...{ folder: tempDir("bot-"), agent: "opencode", instructions: "" },
      permissions:
        record.view((state) => state.bot(botId))!.permissions === "ask" ? "ask" : "full-access",
    }),
    live: new Live(),
    clock: { now: () => T0, after: () => () => {} },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: () => T0 });
  const command = async (kind: string, payload: Payload, from?: From) => {
    const { receipt, events } = record.commit({
      ...{ id: randomUUID(), kind, payload, at: T0 },
      ...(from && { from }),
    });
    expect(receipt.error).toBeNull();
    await worker.drain();
    return events;
  };
  const taskOf = (events: Awaited<ReturnType<typeof command>>) =>
    String(events.find((event) => event.kind === "task.created")!.taskId);
  const failed = (taskId: string) =>
    record.snapshot(taskId).turns.map(({ status, failureMessage }) => [status, failureMessage]);
  return { record, db, command, taskOf, failed, started };
}

it("a Member's message to a bot that asks there says that it doesn't run yet, and one to a bot with full access that only others can use it", async () => {
  for (const [permissions, says] of [
    ["ask", line("Ada")],
    ["full", CANT_ASK_REFUSED],
  ] as const) {
    const e = runnerOnWindows(permissions);
    addPerson(e.db);
    const sam: From = { person: "sam", allowed: "operate", owner: false };
    const taskId = e.taskOf(
      await e.command("task.create", { botId: "ada", title: "Harbour", text: "Hello" }, sam),
    );
    expect(e.failed(taskId)).toEqual([["failed", says]]);
    expect(e.started).toEqual([]);
  }
});

it("a Member reads whom to ask, where a Manager reads what to do: in a failed run, a routine's, the bot's place in the shell and their own message's refusal", async () => {
  const home = join(tempDir("engine-asks-member-"), "home");
  const before = await engineOn("linux", home);
  await looked(before.peer);
  const [botId] = (await send(before.peer, "bot.create", NEW)).made as string[];
  const { tasks } = await until(before.peer, (frame) =>
    ((frame.bots as Frame[] | undefined) ?? []).some(
      ({ id, status }) => id === botId && status === "ready",
    ),
  );
  const taskId = (tasks as Frame[]).find((task) => task.botId === botId)!.id;
  const schedule = { kind: "every", ms: 3_600_000, anchor: 3_600_000 };
  const [checkInId] = (
    await send(before.peer, "checkin.create", { botId, name: "Morning", text: "Plan.", schedule })
  ).made as string[];
  await before.engine.close();
  const record = testRecord(join(home, "record.sqlite"));
  const db = new DatabaseSync(join(home, "record.sqlite"));
  const [member, manager] = ["member", "manager"].map((role) => {
    addPerson(db, role, role);
    return addDevice(record, db, role, ["read", "operate", "manage"]);
  });
  db.close();
  record.close();

  const { engine, peer } = await engineOn("win32", home);
  await looked(peer);
  const enter = async (credential: string) => {
    const app = await connect(engine.port);
    app.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    await until(app, (frame) => frame.t === "welcome");
    app.send({
      t: "call",
      id: "kinds",
      kind: "connection.understands",
      payload: { agents: KNOWN_AGENTS },
    });
    await until(app, (frame) => frame.id === "kinds");
    app.send({ t: "follow", stream: "task", taskId });
    await until(app, (frame) => frame.t === "task.snapshot");
    return app;
  };
  const [sam, kit] = [await enter(member!), await enter(manager!)];
  expect(await send(peer, "checkin.run", { checkInId })).toMatchObject({ ok: true });
  expect(await send(peer, "message.send", { taskId, text: "Hello" })).toMatchObject({ ok: true });
  for (const [app, says] of [
    [sam, FOR_A_MEMBER],
    [kit, line("Ada")],
  ] as const) {
    const live = await until(app, (frame) => JSON.stringify(frame).includes("turn.ended"));
    const ended = (live.events as { kind: string; payload: Frame }[]).find(
      ({ kind }) => kind === "turn.ended",
    )!;
    expect(ended.payload.failureMessage).toBe(says);
    app.send({ t: "unfollow", stream: "task", taskId });
    app.send({ t: "follow", stream: "task", taskId });
    const held = await until(app, (frame) => frame.t === "task.snapshot");
    expect((held.turns as Frame[]).at(-1)!.failureMessage).toBe(says);
    app.send({ t: "read", id: "runs", kind: "checkin.runs", payload: { checkInId } });
    const { value } = await until(app, (frame) => frame.id === "runs");
    expect((value as { runs: Frame[] }).runs[0]!.turn).toMatchObject({ failureMessage: says });
  }
  sam.send({ t: "follow", stream: "shell" });
  const ada = (frame: Frame) => (frame.bots as Frame[]).find(({ id }) => id === botId)!;
  const asking = await until(sam, (frame) => frame.t === "shell");
  expect(ada(asking)).toMatchObject({ cantChat: true, cantChatWhy: FOR_A_MEMBER });
  const theirs = { botId, text: "Hello" };
  expect(await send(sam, "task.create", theirs)).toMatchObject({ ok: false, reason: FOR_A_MEMBER });
  // With full access, it is a Member alone who can't use it.
  await send(peer, "bot.update", { botId, permissions: "full" });
  expect(await send(sam, "task.create", theirs)).toMatchObject({
    ...{ ok: false, reason: CANT_ASK_REFUSED },
  });
  sam.send({ t: "unfollow", stream: "shell" });
  sam.send({ t: "follow", stream: "shell" });
  const now = await until(
    sam,
    (frame) => frame.t === "shell" && ada(frame).cantChatWhy === undefined,
  );
  expect(ada(now)).toMatchObject({ cantChat: true });
});

it("a routine and a message from another bot start nothing there either, and each says why", async () => {
  const e = runnerOnWindows("ask");
  const theirs = e.taskOf(await e.command("task.create", { botId: "bob", title: "Harbour" }));
  const startedBy = { botId: "bob", taskId: theirs };
  const byBot = e.taskOf(
    await e.command("task.start", { botId: "ada", title: "Help", text: "Help me.", startedBy }),
  );
  const [made] = await e.command("checkin.create", {
    ...{ botId: "ada", name: "Morning", text: "Plan the day.", target: "new-task" },
    schedule: { kind: "every", ms: 3_600_000, anchor: T0 + 3_600_000 },
  });
  const { id } = made!.payload.checkIn as CheckIn;
  await e.command("checkin.run", { checkInId: id });
  const byRoutine = String(e.record.view((state) => state.lastSentRun(id))?.taskId);
  for (const taskId of [byBot, byRoutine])
    expect(e.failed(taskId)).toEqual([["failed", line("Ada")]]);
  expect(e.started).toEqual([]);
});

it("#7147: a refusal's details name no other computer to someone who isn't shown them either", () => {
  const failed = { failureMessage: line("Ada"), failureDetail: line("Ada") };
  expect(failureFor(failed, true)).toBe(failed);
  expect(failureFor(failed, false)).toEqual({
    failureMessage: FOR_A_MEMBER,
    failureDetail: FOR_A_MEMBER,
  });
  const other = { failureMessage: "It failed.", failureDetail: "exit status 1" };
  expect(failureFor(other, false)).toBe(other);
});

it("a bot with full access is started there as before", async () => {
  const e = runnerOnWindows("full");
  const taskId = e.taskOf(await e.command("task.create", { botId: "ada", title: "Harbour" }));
  await e.command("message.send", { taskId, text: "Hello" });
  expect(e.started).not.toEqual([]);
  expect(JSON.stringify(e.failed(taskId))).not.toContain("Asking before changes");
});
