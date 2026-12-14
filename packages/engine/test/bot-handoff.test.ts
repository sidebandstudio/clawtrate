// One bot starts a task of another with `message_bot`, on a whole engine with scripted agents: the
// task it starts opens with the sender's brief, handed over on its own and never with the sender's
// conversation; the receiving bot reads the sender's task only from the task that task started;
// and the reply comes back to the sender's task as a brief of its own, with the task it came from.

import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import {
  briefIntro,
  briefTurnText,
  HISTORY_CLOSE,
  HISTORY_OPEN,
  replyIntro,
  replyTurnText,
} from "../src/turns/handoff.ts";
import {
  BEFORE_REPLY_BACK,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** A scripted agent whose sessions each play the next of `scripts`, and each turn's prompt. */
function agent(scripts: (readonly ScriptStep[])[][]) {
  const prompts: string[] = [];
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opened.push(input);
      const turns = scripts.shift() ?? [];
      const scripted = new ScriptedAgent({ turns, sessionId: `s-${opened.length}` });
      const session = await scripted.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: async (turn) => {
          await session.startTurn(turn);
          prompts.push(...scripted.prompts.splice(0));
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { adapter, prompts, opened };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result.ok, `${kind}: ${JSON.stringify(result.error)}`).toBe(true);
  return result;
}

const made = (result: Frame) => (result.made as string[])[0] as string;

/** An engine with Ada on `ada`'s agent and Bo on `bo`'s, the owner connected. */
async function engine(ada: AgentAdapter, bo: AgentAdapter) {
  const home = join(tempDir("engine-bot-handoff-"), "home");
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", ada],
      ["claude", bo],
    ]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const peer = await owner(started.port);
  peer.send({ t: "follow", stream: "shell" });
  const bot = async (name: string, kind: string) =>
    made(
      await command(peer, "bot.create", {
        name,
        job: `${name}'s job.`,
        agent: kind,
        permissions: "full",
      }),
    );
  const adaId = await bot("Ada", "codex");
  const boId = await bot("Bo", "claude");
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      [adaId, boId].every((id) =>
        (frame.bots as Frame[]).some((each) => each.id === id && each.status === "ready"),
      ),
  );
  peer.send({ t: "unfollow", stream: "shell" });

  /** The task as the engine holds it now. */
  const shown = async (taskId: string): Promise<Frame> => {
    peer.send({ t: "follow", stream: "task", taskId });
    const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    return frame;
  };
  /** Waits until the task has `count` turns, all ended. */
  const settled = async (taskId: string, count: number): Promise<Frame> => {
    for (;;) {
      const now = await shown(taskId);
      const turns = now.turns as Frame[];
      if (
        turns.length >= count &&
        turns.every((turn) => turn.status !== "queued" && turn.status !== "running")
      )
        return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const task = async (botId: string) =>
    made(await command(peer, "task.create", { botId, title: "Launch" }));
  return { peer, adaId, boId, shown, settled, task };
}

/** What a prompt hands over, between its marks. */
const handedIn = (prompt: string | undefined): string | undefined => {
  if (prompt === undefined) return undefined;
  const open = prompt.indexOf(HISTORY_OPEN);
  return open === -1
    ? undefined
    : prompt.slice(open, prompt.indexOf(HISTORY_CLOSE) + HISTORY_CLOSE.length);
};

const BRIEF = "What is six times seven? Answer with the number.";

describe("a task one bot starts on another", () => {
  it("opens with the sender's brief and none of its conversation; the reply comes back to the sender as a brief, with the task it came from", async () => {
    const adaTurns: ScriptStep[][] = [[], [say("Thanks, Bo says 42.")]];
    const boTurns: ScriptStep[][] = [[]];
    const ada = agent([adaTurns]);
    const bo = agent([boTurns]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    adaTurns[0]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    boTurns[0]!.push(
      { type: "tool", id: "read", tool: "read_task", input: { task_id: adaTask } },
      say("42"),
    );
    await command(e.peer, "message.send", {
      taskId: adaTask,
      text: "Our launch code is PELICAN. Ask Bo what six times seven is.",
    });

    // The reply came back and Ada's agent answered it in a second turn.
    const after = await e.settled(adaTask, 2);
    const asked = (after.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const boTask = String(asked?.startedTaskId);
    const boShown = await e.settled(boTask, 1);

    // Bo's first turn is the brief, handed over with its own intro, and the sender's words only.
    const prompt = bo.prompts[0]!;
    const handed = handedIn(prompt)!;
    expect(handed).toContain(briefIntro("Ada", "Launch", adaTask, true));
    expect(handed).toMatch(
      /\[The bot Ada, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\nWhat is six times seven/,
    );
    expect(prompt).not.toContain("PELICAN");
    expect(prompt).not.toContain("I asked Bo.");
    expect(prompt.endsWith(briefTurnText)).toBe(true);
    // The person sees the brief as Bo's task's first message, from Ada.
    const first = (boShown.messages as Frame[])[0]!;
    expect(first).toMatchObject({ text: BRIEF, fromBot: e.adaId });
    expect(first).not.toHaveProperty("fromTask");
    // read_task reaches Ada's task from the task it started.
    const read = (boShown.items as Frame[]).find((item) => item.title === "clawtrate: read_task");
    expect(read?.status).toBe("completed");

    // The reply in Ada's task: from Bo, with Bo's task, and Ada's agent given it as a brief.
    const reply = (after.messages as Frame[]).find((message) => message.fromBot === e.boId);
    expect(reply).toMatchObject({ text: "42", fromBot: e.boId, fromTask: boTask, role: "person" });
    const back = ada.prompts[1]!;
    const boTitle = String((boShown.task as Frame).title);
    expect(handedIn(back)).toContain(replyIntro("Bo", boTitle, boTask, true));
    expect(handedIn(back)).toMatch(/\[The bot Bo, [^\]]+\]\n42/);
    expect(back.endsWith(replyTurnText)).toBe(true);
    expect((after.turns as Frame[]).map((turn) => turn.status)).toEqual(["finished", "finished"]);
  });

  it("lets the receiving bot read the sender's task only from the task it started", async () => {
    const adaTurns: ScriptStep[][] = [[], [say("Noted.")]];
    const boLinked: ScriptStep[][] = [[say("42")]];
    const boOther: ScriptStep[][] = [[]];
    const ada = agent([adaTurns]);
    const bo = agent([boLinked, boOther]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    adaTurns[0]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    await command(e.peer, "message.send", { taskId: adaTask, text: "Ask Bo." });
    await e.settled(adaTask, 2);

    // Another task of Bo's, which Ada's call did not start, is refused Ada's task.
    const other = await e.task(e.boId);
    boOther[0]!.push(
      { type: "tool", id: "read", tool: "read_task", input: { task_id: adaTask } },
      say("Done."),
    );
    await command(e.peer, "message.send", { taskId: other, text: "Read Ada's task." });
    const shown = await e.settled(other, 1);
    const read = (shown.items as Frame[]).find((item) => item.title === "clawtrate: read_task");
    expect(read?.status).toBe("failed");
    expect(String(read?.detail)).toContain("That is not a task of yours or one you started.");
    // And a person's message there is no brief.
    expect(handedIn(bo.prompts[1])).toBeUndefined();
  });

  it("brings no reply back to a call that waited: the call returned it", async () => {
    const adaTurns: ScriptStep[][] = [[]];
    const ada = agent([adaTurns]);
    const bo = agent([[[say("42")]]]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    adaTurns[0]!.push(
      {
        type: "tool",
        id: "ask",
        tool: "message_bot",
        input: { bot: "Bo", message: BRIEF, wait: true },
      },
      say("Bo says 42."),
    );
    await command(e.peer, "message.send", { taskId: adaTask, text: "Ask Bo and wait." });
    const after = await e.settled(adaTask, 1);
    const asked = (after.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    await e.settled(String(asked?.startedTaskId), 1);
    const again = await e.settled(adaTask, 1);
    expect((again.turns as Frame[]).length).toBe(1);
    expect((again.messages as Frame[]).some((each) => each.fromBot === e.boId)).toBe(false);
  });

  it("brings no reply back to a turn that answers a reply", async () => {
    const adaTurns: ScriptStep[][] = [[], []];
    const ada = agent([adaTurns]);
    const bo = agent([[[say("42")]], [[say("43")]]]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    adaTurns[0]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    // Answering the reply, Ada asks again: that reply stays in Bo's task.
    adaTurns[1]!.push(
      {
        type: "tool",
        id: "again",
        tool: "message_bot",
        input: { bot: "Bo", message: "And 6×7+1?" },
      },
      say("Asked again."),
    );
    await command(e.peer, "message.send", { taskId: adaTask, text: "Ask Bo." });
    const after = await e.settled(adaTask, 2);
    const items = (after.items as Frame[]).filter(
      (item) => item.title === "clawtrate: message_bot",
    );
    expect(items).toHaveLength(2);
    await e.settled(String(items[1]?.startedTaskId), 1);
    const again = await e.settled(adaTask, 2);
    expect((again.turns as Frame[]).length).toBe(2);
    expect((again.messages as Frame[]).filter((each) => each.fromBot === e.boId)).toHaveLength(1);
  });
});

describe("migration 46", () => {
  it("brings no reply back for a handoff from before, and gives no message from before a task it came from", () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    sendMessage(before, taskId, "send-1");
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`
      ${BEFORE_REPLY_BACK}
      INSERT INTO handoffs (task_id, source_task_id, source_turn_id, tool, bot_id, turn_id)
        VALUES ('started', '${taskId}', 'turn', 'message_bot', 'bo', NULL);
      UPDATE meta SET value = '45' WHERE key = 'schema_version';
    `);
    db.close();
    const record = testRecord(path);
    expect(record.view((state) => state.handoffOf("started"))?.replyBack).toBe(false);
    const [message] = record.snapshot(taskId).messages;
    expect(message).toBeDefined();
    expect(message).not.toHaveProperty("fromTask");
  });
});
