// The engine pauses its runs for the app's update (`Engine.pauseRuns`): no run starts while it is on,
// and what waited starts once it ends, whether it was let go, lapsed or ended with the engine.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type ScriptStep,
} from "@clawtrate/agents";
import { cpSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { RUNS_PAUSED_MS, startEngine } from "../src/start.ts";
import { MAX_LANES } from "../src/worker.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const DONE: ScriptStep = { type: "say", pieces: ["Done."] };
const PUBLISH: ScriptStep = {
  type: "tool",
  id: "brief",
  tool: "publish_brief",
  input: { title: "Morning", needs_you: [], today: [], overnight: [] },
};

/**
 * A bot's agent that keeps what each run was given, and holds the runs whose text says so; a
 * brief's run publishes its brief. `end` ends the programs that run, after which none can be started.
 */
function agent() {
  const given: string[] = [];
  let release = () => {};
  let gone = false;
  const listeners = new Set<(event: AgentEvent) => void>();
  const ended = Promise.withResolvers<void>();
  const held = new Promise<void>((resolve) => (release = resolve));
  const scripted = new ScriptedAgent({ turns: [] });
  const adapter: AgentAdapter = {
    kind: scripted.kind,
    capabilities: () => scripted.capabilities(),
    async openSession(input) {
      if (gone) throw new Error("It could not be started.");
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe(listener) {
          listeners.add(listener);
          return session.subscribe(listener);
        },
        async startTurn(turn) {
          given.push(
            ["Long work", "Hello", "Look around", "Brief me"].find((text) =>
              turn.text.includes(text),
            )!,
          );
          turns.push(turn.text.includes("Brief me") ? [PUBLISH, DONE] : [DONE]);
          if (turn.text.includes("Long work")) await Promise.race([held, ended.promise]);
          if (gone) return;
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const end = () => {
    gone = true;
    ended.resolve();
    for (const listener of listeners) listener({ type: "session", status: "closed" });
  };
  return { given, release, end, agents: new Map([["codex", adapter]]) };
}

const clock = manualClock();
let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t !== "result" || frame.id !== id) continue;
    expect(frame).toMatchObject({ ok: true });
    return (frame.made as string[] | undefined)?.[0] ?? "";
  }
}

async function start(home = join(tempDir("paused-"), "h")) {
  const bot = agent();
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: bot.agents,
    env: {},
    clock,
  });
  onTestFinished(() => (bot.release(), engine.close()));
  return { ...bot, home, engine, peer: await owner(engine.port) };
}

/** An engine with a bot that has two chats and a routine. */
async function withBot() {
  const on = await start();
  const { peer } = on;
  const botId = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const one = await command(peer, "task.create", { botId, title: "One" });
  const two = await command(peer, "task.create", { botId, title: "Two" });
  const schedule = { kind: "once", at: clock.now() + 99_000_000 };
  const checkInId = await command(peer, "checkin.create", {
    botId,
    name: "Morning",
    text: "Look around",
    schedule,
  });
  return {
    ...on,
    say: (taskId: string, text: string) => command(peer, "message.send", { taskId, text }),
    routine: () => command(peer, "checkin.run", { checkInId }),
    one,
    two,
  };
}

/** What could start has: each command is answered after a round of the engine's work. */
async function rounds(peer: Peer): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await peer.call("devices.list");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("#6079: the engine's runs paused for an update", () => {
  it("#6079: a message and a routine wait while the runs are paused, a run going on goes on, and both start once they are let go", async () => {
    const { engine, peer, given, release, say, routine, one, two } = await withBot();
    await say(one, "Long work");
    await vi.waitFor(() => expect(given).toEqual(["Long work"]));
    engine.pauseRuns!(true);
    await say(two, "Hello");
    await routine();
    // The chat whose run goes on has its next message wait too.
    release();
    await say(one, "Hello");
    await rounds(peer);
    expect(given).toEqual(["Long work"]);
    engine.pauseRuns!(false);
    await vi.waitFor(() =>
      expect(given.toSorted()).toEqual(["Hello", "Hello", "Long work", "Look around"]),
    );
  });

  it("#6079: an app that stays open after its installer started has a waiting message answered two minutes on, with nobody ending the pause", async () => {
    const { engine, peer, given, say, two } = await withBot();
    engine.pauseRuns!(true);
    await say(two, "Hello");
    clock.advance(RUNS_PAUSED_MS - 1);
    // A later update's pause has its whole time.
    engine.pauseRuns!(true);
    clock.advance(RUNS_PAUSED_MS - 1);
    await rounds(peer);
    expect(given).toEqual([]);
    clock.advance(1);
    await vi.waitFor(() => expect(given).toEqual(["Hello"]));
  });

  it.each(["closes", "is cut off"])(
    "#6079: an engine that %s while its runs are paused leaves nothing paused: its next start runs what waited, once",
    async (end) => {
      const first = await withBot();
      first.engine.pauseRuns!(true);
      await first.say(first.two, "Hello");
      await rounds(first.peer);
      let { home } = first;
      if (end === "closes") await first.engine.close();
      else {
        // What a cut leaves on the disk: its files as they are, with nothing closed.
        home = join(tempDir("paused-"), "h");
        cpSync(first.home, home, {
          recursive: true,
          filter: (path) => !lstatSync(path).isSocket(),
        });
      }
      expect(first.given).toEqual([]);
      const next = await start(home);
      await vi.waitFor(() => expect(next.given).toEqual(["Hello"]));
      await rounds(next.peer);
      expect(next.given).toEqual(["Hello"]);
    },
  );
});

