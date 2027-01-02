// The engine's own calls, against a whole engine with the scripted agent: a call its tool handler
// took with the ticket the adapter got for the call's item is that item, marked with the tool and
// the title of the record it acted on; any other call is not, whatever it is called.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
  type ToolServer,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** The task as the engine holds it once its last turn has ended. */
async function ended(peer: Peer, taskId: string, turns = 1): Promise<Frame> {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const done = (shown.turns as Frame[]).filter((turn) => turn.status === "finished");
    if (done.length >= turns) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const made = (result: Frame) => (result.made as string[])[0] as string;

/** The items as the person's app reads them: id, status and what says they are the engine's. */
const calls = (shown: Frame) =>
  (shown.items as Frame[]).map(({ id, status, engineTool, engineTitle, existed }) => ({
    id,
    status,
    ...(engineTool === undefined ? {} : { engineTool }),
    ...(engineTitle === undefined ? {} : { engineTitle }),
    ...(existed === undefined ? {} : { existed }),
  }));

/**
 * An engine with one bot on the scripted agent playing `turns`; `server` changes the tool server
 * the agent is given, as an agent whose calls carry no proof, or the wrong one, would have it.
 */
async function engineWith(
  turns: ScriptStep[][],
  server: (given: ToolServer) => ToolServer = (given) => given,
) {
  const home = join(tempDir("engine-calls-"), "home");
  const agent = new ScriptedAgent({ turns });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (input: OpenSessionInput) =>
      agent.openSession(
        input.toolServer === undefined ? input : { ...input, toolServer: server(input.toolServer) },
      ),
  } as AgentAdapter;
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Draws.", agent: "codex" }),
  );
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  mkdirSync(join(home, "bots", botId, "out"), { recursive: true });
  writeFileSync(join(home, "bots", botId, "out", "chart.png"), PICTURE);
  return { peer, botId };
}

async function run(peer: Peer, botId: string, title: string): Promise<Frame> {
  const taskId = made(await command(peer, "task.create", { botId, title }));
  await command(peer, "message.send", { taskId, text: "Go" });
  return ended(peer, taskId);
}

