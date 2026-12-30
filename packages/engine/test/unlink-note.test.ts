// What a bot is told once the person unlinks a task from a message (#6480), against what the
// engine then lets it read. Through a whole engine on its own home: the scripted agent takes each
// note, and calls the engine's own `read_task` from the same turn.
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type TurnInput } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

const UNLINKED = 'The person unlinked the thread "Budget" from a message.';
const REFUSED = 'The person unlinked the thread "Budget": you can no longer read it.';
const NO_LONGER_LINKED = { text: "That thread is no longer linked.", error: true };

/** A tool call as the agent of a turn makes one. */
type Call = (name: string, args: Frame) => Promise<{ text: string; error: boolean }>;

/** An engine with the ready bots Ada and Bo, and Ada's task Plan. */
async function engine() {
  const home = join(tempDir("unlink-note-"), "home");
  const clock = manualClock();
  const given: TurnInput[] = [];
  /** What a turn does before it answers, by its message's text. */
  const doing = new Map<string, (call: Call) => Promise<void>>();
  const kind = new ScriptedAgent({ turns: [] });
  const adapter: AgentAdapter = {
    kind: kind.kind,
    capabilities: () => kind.capabilities(),
    async openSession(input) {
      const { url, bearerToken } = input.toolServer!;
      let text = "";
      const work = async () => {
        const act = doing.get(text);
        if (act === undefined) return;
        const mcp = new Client({ name: "test", version: "1" });
        const headers = { Authorization: `Bearer ${bearerToken}` };
        await mcp.connect(
          new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
        );
        try {
          await act(async (name, args) => {
            const result = await mcp.callTool({ name, arguments: args });
            const said = (result.content as { text: string }[])[0]?.text ?? "";
            return { text: said, error: result.isError === true };
          });
        } finally {
          await mcp.close();
        }
      };
      const agent = new ScriptedAgent({
        turns: Array.from({ length: 10 }, () => [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Done"] },
        ]),
        clock: { sleep: work },
      });
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (given.push(turn), (text = turn.text), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const start = async () => {
    const running = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      clock,
    });
    onTestFinished(() => running.close());
    return { running, peer: await owner(running.port) };
  };
  let now = await start();
  const until = async (match: (frame: Frame) => boolean) => {
    for (;;) {
      const frame = await now.peer.next();
      if (match(frame)) return frame;
    }
  };
  let ids = 0;
  /** The first id a command made. */
  const command = async (kind: string, payload: Frame) => {
    const id = `c-${++ids}`;
    now.peer.send({ t: "command", id, kind, payload });
    const result = await until((frame) => frame.t === "result" && frame.id === id);
    expect(result, kind).toMatchObject({ ok: true });
    return String((result.made as string[] | undefined)?.[0]);
  };
  const task = (botId: string, title: string) => command("task.create", { botId, title });
  /** Sends a message, waits until its turn has ended, and gives its id and what the turn got. */
  const send = async (taskId: string, text: string, links: string[] = []) => {
    now.peer.send({ t: "follow", stream: "task", taskId });
    await until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    const id = await command("message.send", { taskId, text, links });
    await until(
      (frame) =>
        frame.t === "task.events" &&
        frame.taskId === taskId &&
        (frame.events as { kind: string; payload: Frame }[]).some(
          ({ kind, payload }) =>
            kind === "turn.ended" &&
            given.some((turn) => turn.text === text && turn.turnId === payload.turnId),
        ),
    );
    const turns = given.filter((each) => each.text === text);
    expect(turns).toHaveLength(1);
    return { id, context: turns[0]!.context ?? "", links: turns[0]!.links };
  };
  for (const name of ["Ada", "Bo"])
    await command("bot.create", { name, job: "", agent: "codex", permissions: "full" });
  const plan = await task("ada", "Plan");
  return {
    plan,
    command,
    task,
    send,
    /** Sends a message whose turn reads each of `ids`, and gives what it was told and read. */
    async reading(text: string, ...ids: string[]) {
      const reads: { text: string; error: boolean }[] = [];
      doing.set(text, async (call) => {
        for (const task_id of ids) reads.push(await call("read_task", { task_id }));
      });
      const sent = await send(plan, text);
      expect(reads).toHaveLength(ids.length);
      return { ...sent, reads };
    },
    doing,
    async restart() {
      await now.running.close();
      now = await start();
    },
  };
}

/** The lines of a turn's note that tell of an unlink. */
const unlinks = (context: string) =>
  context.split("\n").filter((line) => line.startsWith("The person unlinked"));

it("#6480: a bot isn't told it can't read its own task when the person unlinks it, once, also after a restart", async () => {
  const e = await engine();
  const budget = await e.task("ada", "Budget");
  await e.send(budget, "The budget is 40k");
  const linking = await e.send(e.plan, "See", [budget]);
  expect(linking.links).toEqual([{ taskId: budget, name: "Budget" }]);
  await e.command("message.unlink", { messageId: linking.id, taskId: budget });
  await e.restart();

  const next = await e.reading("Next", budget);
  expect(next.reads).toEqual([
    { text: expect.stringContaining("The budget is 40k"), error: false },
  ]);
  expect(unlinks(next.context)).toEqual([UNLINKED]);
  expect(next.links).toBeUndefined();

  await e.restart();
  expect(unlinks((await e.send(e.plan, "After")).context)).toEqual([]);
});

it("#6480: a bot is told it can't read another bot's task once its only link is gone, once, also after a restart", async () => {
  const e = await engine();
  const budget = await e.task("bo", "Budget");
  await e.send(budget, "The budget is 40k");
  const linking = await e.send(e.plan, "See", [budget]);
  expect((await e.reading("Before", budget)).reads[0]?.error).toBe(false);
  await e.command("message.unlink", { messageId: linking.id, taskId: budget });
  await e.restart();

  const next = await e.reading("Next", budget);
  expect(next.reads).toEqual([NO_LONGER_LINKED]);
  expect(unlinks(next.context)).toEqual([REFUSED]);
  expect(next.links).toBeUndefined();

  await e.restart();
  expect(unlinks((await e.send(e.plan, "After")).context)).toEqual([]);
});

it("#6480: two unlinked tasks of the same name are each told by whose they are", async () => {
  const e = await engine();
  const [own, others] = [await e.task("ada", "Budget"), await e.task("bo", "Budget")];
  const linking = await e.send(e.plan, "See", [others, own]);
  for (const taskId of [others, own])
    await e.command("message.unlink", { messageId: linking.id, taskId });
  const next = await e.reading("Next", others, own);
  expect(next.reads.map((read) => read.error)).toEqual([true, false]);
  expect(unlinks(next.context)).toEqual([REFUSED, UNLINKED]);
});

it("#6480: another bot's task that another message still links isn't said to be out of reach until that link goes too", async () => {
  const e = await engine();
  const budget = await e.task("bo", "Budget");
  const first = await e.send(e.plan, "See", [budget]);
  const second = await e.send(e.plan, "Also", [budget]);
  await e.command("message.unlink", { messageId: first.id, taskId: budget });
  const still = await e.reading("Still", budget);
  expect(still.reads[0]?.error).toBe(false);
  expect(unlinks(still.context)).toEqual([UNLINKED]);

  await e.command("message.unlink", { messageId: second.id, taskId: budget });
  const gone = await e.reading("Gone", budget);
  expect(gone.reads).toEqual([NO_LONGER_LINKED]);
  expect(unlinks(gone.context)).toEqual([REFUSED]);
});

it("#6480: a task the bot started with another bot isn't said to be out of reach when it is unlinked", async () => {
  const e = await engine();
  let started = "";
  e.doing.set("Ask Bo", async (call) => {
    const sent = await call("message_bot", { bot: "Bo", message: "How many loaves?" });
    started = /^Started task (\S+) of Bo\.$/.exec(sent.text)?.[1] ?? "";
  });
  await e.send(e.plan, "Ask Bo");
  expect(started).not.toBe("");
  await e.command("task.rename", { taskId: started, title: "Budget" });
  const linking = await e.send(e.plan, "See", [started]);
  await e.command("message.unlink", { messageId: linking.id, taskId: started });
  const next = await e.reading("Next", started);
  expect(next.reads[0]?.error).toBe(false);
  expect(unlinks(next.context)).toEqual([UNLINKED]);
});