it("#6093: a run whose agent program ends while the runs are paused was stopped by the restart, and what waited behind it goes once", async () => {
  const first = await withBot();
  await first.say(first.one, "Long work");
  await vi.waitFor(() => expect(first.given).toEqual(["Long work"]));
  await first.say(first.one, "Hello");
  first.engine.pauseRuns!(true);
  first.end();
  await rounds(first.peer);
  await first.engine.close();
  const next = await start(first.home);
  await vi.waitFor(() => expect(next.given).toEqual(["Hello"]));
  await rounds(next.peer);
  expect(next.given).toEqual(["Hello"]);
  next.peer.send({ t: "follow", stream: "task", taskId: first.one });
  for (;;) {
    const frame = await next.peer.next();
    if (frame.t !== "task.snapshot") continue;
    expect(frame.turns).toMatchObject([{ status: "stopped" }, { status: "finished" }]);
    break;
  }
});

it("#5962: a quiet brief that news reaches while it waits for a place, with the runs paused, starts once they are let go and not before", async () => {
  const { engine, peer, given, release } = await start();
  const ada = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const bo = await command(peer, "bot.create", { name: "Bo", job: "Helps.", agent: "codex" });
  const checkInId = await command(peer, "checkin.create", {
    botId: ada,
    name: "Morning brief",
    text: "Brief me",
    target: "one-task",
    schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
    purpose: "brief",
    reads: [{ kind: "routines" }],
    deliver: { chat: true, phone: false, skipEmpty: true },
  });
  const routine = async (): Promise<Frame> => {
    const id = `r-${++ids}`;
    peer.send({ t: "read", id, kind: "checkin.get", payload: { checkInId } });
    for (;;) {
      const frame = await peer.next();
      if (frame.id === id) return frame.value as Frame;
    }
  };
  const morning = async () => {
    const slot = (await routine()).nextRunAt as number;
    clock.advance(slot - clock.now());
    return slot;
  };
  // The first morning always runs, and publishes the brief a quiet one is measured from.
  await morning();
  await vi.waitFor(async () => expect(await routine()).toMatchObject({ lastStatus: "sent" }));
  await rounds(peer);
  expect(given).toEqual(["Brief me"]);
  // Bo's work, which the brief doesn't read, holds every place a chat's run can take: the brief's
  // check waits for one.
  for (let lane = 0; lane < MAX_LANES; lane += 1) {
    const taskId = await command(peer, "task.create", { botId: bo, title: `Work ${lane}` });
    await command(peer, "message.send", { taskId, text: "Long work" });
  }
  await vi.waitFor(() =>
    expect(given.filter((text) => text === "Long work")).toHaveLength(MAX_LANES),
  );
  const slot = await morning();
  await rounds(peer);
  // Nothing new yet: the slot stays due while the brief waits to be checked.
  expect(await routine()).toMatchObject({ nextRunAt: slot, lastStatus: "sent" });
  // News for the brief, then a place for its check.
  await command(peer, "checkin.create", {
    botId: bo,
    name: "Standup",
    text: "Look around",
    schedule: { kind: "once", at: slot + 60 * 60_000 },
  });
  engine.pauseRuns!(true);
  release();
  await vi.waitFor(async () => expect((await routine()).nextRunAt).toBeGreaterThan(slot));
  await rounds(peer);
  expect(await routine()).toMatchObject({ lastStatus: "sent" });
  expect(given.filter((text) => text === "Brief me")).toHaveLength(1);
  engine.pauseRuns!(false);
  await vi.waitFor(() => expect(given.filter((text) => text === "Brief me")).toHaveLength(2));
  await rounds(peer);
  expect(given.filter((text) => text === "Brief me")).toHaveLength(2);
});
