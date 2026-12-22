// A bot's skill that changed reaches its next run: the run opens a new session, since a program may
// look for skills only as it starts, and carries the same conversation on. A run that is going keeps its own,
// and with no skill changed the session goes on. A whole engine, on the scripted agent.
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BOT_COPY_FILES_MAX } from "../src/bots/index.ts";
import type { SeenSkill } from "../src/bots/learned.ts";
import { createTurnRunner, Live, SESSION_IDLE_MS, startEngine } from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const CONVERSATION = "conversation-1";
/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function ask(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `c-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = await until(
    peer,
    (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id,
  );
  expect(answer).toMatchObject({ ok: true });
  return answer;
}

/** A bot with the skill `tide` and a task of its own, on an agent that can resume a conversation. */
async function setUp(turns: ScriptStep[][] = Array.from({ length: 16 }, () => HOLD)) {
  const home = join(tempDir("changed-skill-"), "home");
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns,
    sessionId: CONVERSATION,
    capabilities: { canResumeAfterRestart: true, canSteer: false },
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  /** What happens as a session opens, once the engine asked for it, and as one closes. */
  const as = { opens: () => {}, closes: () => {} };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      as.opens();
      const session = await agent.openSession(input);
      const close = session.close.bind(session);
      session.close = () => {
        as.closes();
        return close();
      };
      return session;
    },
  };
  const agents = new Map([["claude", adapter]]);
  const engine = await startEngine({ home, ownerSecret: SECRET, agents, env: {} });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const made = async (kind: string, payload: Frame) =>
    ((await ask(peer, "command", kind, payload)).made as string[])[0]!;
  const botId = await made("bot.create", { name: "Ada", job: "Plans.", agent: "claude" });
  const newTask = () => made("task.create", { botId, title: "Chores" });
  const taskId = await newTask();
  const folder = join(home, "bots", botId);
  const put = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  put("skills/tide/SKILL.md", "Run scripts/read.sh.\n");
  put("skills/tide/scripts/read.sh", "echo old\n");

  const shown = async (task = taskId) => {
    peer.send({ t: "follow", stream: "task", taskId: task });
    const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === task);
    peer.send({ t: "unfollow", stream: "task", taskId: task });
    return frame as Frame & { turns: Frame[]; messages: Frame[]; requests: Frame[] };
  };
  const send = (text: string, task = taskId) =>
    ask(peer, "command", "message.send", { taskId: task, text });
  const ended = (count: number, task = taskId) =>
    vi.waitFor(async () => {
      const { turns } = await shown(task);
      expect(turns.map((turn) => turn.status)).toEqual(Array(count).fill("finished"));
    });
  const holds = () => vi.waitFor(() => expect(held).toHaveLength(1));
  const release = () => held.shift()!();
  const counts = new Map<string, number>();
  /** Runs one turn to its end, with `during` while it goes; how many sessions it opened. */
  const run = async (during: () => void = () => {}, task = taskId): Promise<number> => {
    const [opened, count] = [agent.opened.length, (counts.get(task) ?? 0) + 1];
    counts.set(task, count);
    await send(`Message ${count}`, task);
    await holds();
    during();
    release();
    await ended(count, task);
    return agent.opened.length - opened;
  };
  const lines = async (task = taskId) =>
    (await shown(task)).messages
      .filter((each) => each.role === "system")
      .map((each) => (each.line as { kind: string } | undefined)?.kind);
  const at = { agent, as, peer, botId, taskId, folder, put, newTask };
  return { ...at, shown, send, ended, holds, release, run, lines };
}

describe("a bot's skill that changed, and its next run", () => {
  it("#4490: a skill changed, added or removed by hand opens a new session on the same conversation, once, and with none changed the session goes on", async () => {
    const { agent, folder, put, run, lines } = await setUp();
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    const script = join(folder, "skills/tide/scripts/read.sh");
    const changes: Record<string, () => void> = {
      "its SKILL.md": () => put("skills/tide/SKILL.md", "Another way.\n"),
      "a file beside it": () => put("skills/tide/scripts/read.sh", "echo new\n"),
      "who may run it": () => chmodSync(script, statSync(script).mode | 0o111),
      "a skill added": () => put("skills/moon/SKILL.md", "Read the moon.\n"),
      "one where the agent's program looks": () => put(".claude/skills/own/SKILL.md", "Own.\n"),
      "one with another name": () =>
        renameSync(join(folder, "skills/moon"), join(folder, "skills/sun")),
      "a skill removed": () => rmSync(join(folder, "skills/sun"), { recursive: true }),
    };
    for (const [what, change] of Object.entries(changes)) {
      change();
      expect(await run(), what).toBe(1);
      expect(agent.opened.at(-1)?.resumeSessionId, what).toBe(CONVERSATION);
      expect(await run(), `after ${what}`).toBe(0);
    }
    // The conversation went on: nothing of it is handed over again, and nothing is said of it.
    for (const prompt of agent.prompts.slice(1)) expect(prompt).not.toContain("Message 1\n");
    expect(await lines()).toEqual([]);
  });

  it("#4541: a change by hand to either real copy of a skill in both places opens a new session with the next run, once", async () => {
    const { folder, put, run } = await setUp();
    for (const place of [".claude", ".agents"]) put(`${place}/skills/twin/SKILL.md`, "Twin.\n");
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    const changes: Record<string, () => void> = {
      "the second copy": () => put(".agents/skills/twin/SKILL.md", "Twin, second.\n"),
      "a file beside it": () => put(".agents/skills/twin/run.sh", "echo new\n"),
      "the first copy": () => put(".claude/skills/twin/SKILL.md", "Twin, first.\n"),
      "the second copy removed": () =>
        rmSync(join(folder, ".agents/skills/twin"), { recursive: true }),
    };
    for (const [what, change] of Object.entries(changes)) {
      change();
      expect(await run(), what).toBe(1);
      expect(await run(), `after ${what}`).toBe(0);
    }
  });

  it("#4490: a skill's folder that lost its SKILL.md opens a new session once, and a change to its other files opens none until it gets it back", async () => {
    const { folder, put, run } = await setUp();
    expect(await run()).toBe(1);
    rmSync(join(folder, "skills/tide/SKILL.md"));
    expect(await run()).toBe(1);
    put("skills/tide/scripts/read.sh", "echo new\n");
    expect(await run(), "a folder that is no skill").toBe(0);
    put("skills/tide/SKILL.md", "Back.\n");
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  });

  it("#4490: a skill added, changed, removed or put back in Settings reaches the next run", async () => {
    const { peer, botId, run } = await setUp();
    const call = async (kind: string, payload: Frame) =>
      (await ask(peer, "call", kind, { botId, ...payload })).value as Frame;
    await run();
    await call("bot.skill.add", { name: "moon", description: "Reads the moon", text: "Look up." });
    expect(await run()).toBe(1);
    const { value } = await ask(peer, "read", "bot.skill", { botId, name: "moon" });
    const { file: name, hash } = value as Frame;
    await call("bot.file.write", { name, text: "Look down.", hash });
    expect(await run()).toBe(1);
    const { archived } = await call("bot.skill.remove", { name: "moon" });
    expect(await run()).toBe(1);
    await call("bot.skill.undo", { archived });
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  });

  it("#4490: a run whose bot changes its own skill goes on to its end, and that task's and the bot's other tasks' next runs each open one session", async () => {
    const { agent, put, newTask, run, shown, lines } = await setUp();
    const other = await newTask();
    expect([await run(), await run(undefined, other)]).toEqual([1, 1]);
    // Changed twice while it goes, it is neither stopped nor given to another session.
    const during = () => {
      put("skills/tide/SKILL.md", "First.\n");
      put("skills/tide/SKILL.md", "Second.\n");
    };
    expect(await run(during)).toBe(0);
    const { turns, messages } = await shown();
    expect(turns).toHaveLength(2);
    expect(messages.filter((each) => each.role === "bot").map((each) => each.text)).toEqual([
      "Done",
      "Done",
    ]);
    expect(agent.started).toHaveLength(3);
    expect([await run(), await run()]).toEqual([1, 0]);
    expect([await run(undefined, other), await run(undefined, other)]).toEqual([1, 0]);
    // The one line is the change's own: none says the session was opened again.
    expect(await lines()).toEqual(["skill-learned"]);
    expect(await lines(other)).toEqual([]);
  });

  it("#4490: messages that wait while a run changes a skill each run once, in order, and only the first opens a session", async () => {
    const { agent, put, send, ended, holds, release, shown } = await setUp();
    await send("One");
    await holds();
    await send("Two");
    await send("Three");
    put("skills/tide/SKILL.md", "New way.\n");
    const opened: number[] = [];
    for (const count of [1, 2, 3]) {
      await holds();
      opened.push(agent.opened.length);
      release();
      if (count < 3) await vi.waitFor(() => expect(agent.started).toHaveLength(count + 1));
    }
    await ended(3);
    expect(opened).toEqual([1, 2, 2]);
    expect(agent.started.map(({ text }) => text)).toEqual(["One", "Two", "Three"]);
    const { messages } = await shown();
    expect(messages.filter((each) => each.role === "person").map((each) => each.text)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
  });

  it("#4490: a question open while a skill changes stays open and is answered, and what is allowed for good still is in the new session", async () => {
    const command = (id: string): ScriptStep => ({
      type: "ask",
      id,
      kind: "approval",
      prompt: "git status",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      action: { kind: "command", command: "git status", exact: true },
    });
    const question: ScriptStep = { type: "ask", id: "day", kind: "question", prompt: "Which day?" };
    const said: ScriptStep = { type: "say", pieces: ["Done"] };
    const { agent, peer, put, send, ended, shown } = await setUp([
      [command("run"), question, said],
    ]);
    const answer = async (requestId: string, how: Frame) => {
      const turnId = await vi.waitFor(async () => {
        const open = (await shown()).requests.find((each) => each.status === "open");
        expect(open).toMatchObject({ id: requestId });
        return open!.turnId;
      });
      await ask(peer, "command", "request.answer", { turnId, requestId, answer: how });
    };
    await send("Look");
    await answer("run", { optionId: "allow_once", always: true });
    await vi.waitFor(async () => expect((await shown()).requests).toHaveLength(2));
    put("skills/tide/SKILL.md", "New way.\n");
    await answer("day", { text: "Friday" });
    await ended(1);
    expect(agent.opened).toHaveLength(1);

    await send("Look again");
    // The command is not asked about: the question after it is the one open.
    await answer("day", { text: "Monday" });
    await ended(2);
    expect(agent.opened).toHaveLength(2);
    expect((await shown()).requests.map(({ id, answer }) => [id, answer])).toEqual([
      ["run", { optionId: "allow_once", always: true }],
      ["day", { text: "Friday" }],
      ["run", { optionId: "allow_once", standing: true }],
      ["day", { text: "Monday" }],
    ]);
  });

  it("#4490: a skill too large to read reaches the next run once it changed, and opens no session while it is left alone", async () => {
    const { folder, put, run } = await setUp();
    mkdirSync(join(folder, "skills/tide/many"));
    for (let i = 0; i < BOT_COPY_FILES_MAX; i++) put(`skills/tide/many/${i}`, "");
    expect([await run(), await run(), await run()]).toEqual([1, 0, 0]);
    put("skills/tide/scripts/read.sh", "echo another\n");
    expect([await run(), await run()]).toEqual([1, 0]);
  });

  it("#4490: what a session was opened with counts: a change as the last one closed is in it, one as it opened is not, and one taken back since is a change", async () => {
    const { as, put, run } = await setUp();
    await run();
    const once = (when: "opens" | "closes", change: () => void) => {
      as[when] = () => {
        as[when] = () => {};
        change();
      };
    };
    // After the run looked and before its session opened: that session has it.
    put("skills/tide/SKILL.md", "First.\n");
    once("closes", () => put("skills/tide/SKILL.md", "Second.\n"));
    expect([await run(), await run()]).toEqual([1, 0]);
    // Put back as the run that opened the session found it: the session was opened with another.
    put("skills/tide/SKILL.md", "First.\n");
    once("closes", () => put("skills/tide/SKILL.md", "Second.\n"));
    expect(await run()).toBe(1);
    put("skills/tide/SKILL.md", "First.\n");
    expect(await run()).toBe(1);
    // As the program started: it may have looked before, so the next run opens another.
    put("skills/tide/SKILL.md", "Third.\n");
    once("opens", () => put("skills/tide/SKILL.md", "Fourth.\n"));
    expect([await run(), await run(), await run()]).toEqual([1, 1, 0]);
  });

  it("#4490: skills that can't be read at a run's start open no session, and are held to once they can", async () => {
    /** A skill too large to read; `listed` is null for one there is no room to list. */
    const skill = (listed: string | null, main = "1"): SeenSkill => ({
      ...{ path: "skills/tide/SKILL.md", main, listed, listedAll: true, whole: "large" },
    });
    type Seen = ReadonlyMap<string, SeenSkill | null>;
    let now: Seen | undefined;
    const record = testRecord();
    const clock = manualClock();
    clock.advance(10_000);
    const folder = tempDir("bot-");
    const agent = new ScriptedAgent({
      turns: Array.from({ length: 16 }, () => [{ type: "say", pieces: ["Done"] }]),
      sessionId: CONVERSATION,
      capabilities: { canResumeAfterRestart: true },
    });
    const runner = createTurnRunner({
      record,
      agents: new Map([["codex", agent]]),
      resolveBot: async () => ({ folder, agent: "codex", instructions: "" }),
      live: new Live(),
      clock,
      skills: {
        link: () => [],
        read() {
          if (now === undefined) throw new Error("not now");
          return now;
        },
      },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    onTestFinished(() => worker.stop());
    const taskId = taskIdOf(createTask(record));
    let sent = 0;
    const run = async () => {
      const opened = agent.opened.length;
      sendMessage(record, taskId, `m-${++sent}`, 2000 + sent);
      await vi.waitFor(() =>
        expect(record.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(
          Array(sent).fill("finished"),
        ),
      );
      return agent.opened.length - opened;
    };
    const tide = (seen: SeenSkill | null): Seen => new Map([["tide", seen]]);
    const steps: [what: string, seen: Seen | undefined, opened: number][] = [
      ["the first session", tide(skill("a")), 1],
      ["none can be read", undefined, 0],
      ["this one can't", tide(null), 0],
      ["there is no room to list it", tide(skill(null)), 0],
      ["as it was", tide(skill("a")), 0],
      ["it changed", tide(skill("b")), 1],
      ["it can't be listed, and its SKILL.md changed", tide(skill(null, "2")), 1],
      ["the same again", tide(skill(null, "2")), 0],
      ["it can be listed: it may have changed", tide(skill("c", "2")), 1],
      ["this one can't, and another came", new Map([...tide(null), ["moon", skill("a")]]), 1],
      ["the same again", new Map([...tide(null), ["moon", skill("a")]]), 0],
      ["it can: it may have changed", new Map([...tide(skill("c")), ["moon", skill("a")]]), 1],
    ];
    for (const [what, seen, opened] of steps) {
      now = seen;
      expect(await run(), what).toBe(opened);
    }
    // A session opened while none could be read.
    now = undefined;
    clock.advance(SESSION_IDLE_MS + 1);
    expect(await run()).toBe(1);
    now = tide(skill("c"));
    expect([await run(), await run()]).toEqual([1, 0]);
  });
});
