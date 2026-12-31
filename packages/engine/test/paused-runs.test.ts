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
import { ANSWER_AFTER_UPDATE } from "../src/server.ts";
import { RUNS_PAUSED_MS, startEngine } from "../src/start.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/**
 * A bot's agent that keeps what each run was given, and holds the runs whose text says so. `end`
 * ends the programs that run, after which none can be started.
 */
function agent() {
  const given: string[] = [];
  let release = () => {};
  let gone = false;
  const listeners = new Set<(event: AgentEvent) => void>();
  const ended = Promise.withResolvers<void>();
  const held = new Promise<void>((resolve) => (release = resolve));
  const scripted = new ScriptedAgent({
    turns: Array.from({ length: 5 }, () => [{ type: "say" as const, pieces: ["Done."] }]),
  });
  const adapter: AgentAdapter = {
    kind: scripted.kind,
    capabilities: () => scripted.capabilities(),
    async openSession(input) {
      if (gone) throw new Error("It could not be started.");
      const session = await scripted.openSession(input);
      return {
        subscribe(listener) {
          listeners.add(listener);
          return session.subscribe(listener);
        },
        async startTurn(turn) {
          given.push(
            ["Long work", "Hello", "Look around"].find((text) => turn.text.includes(text))!,
          );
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
      await first.routine();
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
      await vi.waitFor(() => expect(next.given.toSorted()).toEqual(["Hello", "Look around"]));
      await rounds(next.peer);
      expect(next.given.toSorted()).toEqual(["Hello", "Look around"]);
    },
  );
});

it("#7165: a program that ends while Restart is asking failed, even if the app then quits", async () => {
  const first = await withBot();
  await first.say(first.one, "Long work");
  await vi.waitFor(() => expect(first.given).toEqual(["Long work"]));
  first.engine.pauseRuns!(true, true);
  await first.say(first.two, "Hello");
  first.engine.pauseRuns!(true, true); // A later question must still let an exit through.
  first.end();
  await rounds(first.peer);
  expect(first.given).toEqual(["Long work"]);
  first.engine.pauseRuns!(true);
  await first.engine.close();
  const next = await start(first.home);
  await vi.waitFor(() => expect(next.given).toEqual(["Hello"]));
  next.peer.send({ t: "follow", stream: "task", taskId: first.one });
  for (;;) {
    const frame = await next.peer.next();
    if (frame.t !== "task.snapshot") continue;
    expect(frame.turns).toMatchObject([{ status: "failed" }]);
    break;
  }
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

describe("#8652: answers while an installer is being started", () => {
  /** A bot that asked, and waits; `press` answers it, and `shown` is its chat as the engine has it. */
  async function asked(kind: "question" | "approval" = "question") {
    const ask: ScriptStep = {
      type: "ask",
      id: "q",
      kind,
      prompt: "Go on?",
      options: [
        { id: "allow_once", label: "Yes" },
        { id: "decline", label: "No" },
      ],
    };
    const scripted = new ScriptedAgent({ turns: [[ask, { type: "say", pieces: ["Done."] }]] });
    const engine = await startEngine({
      home: join(tempDir("held-answers-"), "h"),
      ownerSecret: SECRET,
      agents: new Map([["codex", scripted]]),
      env: {},
      clock,
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const botId = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    const taskId = await command(peer, "task.create", { botId, title: "One" });
    await command(peer, "message.send", { taskId, text: "Hello" });
    const shown = async () => {
      peer.send({ t: "follow", stream: "task", taskId });
      for (;;) {
        const frame = await peer.next();
        if (frame.t !== "task.snapshot") continue;
        peer.send({ t: "unfollow", stream: "task", taskId });
        const [request] = frame.requests as Frame[];
        const [turn] = frame.turns as Frame[];
        return { request, card: request?.status, run: turn?.status };
      }
    };
    await vi.waitFor(async () => expect((await shown()).card).toBe("open"));
    const { turnId, id: requestId } = (await shown()).request!;
    const press = async (how: "answer" | "skip", id = `c-${++ids}`) => {
      const answer = how === "answer" && { answer: { optionId: "allow_once" } };
      const payload = { turnId, requestId, ...answer };
      peer.send({ t: "command", id, kind: `request.${how}`, payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "result" && frame.id === id) return frame;
      }
    };
    return { engine, peer, shown, press };
  }
  const LATER = { ok: false, reason: ANSWER_AFTER_UPDATE };

  it.each([
    ["an answer", "question", "let go", "answer"],
    ["an answer", "question", "left alone for two minutes", "answer"],
    ["a skip", "question", "let go", "skip"],
    ["a yes", "approval", "let go", "answer"],
  ] as const)(
    "#8652: %s to a bot's %s isn't recorded, the card stays open, and it works once answers are %s",
    async (_, kind, end, how) => {
      const { engine, peer, shown, press } = await asked(kind);
      engine.pauseRuns!(true, false, true);
      // Sent again under its own id, as an app may, it is still no more than refused.
      for (const id of ["same", "same"]) expect(await press(how, id)).toMatchObject(LATER);
      await rounds(peer);
      expect(await shown()).toMatchObject({ card: "open", run: "running" });
      if (end === "let go") engine.pauseRuns!(false);
      else {
        clock.advance(RUNS_PAUSED_MS - 1);
        expect(await press(how)).toMatchObject(LATER);
        clock.advance(1);
      }
      expect(await press(how, "same")).toMatchObject({ ok: true });
      await vi.waitFor(async () => expect((await shown()).run).toBe("finished"));
    },
  );

  it("#8652: an answer taken just before still counts when its app sends it again", async () => {
    const { engine, press } = await asked();
    expect(await press("answer", "first")).toMatchObject({ ok: true });
    engine.pauseRuns!(true, false, true);
    expect(await press("answer", "first")).toMatchObject({ ok: true });
  });

  it.each([
    ["the end of the session or a Mac's update pauses the runs", false],
    ["Restart asks its question", true],
  ])("#8652: answers work while %s, also after they were held", async (_, startsOnly) => {
    const { engine, press } = await asked();
    engine.pauseRuns!(true, false, true);
    engine.pauseRuns!(true, startsOnly);
    expect(await press("answer")).toMatchObject({ ok: true });
  });
});