describe("the engine's own calls, with the scripted agent", () => {
  it("marks each call its handler took with the tool and the record's title, and a file that couldn't be sent with its name", async () => {
    const { peer, botId } = await engineWith([
      [
        { type: "tool", id: "read", tool: "read_task", input: {} },
        { type: "tool", id: "sent", tool: "send_file", input: { path: "out/chart.png" } },
        { type: "tool", id: "missing", tool: "send_file", input: { path: "out/none.png" } },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const shown = await run(peer, botId, "Harbour notes");
    expect(calls(shown)).toEqual([
      { id: "read", status: "completed", engineTool: "read_task", engineTitle: "Harbour notes" },
      { id: "sent", status: "completed", engineTool: "send_file", engineTitle: "chart.png" },
      // Answered by the engine, refused: its mark stays, with the name the bot asked for.
      { id: "missing", status: "failed", engineTool: "send_file", engineTitle: "none.png" },
    ]);
  });

  it("#3546: marks a remember that found its item already there, so its row offers nothing to undo", async () => {
    const save = { scope: "bot", text: "Keeps a weekly plan." };
    const { peer, botId } = await engineWith([
      [
        { type: "tool", id: "saved", tool: "remember", input: save },
        { type: "tool", id: "again", tool: "remember", input: save },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    expect(calls(await run(peer, botId, "Plan"))).toEqual([
      { id: "saved", status: "completed", engineTool: "remember", engineTitle: save.text },
      {
        id: "again",
        status: "completed",
        engineTool: "remember",
        engineTitle: save.text,
        existed: true,
      },
    ]);
  });

  it("#9603: a file that couldn't be sent is named, also where the bot asks before it sends one, and one the person declined is not", async () => {
    const send = (id: string, path: string): ScriptStep => ({
      type: "tool",
      id,
      tool: "send_file",
      input: { path },
    });
    const { peer, botId } = await engineWith([
      [send("missing", "out/none.png"), send("declined", "out/chart.png")],
    ]);
    const askFirst = { add: ["mcp__clawtrate__send_file"] };
    const set = await command(peer, "bot.update", { botId, edit: { askFirst } });
    expect(set).toMatchObject({ ok: true });
    const taskId = made(await command(peer, "task.create", { botId, title: "Harbour notes" }));
    await command(peer, "message.send", { taskId, text: "Go" });
    let asked: Frame | undefined;
    while (asked === undefined) {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(
        peer,
        (each) => each.t === "task.snapshot" && each.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      asked = (shown.requests as Frame[])[0];
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const { turnId, id: requestId } = asked;
    await command(peer, "request.answer", { turnId, requestId, answer: { optionId: "decline" } });
    expect(calls(await ended(peer, taskId))).toEqual([
      { id: "missing", status: "failed", engineTool: "send_file", engineTitle: "none.png" },
      { id: "declined", status: "failed", engineTool: "send_file" },
    ]);
  });

  it("keeps the title the record had at the call: a later rename leaves it", async () => {
    const { peer, botId } = await engineWith([
      [{ type: "tool", id: "read", tool: "read_task", input: {} }],
    ]);
    const shown = await run(peer, botId, "Harbour notes");
    const taskId = (shown.items as Frame[])[0]!.taskId as string;
    await command(peer, "task.rename", { taskId, title: "Aurora forecast" });
    const again = await ended(peer, taskId);
    expect((again.task as Frame).title).toBe("Aurora forecast");
    expect(calls(again)).toEqual([
      { id: "read", status: "completed", engineTool: "read_task", engineTitle: "Harbour notes" },
    ]);
  });

  it("marks a call while it runs, before its handler answers", async () => {
    const { peer, botId } = await engineWith([
      [{ type: "tool", id: "asking", tool: "ask_question", input: { question: "Which harbour?" } }],
    ]);
    const taskId = made(await command(peer, "task.create", { botId, title: "Harbour notes" }));
    await command(peer, "message.send", { taskId, text: "Go" });
    // The handler holds the call until the person answers: the item is marked already.
    let shown: Frame;
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
      peer.send({ t: "unfollow", stream: "task", taskId });
      if ((shown.requests as Frame[]).length > 0 && (shown.items as Frame[])[0]?.engineTool) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(calls(shown)).toEqual([{ id: "asking", status: "running", engineTool: "ask_question" }]);
    const request = (shown.requests as Frame[])[0]!;
    await command(peer, "request.answer", {
      taskId,
      turnId: request.turnId,
      requestId: request.id,
      answer: { text: "The north one." },
    });
    expect(calls(await ended(peer, taskId))).toEqual([
      { id: "asking", status: "completed", engineTool: "ask_question" },
    ]);
  });

  it("keeps a title longer than a row shows in full: the app shortens it", async () => {
    const long = "The tide tables for every harbour on the coast this winter, with notes".repeat(2);
    const { peer, botId } = await engineWith([
      [{ type: "tool", id: "read", tool: "read_task", input: {} }],
    ]);
    const shown = await run(peer, botId, long);
    expect(calls(shown)).toEqual([
      { id: "read", status: "completed", engineTool: "read_task", engineTitle: long },
    ]);
  });

  it("does not mark a call of the same name from another server, nor a call that came without its ticket", async () => {
    const { peer, botId } = await engineWith(
      [
        [
          // Another tool server's call of the same name, as the program shows it.
          {
            type: "work",
            id: "other",
            kind: "tool_call",
            status: "completed",
            title: "clawtrate: read_task",
            input: {},
          },
          // A call that reaches the engine's handler with no ticket: it can't be proved this item.
          { type: "tool", id: "unproved", tool: "read_task", input: {} },
        ],
      ],
      ({ url, bearerToken }) => ({ url, bearerToken }),
    );
    const shown = await run(peer, botId, "Harbour notes");
    expect(calls(shown)).toEqual([
      { id: "other", status: "completed" },
      { id: "unproved", status: "completed" },
    ]);
  });

  it("marks only the item a ticket was made for, and a ticket proves one call only", async () => {
    let first: string | undefined;
    const { peer, botId } = await engineWith(
      [
        [
          { type: "tool", id: "elsewhere", tool: "read_task", input: {} },
          { type: "tool", id: "once", tool: "read_task", input: {} },
          { type: "tool", id: "again", tool: "read_task", input: {} },
        ],
      ],
      (given) => ({
        ...given,
        ticket: (turnId, itemId) => {
          // Made for another item than the call's own.
          if (itemId === "elsewhere") return given.ticket!(turnId, "not-this-item");
          // The same ticket sent with a second call.
          first ??= given.ticket!(turnId, itemId);
          return first;
        },
      }),
    );
    const shown = await run(peer, botId, "Harbour notes");
    expect(calls(shown)).toEqual([
      { id: "elsewhere", status: "completed" },
      { id: "once", status: "completed", engineTool: "read_task", engineTitle: "Harbour notes" },
      { id: "again", status: "completed" },
    ]);
  });
});
