// One bot starts a task of another with `message_bot`, on a whole engine with scripted agents: the
// task it starts opens with the sender's brief, handed over on its own and never with the sender's
// conversation; the receiving bot never reads the task it was asked from, whoever started that task;
// and the reply comes back to the sender's task as a brief of its own, with the task it came from.

import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
  type SteerInput,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { LAST_MESSAGE_TEXT, MOVED_ON_TEXT, NAMED_FILE_TEXT } from "../src/situation.ts";
import {
  MAX_MESSAGE_FILE_BYTES,
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
} from "../src/wire/frames.ts";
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
import { ASKED_HERE } from "../src/tools/start-brief.ts";
import { taskResult } from "../src/turns/task-result.ts";
import type { Handoff, StateView, Turn } from "../src/types.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/**
 * A scripted agent whose sessions each play the next of `scripts`, and each turn's prompt. With
 * `canSteer`, it takes steers, each kept as it was given.
 */
function agent(scripts: (readonly ScriptStep[])[][], { canSteer = false } = {}) {
  const prompts: string[] = [];
  const opened: OpenSessionInput[] = [];
  const steers: SteerInput[] = [];
  const capabilities = { canSteer };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    async openSession(input) {
      opened.push(input);
      const turns = scripts.shift() ?? [];
      const scripted = new ScriptedAgent({ turns, capabilities, sessionId: `s-${opened.length}` });
      const session = await scripted.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: async (turn) => {
          await session.startTurn(turn);
          prompts.push(...scripted.prompts.splice(0));
        },
        steerTurn: (steer) => (steers.push(steer), session.steerTurn(steer)),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { adapter, prompts, opened, steers };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** What each of `calls` returns to the session of `server`, called as its program calls it. */
async function toolResults(
  server: { url: string; bearerToken: string },
  calls: [name: string, args: Frame][],
): Promise<{ error: boolean; text: string }[]> {
  const mcp = new Client({ name: "test", version: "1" });
  const headers = { Authorization: `Bearer ${server.bearerToken}` };
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }),
  );
  try {
    const results = [];
    for (const [name, args] of calls) {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      results.push({ error: result.isError === true, text });
    }
    return results;
  } finally {
    await mcp.close();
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
  return { home, engineId: started.engineId, peer, adaId, boId, shown, settled, task };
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

const delegate = (handoff: "here" | "task"): ScriptStep => ({
  type: "tool",
  id: "start",
  tool: "start_task",
  input: { handoff, message: BRIEF },
});

describe("a request handed to a task of the same bot", () => {
  it("F-587: ends the starting turn and delivers one complete answer without a second turn", async () => {
    const result = "The answer is 42. " + "Long report. ".repeat(1700) + "End of report.";
    const ada = agent([
      [[say("I'll start that task."), delegate("here"), say("A second draft.")]],
      [[say("Progress only."), say(result)], [say("A later, separate answer.")]],
      [[say("Following up.")]],
    ]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    await command(e.peer, "message.send", {
      taskId,
      text: "Start a task and put the answer here.",
    });
    const source = await e.settled(taskId, 1);
    expect(source.turns).toMatchObject([{ status: "finished" }]);
    expect(source.items).toMatchObject([
      { engineTool: "start_task", status: "completed", startedTaskId: expect.any(String) },
    ]);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    const task = await e.settled(child, 1);
    expect(task.messages).toMatchObject([
      { text: BRIEF },
      { text: "Progress only." },
      { text: result },
    ]);
    expect(ada.prompts).toHaveLength(2);
    expect(ada.opened[1]!.instructions).toContain("started by the bot Ada");
    expect(ada.prompts[1]).toContain("Clawtrate delivers your final answer");
    await command(e.peer, "message.send", { taskId: child, text: "For this task only." });
    await e.settled(child, 2);
    const after = await e.shown(taskId);
    expect(after.turns).toHaveLength(1);
    expect(after.messages).toMatchObject([
      { role: "person" },
      { text: "I'll start that task." },
      { text: result, role: "bot", status: "whole", fromTask: child, turnId: null },
    ]);
    await command(e.peer, "message.send", { taskId, text: "Explain the answer." });
    await e.settled(taskId, 2);
    expect(ada.prompts[3]).toContain("already been delivered");
    expect(ada.prompts[3]).toContain(child);
    expect(ada.prompts[3]).toContain("The answer is 42.");
    expect(ada.prompts[3]!.split("The answer is 42.")).toHaveLength(2);
    expect(ada.prompts[3]).not.toContain("A later, separate answer.");
  });

  it.each(["here", "task"] as const)(
    "#7371: the chat's row says that its run only handed the work on (%s), the task's that it finished, and the chat's next run's end is its own",
    async (handoff) => {
      const ada = agent([[[delegate(handoff)]], [[say("42")]], [[say("Following up.")]]]);
      const e = await engine(ada.adapter, agent([]).adapter);
      const taskId = await e.task(e.adaId);
      const rows = async (...ids: string[]) => {
        e.peer.send({ t: "follow", stream: "shell" });
        const { tasks } = await until(e.peer, (frame) => frame.t === "shell");
        e.peer.send({ t: "unfollow", stream: "shell" });
        return ids.map((id) => {
          const { status, endedAs } = (tasks as Frame[]).find((each) => each.id === id)!;
          return [status, endedAs];
        });
      };
      await command(e.peer, "message.send", { taskId, text: "Start a task for this." });
      const source = await e.settled(taskId, 1);
      const child = String((source.items as Frame[])[0]!.startedTaskId);
      await e.settled(child, 1);
      expect(await rows(taskId, child)).toEqual([
        ["done", "handed-on"],
        ["done", undefined],
      ]);
      await command(e.peer, "message.send", { taskId, text: "And now?" });
      await e.settled(taskId, 2);
      expect(await rows(taskId)).toEqual([["done", undefined]]);
    },
  );

  it("#4745: a task that only said notes on the way hands back what it said", async () => {
    const ada = agent([
      [[delegate("here")]],
      [[{ type: "say", pieces: ["Still looking at the numbers."], phase: "commentary" }]],
    ]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId, text: "Start a task and put it here." });
    const source = await e.settled(taskId, 1);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    await e.settled(child, 1);
    const after = await e.shown(taskId);
    expect(
      (after.messages as Frame[]).filter((message) => message.fromTask === child),
    ).toMatchObject([{ text: "Still looking at the numbers.", role: "bot" }]);
  });

  it("#4318: the run that handed it off keeps what it used till then, apart from the task's own", async () => {
    const used = (read: number): ScriptStep => ({
      type: "usage",
      of: "turn",
      count: { tokens: { read, reread: 0, written: 1 } },
    });
    const ada = agent([[[used(100), delegate("here")]], [[used(7), say("42")]]]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId, text: "Start a task for this." });
    const source = await e.settled(taskId, 1);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    await e.settled(child, 1);
    e.peer.send({ t: "read", id: "use", kind: "work.counts", payload: { since: 0, use: true } });
    const answer = await until(e.peer, (frame) => frame.t === "answer" && frame.id === "use");
    const rows = (answer.value as { rows: Frame[] }).rows;
    // Its program was ended as the task took over, so a call of it may be missing.
    expect(rows.find((row) => row.taskId === taskId)).toMatchObject({
      counted: 1,
      partly: 1,
      used: { tokens: { read: 100, reread: 0, written: 1 } },
    });
    expect(rows.find((row) => row.taskId === child)).toMatchObject({
      counted: 1,
      partly: 0,
      used: { tokens: { read: 7, reread: 0, written: 1 } },
    });
  });

  for (const [kind, steps] of [
    [
      "marked parts",
      [
        { type: "say", pieces: ["First section."], phase: "partial_answer" },
        { type: "say", pieces: ["Working."], phase: "commentary" },
        { type: "say", pieces: ["Last section."], phase: "final_answer" },
      ],
    ],
    [
      "blocks of the final response",
      [
        { type: "say", pieces: ["Working."], responseId: "first" },
        { type: "say", pieces: ["First section."], responseId: "second" },
        { type: "say", pieces: ["Last section."], responseId: "second" },
      ],
    ],
  ] as const) {
    it(`F-587: returns all ${kind} and skips progress`, async () => {
      const ada = agent([[[delegate("here")]], [steps]]);
      const e = await engine(ada.adapter, agent([]).adapter);
      const taskId = await e.task(e.adaId);
      await command(e.peer, "message.send", {
        taskId,
        text: "Have a task write the report and send it here.",
      });
      const source = await e.settled(taskId, 1);
      const child = String((source.items as Frame[])[0]!.startedTaskId);
      await e.settled(child, 1);
      expect((await e.shown(taskId)).messages).toMatchObject([
        { role: "person" },
        { text: "First section.\n\nLast section.", fromTask: child },
      ]);
    });
  }

  for (const end of [
    { type: "end", outcome: "stopped" },
    { type: "end", outcome: "failed", failure: { kind: "other", message: "Could not finish." } },
    // A finished one hands back what it said (#4745).
  ] as const) {
    it(`leaves progress in the task when its turn is ${end.outcome} without an answer`, async () => {
      const ada = agent([
        [[delegate("here"), say("Duplicate.")]],
        [[{ type: "say", pieces: ["Starting."], phase: "commentary" }, end]],
      ]);
      const e = await engine(ada.adapter, agent([]).adapter);
      const taskId = await e.task(e.adaId);
      await command(e.peer, "message.send", {
        taskId,
        text: "Give this job to a task and return the result.",
      });
      const source = await e.settled(taskId, 1);
      const child = String((source.items as Frame[])[0]!.startedTaskId);
      expect((await e.settled(child, 1)).turns).toMatchObject([{ status: end.outcome }]);
      expect((await e.shown(taskId)).messages).toMatchObject([{ role: "person" }]);
      expect(ada.prompts).toHaveLength(2);
    });
  }

  it("F-587: carries the request's attachment and returns an independent file with the result", async () => {
    const ada = agent([
      [[delegate("here"), say("I did it again.")]],
      [
        [
          {
            type: "tool",
            tool: "send_file",
            id: "doc",
            input: { path: "report.txt", caption: "Report" },
          },
          say("[Ready](report.txt)"),
        ],
      ],
    ]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    writeFileSync(join(e.home, "bots", e.adaId, "report.txt"), "The result");
    const call = async (kind: string, payload: Frame) => {
      const id = `f-${++ids}`;
      e.peer.send({ t: kind === "task.file" ? "read" : "call", id, kind, payload });
      const answer = await until(e.peer, (frame) => frame.t === "answer" && frame.id === id);
      expect(answer.ok).toBe(true);
      return answer.value as Frame;
    };
    const bytes = Buffer.from("Source material");
    const { uploadId } = await call("file.put.begin", {
      taskId,
      name: "notes.txt",
      size: bytes.length,
    });
    await call("file.put.piece", { uploadId, offset: 0, bytes: bytes.toString("base64") });
    const { fileId } = await call("file.put.end", { uploadId });
    await command(e.peer, "message.send", {
      taskId,
      text: "Start a task and send the report here.",
      files: [fileId],
    });
    const source = await e.settled(taskId, 1);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    const task = await e.settled(child, 1);
    const [brief, output] = task.messages as Frame[];
    const copy = (brief!.files as Frame[])[0]!;
    expect(copy.id).not.toBe(fileId);
    expect(await call("task.file", { taskId: child, fileId: copy.id, offset: 0 })).toMatchObject({
      name: "notes.txt",
      bytes: bytes.toString("base64"),
    });
    expect(ada.prompts[1]).toContain("notes.txt");
    const after = await e.shown(taskId);
    expect(after.messages).toMatchObject([
      { role: "person" },
      { role: "bot", text: "Report", fromTask: child, file: { name: "report.txt" } },
      { fromTask: child },
    ]);
    const file = (after.messages as Frame[])[1]!.file as Frame;
    expect(file.id).not.toBe((output!.file as Frame).id);
    expect((after.messages as Frame[])[2]!.text).toBe(
      `[Ready](clawtrate://file/${e.engineId}/${taskId}/${file.id})`,
    );
    const save = (message: Frame) =>
      e.peer.call("message.save", { messageId: message.id, saved: true });
    const [, caption, answer] = after.messages as Frame[];
    expect.soft(await save(output!)).toMatchObject({ ok: false });
    expect.soft(await save(caption!)).toMatchObject({ ok: false });
    await command(e.peer, "task.delete", { taskId: child });
    expect(await save(answer!)).toMatchObject({ ok: true });
    expect(await call("task.file", { taskId, fileId: file.id, offset: 0 })).toMatchObject({
      bytes: Buffer.from("The result").toString("base64"),
    });
  });

  it("returns a document's formats as one document of the asking task, under an id of its own", async () => {
    const send = (id: string, path: string, document: string): ScriptStep => ({
      type: "tool",
      tool: "send_file",
      id,
      input: { path, document },
    });
    const ada = agent([
      [[delegate("here"), say("Done.")]],
      [
        [
          send("pdf", "report.pdf", "Trail report"),
          send("docx", "report.docx", "Trail report"),
          say("Both formats."),
        ],
      ],
    ]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    writeFileSync(join(e.home, "bots", e.adaId, "report.pdf"), "%PDF-1.4 report");
    writeFileSync(join(e.home, "bots", e.adaId, "report.docx"), "PK report");
    await command(e.peer, "message.send", { taskId, text: "Write the report in a task." });
    const source = await e.settled(taskId, 1);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    const there = ((await e.settled(child, 1)).messages as Frame[])
      .filter((each) => each.file)
      .map((each) => (each.file as Frame).document as Frame);
    await saidIn(e, taskId, "Both formats.");
    const here = ((await e.shown(taskId)).messages as Frame[])
      .filter((each) => each.file)
      .map((each) => (each.file as Frame).document as Frame);
    expect(here).toEqual([
      { id: expect.any(String), name: "Trail report" },
      { id: here[0]!.id, name: "Trail report" },
    ]);
    expect(here[0]!.id).not.toBe(there[0]!.id);
  });

  it("#6999: an app shown in a task comes back to the asking task as the app", () => {
    const type = "application/vnd.clawtrate.page";
    const file = { id: "made", name: "Gym.html", type, size: 10, app: "gym" };
    const state = {
      engineId: "engine",
      task: () => ({ id: "source", botId: "bot", archivedAt: null }),
      turn: () => ({ taskId: "source", stopRequested: false, status: "completed" }),
      messages: () => [{ turnId: "turn", role: "bot", text: "", file }],
      lastOrdinal: () => 0,
      taskFileBytes: () => 0,
    } as unknown as StateView;
    const handoff = {
      ...{ replyBack: true, sourceTaskId: "source", sourceTurnId: "asked", botId: "bot" },
    } as unknown as Handoff;
    const turn = { id: "turn", taskId: "child", stopRequested: false } as unknown as Turn;
    const [sent] = taskResult(state, handoff, turn, () => "copy", undefined, {});
    expect(sent!.payload.file).toMatchObject({ id: "copy", app: "gym" });
  });

  it("#4210: returns a page's versions with their page's first version, under ids of the asking task", () => {
    const type = "application/vnd.clawtrate.page";
    const file = (id: string, more: object = {}) => ({
      turnId: "turn",
      role: "bot",
      text: "",
      file: { id, name: "Budget.html", type, size: 10, ...more },
    });
    // The page's first version was made in an earlier turn of that task, which isn't returned.
    const messages = [
      file("b", { updates: "a", page: "a" }),
      file("b2", { updates: "b", page: "a" }),
      file("b3", { updates: "b2", page: "a" }),
      file("sheet", { type: "text/csv" }),
      file("sheet2", { type: "text/csv", updates: "sheet" }),
    ];
    const state = {
      engineId: "engine",
      task: () => ({ id: "source", botId: "bot", archivedAt: null }),
      turn: () => ({ taskId: "source", stopRequested: false, status: "completed" }),
      messages: () => messages,
      lastOrdinal: () => 0,
      taskFileBytes: () => 0,
    } as unknown as StateView;
    const handoff = {
      replyBack: true,
      sourceTaskId: "source",
      sourceTurnId: "asked",
      botId: "bot",
    } as unknown as Handoff;
    const turn = { id: "turn", taskId: "child", stopRequested: false } as unknown as Turn;
    let made = 0;
    const files = taskResult(state, handoff, turn, () => `new-${++made}`, undefined, {}).map(
      ({ payload }) => payload.file as Frame,
    );
    const [b, b2, b3, sheet, sheet2] = files as [Frame, Frame, Frame, Frame, Frame];
    expect(files).toHaveLength(5);
    expect(b).not.toHaveProperty("updates");
    expect(b).not.toHaveProperty("page");
    expect(b2).toMatchObject({ updates: b.id, page: b.id });
    expect(b3).toMatchObject({ updates: b2.id, page: b.id });
    expect(sheet2).toMatchObject({ updates: sheet.id });
    expect(sheet2).not.toHaveProperty("page");
  });

  it("F-587: leaves a task-only answer in that task and also ends the starting turn", async () => {
    const ada = agent([[[delegate("task"), say("A duplicate answer.")]], [[say("Only here.")]]]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId, text: "Give this job to a task." });
    const source = await e.settled(taskId, 1);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    expect((await e.settled(child, 1)).messages).toMatchObject([
      { text: BRIEF },
      { text: "Only here." },
    ]);
    expect((await e.shown(taskId)).messages).toMatchObject([{ role: "person" }]);
  });
});

type Engine = Awaited<ReturnType<typeof engine>>;

/** A file the person puts in the task, sent with no message yet: its id. */
async function upload(e: Engine, taskId: string, name: string, text: string): Promise<string> {
  const call = async (kind: string, payload: Frame) => {
    const id = `u-${++ids}`;
    e.peer.send({ t: "call", id, kind, payload });
    const answer = await until(e.peer, (frame) => frame.t === "answer" && frame.id === id);
    expect(answer.ok, `${kind}: ${JSON.stringify(answer.error)}`).toBe(true);
    return answer.value as Frame;
  };
  const bytes = Buffer.from(text);
  const { uploadId } = await call("file.put.begin", { taskId, name, size: bytes.length });
  await call("file.put.piece", { uploadId, offset: 0, bytes: bytes.toString("base64") });
  return String((await call("file.put.end", { uploadId })).fileId);
}

/** Waits until the task shows a message with `text`. */
async function saidIn(e: Engine, taskId: string, text: string): Promise<void> {
  while (!((await e.shown(taskId)).messages as Frame[]).some((each) => each.text === text)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The names of the files a message carries, as a socket's frame or the record's. */
const names = (message: { files?: unknown } | undefined) =>
  ((message?.files ?? []) as { name: string }[]).map((file) => file.name);

/** A turn that starts with no file, takes a steer, then hands the work to a task. */
const steeredThenHanded = (handoff: "here" | "task"): ScriptStep[] => [
  say("Ready"),
  { type: "heed", saying: "Heard: " },
  delegate(handoff),
];

describe("files from a steer, in a request handed to a task of the same bot", () => {
  for (const handoff of ["here", "task"] as const) {
    it(`carries a file from a steer the agent took to the task, with ${handoff}`, async () => {
      const ada = agent([[steeredThenHanded(handoff)], [[say("Summary.")]]], { canSteer: true });
      const e = await engine(ada.adapter, agent([]).adapter);
      const taskId = await e.task(e.adaId);
      await command(e.peer, "message.send", { taskId, text: "Get ready." });
      await saidIn(e, taskId, "Ready");
      const fileId = await upload(e, taskId, "notes.txt", "Source notes");
      await command(e.peer, "message.send", {
        taskId,
        text: "Summarise notes.txt in a task.",
        files: [fileId],
      });
      const source = await e.settled(taskId, 1);
      expect(source.turns).toMatchObject([{ status: "finished" }]);
      expect(ada.steers.map((steer) => steer.files?.map((file) => file.name))).toEqual([
        ["notes.txt"],
      ]);
      const child = String((source.items as Frame[])[0]!.startedTaskId);
      const [brief] = (await e.settled(child, 1)).messages as Frame[];
      expect(brief).toMatchObject({ text: BRIEF });
      expect(names(brief)).toEqual(["notes.txt"]);
      expect((brief!.files as Frame[])[0]!.id).not.toBe(fileId);
      expect(ada.prompts[1]).toContain("notes.txt");
    });
  }

  it("leaves a file from an earlier turn in the chat", async () => {
    const ada = agent([[[say("Read it.")], steeredThenHanded("here")], [[say("Summary.")]]], {
      canSteer: true,
    });
    const e = await engine(ada.adapter, agent([]).adapter);
    const taskId = await e.task(e.adaId);
    const old = await upload(e, taskId, "old.txt", "Earlier notes");
    await command(e.peer, "message.send", { taskId, text: "Read this.", files: [old] });
    await e.settled(taskId, 1);
    await command(e.peer, "message.send", { taskId, text: "Get ready." });
    await saidIn(e, taskId, "Ready");
    const fileId = await upload(e, taskId, "notes.txt", "Source notes");
    await command(e.peer, "message.send", {
      taskId,
      text: "Summarise notes.txt in a task.",
      files: [fileId],
    });
    const source = await e.settled(taskId, 2);
    const child = String((source.items as Frame[])[0]!.startedTaskId);
    const [brief] = (await e.settled(child, 1)).messages as Frame[];
    expect(names(brief)).toEqual(["notes.txt"]);
  });

  /**
   * A record with Ada ready and a task of hers whose turn runs and can be steered, each command
   * committed as the runner and the tools commit it, so a steer can be held before it is given.
   */
  function steering() {
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    onTestFinished(() => record.close());
    const db = new DatabaseSync(path);
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready')`,
    ).run();
    db.close();
    let at = 1000;
    const commit = (kind: string, payload: Frame) => {
      const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
      expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
      return result;
    };
    const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const put = (name: string, size: number) => {
      const payload = { taskId, name, type: "text/plain", size, hash: "a".repeat(64) };
      return String((commit("file.put", payload).events[0]?.payload.file as Frame).id);
    };
    /** A message of the person's with a file of each name: its id. */
    const send = (text: string, named: string[] = [], size = 5) => {
      const files = named.map((name) => put(name, size));
      return String(commit("message.send", { taskId, text, files }).events[0]?.payload.messageId);
    };
    const request = send("Get ready.");
    const turnId = String(record.snapshot(taskId).turns[0]?.id);
    commit("turn.begin", { turnId, canSteer: true });
    commit("message.hand", { messageId: request });
    /** A steer given to the agent's program, as the runner marks it before it gives it. */
    const steer = (text: string, files: string[], size?: number) => {
      const messageId = send(text, files, size);
      expect(record.view((state) => state.message(messageId)?.status)).toBe("steered");
      commit("message.hand", { messageId });
      return messageId;
    };
    /** `start_task` with `handoff`: the brief of the task it started. */
    const start = (handoff: "here" | "task") => {
      const startedBy = { botId: "ada", taskId, turnId, tool: "start_task" };
      const started = commit("task.start", { botId: "ada", text: BRIEF, handoff, startedBy });
      const child = String(started.events[0]?.taskId);
      return { child, messages: record.snapshot(child).messages };
    };
    return { record, taskId, send, steer, start };
  }

  it("leaves a steer not yet given, and one sent after the call, with the turn", () => {
    const s = steering();
    s.steer("Summarise notes.txt in a task.", ["notes.txt"]);
    const waiting = s.send("Also this one.", ["waiting.txt"]);
    const { child, messages } = s.start("here");
    expect(names(messages[0])).toEqual(["notes.txt"]);
    const later = s.send("And this.", ["later.txt"]);
    expect(names(s.record.snapshot(child).messages[0])).toEqual(["notes.txt"]);
    const kept = s.record.snapshot(s.taskId).messages;
    expect(names(kept.find((message) => message.id === waiting))).toEqual(["waiting.txt"]);
    expect(names(kept.find((message) => message.id === later))).toEqual(["later.txt"]);
  });

  it("adds no line about files left behind when every file fits", () => {
    const s = steering();
    const all = Array.from({ length: MAX_MESSAGE_FILES }, (_, i) => `notes-${i + 1}.txt`);
    s.steer("Here are the notes.", all.slice(0, 4));
    s.steer("And these.", all.slice(4));
    const { messages } = s.start("here");
    expect(names(messages[0])).toEqual(all);
    expect(messages).toMatchObject([{ text: BRIEF }]);
    expect(messages).toHaveLength(1);
  });

  it("carries as many files as a message holds and names the rest in the new task", () => {
    const s = steering();
    const first = Array.from({ length: MAX_MESSAGE_FILES - 2 }, (_, i) => `first-${i + 1}.txt`);
    s.steer("Here are the notes.", first);
    s.steer("And these.", ["second-1.txt", "second-2.txt", "second-3.txt", "second-4.txt"]);
    const { messages } = s.start("task");
    expect(names(messages[0])).toEqual([...first, "second-1.txt", "second-2.txt"]);
    expect(messages[0]?.text).toBe(
      `${BRIEF}\n\nThese files were attached but stayed in the chat this task came from: ` +
        "second-3.txt, second-4.txt. If you need them, say so.",
    );
    expect(messages.slice(1)).toMatchObject([
      {
        role: "system",
        text:
          "Not all the files fit in this task. These stayed in the chat it was started from: " +
          "second-3.txt, second-4.txt.",
      },
    ]);
  });

  it("#7025: hands on no more than 256 MB, though a chat holds more, and names the rest", () => {
    const s = steering();
    const all = Array.from({ length: MAX_MESSAGE_FILES }, (_, i) => `scan-${i + 1}.txt`);
    s.steer("Here are the scans.", all, MAX_SENT_FILE_BYTES);
    const { messages } = s.start("task");
    const fit = MAX_MESSAGE_FILE_BYTES / MAX_SENT_FILE_BYTES;
    expect(names(messages[0])).toEqual(all.slice(0, fit));
    expect(messages[1]?.text).toContain(all.slice(fit).join(", "));
  });
});

describe("a task one bot starts on another", () => {
  it("opens with the sender's brief and none of its conversation; the reply comes back to the sender as a brief, with the task it came from", async () => {
    const adaTurns: ScriptStep[][] = [[], [say("Thanks, Bo says 42.")], []];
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
    expect(handed).toContain(briefIntro("Ada"));
    // Nothing of Ada's task: not its name, made from what the person said there, nor a way to read it.
    expect(handed).not.toContain('"Launch"');
    expect(handed).not.toContain(adaTask);
    expect(handed).not.toContain("read_task");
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
    // read_task refuses Bo Ada's task, even from the task Ada's call started: only the brief travels.
    const read = (boShown.items as Frame[]).find((item) => item.title === "clawtrate: read_task");
    expect(read?.status).toBe("failed");
    expect(String(read?.detail)).toContain("That is not a task of yours or one you started.");

    // The reply in Ada's task: from Bo, with Bo's task, and Ada's agent given it as a brief.
    const reply = (after.messages as Frame[]).find((message) => message.fromBot === e.boId);
    expect(reply).toMatchObject({ text: "42", fromBot: e.boId, fromTask: boTask, role: "person" });
    const back = ada.prompts[1]!;
    const boTitle = String((boShown.task as Frame).title);
    expect(handedIn(back)).toContain(replyIntro("Bo", boTitle, boTask, true));
    expect(handedIn(back)).toMatch(/\[The bot Bo, [^\]]+\]\n42/);
    expect(back.endsWith(replyTurnText)).toBe(true);
    expect((after.turns as Frame[]).map((turn) => turn.status)).toEqual(["finished", "finished"]);

    // The way back: Ada reads the task its call started.
    adaTurns[2]!.push(
      { type: "tool", id: "back", tool: "read_task", input: { task_id: boTask } },
      say("Read it."),
    );
    await command(e.peer, "message.send", { taskId: adaTask, text: "Read Bo's task." });
    const later = await e.settled(adaTask, 3);
    const readBack = (later.items as Frame[]).find((item) => item.title === "clawtrate: read_task");
    expect(readBack?.status).toBe("completed");
  });

  it("#4730: tells a bot asked by another only to put everything in its last message, and a task a bot starts for itself all of it", async () => {
    const ada = agent([
      [[{ type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } }]],
      [[delegate("task")]],
      [[say("Done.")]],
    ]);
    const bo = agent([[[say("42")]]]);
    const e = await engine(ada.adapter, bo.adapter);
    const asking = await e.task(e.adaId);
    await command(e.peer, "message.send", {
      taskId: asking,
      text: "Ask Bo what six times seven is.",
    });
    const asked = await e.settled(asking, 1);
    const call = (asked.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    await e.settled(String(call?.startedTaskId), 1);
    const starting = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId: starting, text: "Start a task for it." });
    const started = await e.settled(starting, 1);
    await e.settled(String((started.items as Frame[])[0]!.startedTaskId), 1);

    const told = (input: OpenSessionInput) => input.instructions.split(MOVED_ON_TEXT).length - 1;
    expect(bo.opened).toHaveLength(1);
    expect(bo.opened[0]!.instructions).toContain("started by the bot Ada");
    expect(told(bo.opened[0]!)).toBe(0);
    expect(LAST_MESSAGE_TEXT).toBe(
      "Put everything the bot that asked needs in your last message, even what you already said.",
    );
    expect(bo.opened[0]!.instructions).toContain(LAST_MESSAGE_TEXT);
    expect(ada.opened).toHaveLength(3);
    expect(ada.opened[2]!.instructions).toContain("started by the bot Ada");
    expect(ada.opened.map(told)).toEqual([1, 1, 1]);
  });

  it("#6570: a follow-up that names a file another bot sent gets the bot's own copy, and nowhere else is looked in", async () => {
    const input = { bot: "Bo", message: "Keep this list.", files: ["stock.txt"] };
    const ada = agent([
      [[{ type: "tool", id: "send", tool: "message_bot", input }], [say("Thanks.")]],
    ]);
    const looked: string[] = [];
    const find = (folder: string, name: string): string[] => {
      looked.push(folder);
      return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) return find(path, name);
        return entry.name === name ? [path] : [];
      });
    };
    let around = "";
    // A stand-in that does as it is told: without the engine's words it looks everywhere.
    const reads: ScriptStep = {
      type: "say",
      get pieces() {
        const { cwd, instructions } = bo.opened[0]!;
        const found = find(instructions.includes(NAMED_FILE_TEXT) ? cwd : around, "stock.txt");
        return [found.length === 1 ? readFileSync(found[0]!, "utf8") : "Which file?"];
      },
    };
    const bo = agent([[[say("Kept.")], [reads]]]);
    const e = await engine(ada.adapter, bo.adapter);
    around = dirname(e.home);
    const sent = join(e.home, "bots", e.adaId, "stock.txt");
    writeFileSync(sent, "7 boxes");
    const asking = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId: asking, text: "Give Bo the list." });
    const asked = await e.settled(asking, 1);
    const helper = String((asked.items as Frame[])[0]!.startedTaskId);
    await e.settled(helper, 1);
    // Others of the same name, in the sender's folder and in one of the person's.
    writeFileSync(sent, "8 boxes");
    mkdirSync(join(around, "Documents"));
    writeFileSync(join(around, "Documents", "stock.txt"), "9 boxes");

    await command(e.peer, "message.send", { taskId: helper, text: "What does stock.txt say?" });
    const after = await e.settled(helper, 2);
    expect(bo.opened).toHaveLength(1);
    expect(bo.opened[0]!.instructions).toContain("started by the bot Ada");
    // The follow-up brings no file and no path.
    expect(bo.prompts[1]).toContain("What does stock.txt say?");
    expect(bo.prompts[1]).not.toContain("received");
    expect((after.messages as Frame[]).at(-1)).toMatchObject({ role: "bot", text: "7 boxes" });
    const own = bo.opened[0]!.cwd;
    expect(looked).toContain(join(own, "received"));
    expect(looked.filter((folder) => folder !== own && dirname(folder) !== own)).toEqual([]);
  });

  it("#4730: a routine a bot scheduled itself isn't told to say when work has moved on", async () => {
    const input = { text: "Check the list.", every_minutes: 60, new_task_each_time: true };
    const ada = agent([
      [[{ type: "tool", id: "plan", tool: "schedule_check_in", input }]],
      [[say("Checked.")]],
    ]);
    const e = await engine(ada.adapter, agent([]).adapter);
    const asked = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId: asked, text: "Check the list each hour." });
    await e.settled(asked, 1);
    e.peer.send({ t: "read", id: "routines", kind: "checkins.list", payload: { botId: e.adaId } });
    const { value } = await until(e.peer, (frame) => frame.id === "routines");
    const [routine] = (value as { checkIns: { id: string }[] }).checkIns;
    await command(e.peer, "checkin.run", { checkInId: routine!.id });
    await vi.waitFor(() => expect(ada.opened).toHaveLength(2));
    expect(ada.opened[0]!.instructions).toContain(MOVED_ON_TEXT);
    // The task its run is in was started by the bot, and nobody reads along.
    expect(ada.opened[1]!.instructions).toContain("started by the bot Ada");
    expect(ada.opened[1]!.instructions).not.toContain("moved on");
    expect(ada.opened[1]!.instructions).not.toContain(LAST_MESSAGE_TEXT);
  });

  it("#4745: a reply that comes back, and one a call waited for, are the answer without the notes on the way to it", async () => {
    const worked: ScriptStep[] = [
      say("I'll look at the list first."),
      { type: "work", id: "look", kind: "command", title: "look", status: "completed" },
      say("42"),
    ];
    const ada = agent([
      [
        [{ type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } }],
        [say("Thanks.")],
      ],
      [
        [
          {
            type: "tool",
            id: "wait",
            tool: "message_bot",
            input: { bot: "Bo", message: BRIEF, wait: true },
            tell: true,
          },
        ],
      ],
    ]);
    const bo = agent([[worked], [worked]]);
    const e = await engine(ada.adapter, bo.adapter);
    const back = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId: back, text: "Ask Bo." });
    const after = await e.settled(back, 2);
    const reply = (after.messages as Frame[]).find((message) => message.fromBot === e.boId);
    expect(reply?.text).toBe("42");
    expect(handedIn(ada.prompts[1])).not.toContain("list first");

    const waited = await e.task(e.adaId);
    await command(e.peer, "message.send", { taskId: waited, text: "Ask Bo and wait." });
    const told = await e.settled(waited, 1);
    const said = (told.messages as Frame[]).filter((message) => message.role === "bot");
    expect(String(said.at(-1)?.text)).toContain("42");
    expect(String(said.at(-1)?.text)).not.toContain("list first");
  });

  it("refuses the receiving bot the sender's task from any of its tasks", async () => {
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

  it("#8786: a reply asked for while answering another comes to the chat, with no turn, and the bot is told so", async () => {
    const adaTurns: ScriptStep[][] = [[], []];
    const ada = agent([adaTurns]);
    const bo = agent([[[say("42")]], [[say("43")]]]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    adaTurns[0]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    // Answering the reply, Ada asks again: that reply starts her no turn.
    adaTurns[1]!.push({
      type: "tool",
      id: "again",
      tool: "message_bot",
      input: { bot: "Bo", message: "And 6×7+1?" },
      tell: true,
    });
    await command(e.peer, "message.send", { taskId: adaTask, text: "Ask Bo." });
    const after = await e.settled(adaTask, 2);
    const items = (after.items as Frame[]).filter(
      (item) => item.title === "clawtrate: message_bot",
    );
    expect(items).toHaveLength(2);
    const second = String(items[1]?.startedTaskId);
    await e.settled(second, 1);
    const again = await e.settled(adaTask, 2);
    expect((again.turns as Frame[]).length).toBe(2);
    const messages = again.messages as Frame[];
    expect(messages.filter((each) => each.fromBot === e.boId)).toMatchObject([
      { text: "42" },
      { text: "43", fromTask: second },
    ]);
    expect(messages.map(({ text }) => text)).toContain(
      `Started task ${second} of Bo. As this turn answers a reply itself, Bo's reply will start ` +
        "no turn here: you see it on your next one.",
    );
  });

  it("#3871 review: a bot asked by another can't start the person's brief in that task", async () => {
    const adaTurns: ScriptStep[][] = [[say("The DAISY figures are in.")], [], [say("Noted.")]];
    const boAsked: ScriptStep[][] = [
      [{ type: "tool", id: "brief", tool: "start_brief", input: {} }, say("No brief here.")],
    ];
    const ada = agent([adaTurns]);
    const bo = agent([boAsked]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    // What a brief would read of Ada's task: its title and an earlier reply.
    await command(e.peer, "task.rename", { taskId: adaTask, title: "DAISY plans" });
    await command(e.peer, "message.send", { taskId: adaTask, text: "How are the figures?" });
    await e.settled(adaTask, 1);
    adaTurns[1]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    await command(e.peer, "message.send", {
      taskId: adaTask,
      text: "The private note is DAISY. Ask Bo.",
    });
    const after = await e.settled(adaTask, 3);
    const ask = (after.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const shown = await e.settled(String(ask?.startedTaskId), 1);
    const brief = (shown.items as Frame[]).find((item) => item.title === "clawtrate: start_brief");
    expect(brief?.status).toBe("failed");
    expect(String(brief?.detail)).toContain(ASKED_HERE);
    expect(JSON.stringify(shown)).not.toContain("DAISY");
  });

  it("#3871 review: a task Bo starts from one Ada's call started carries the mark: no brief, no read of Ada's task", async () => {
    const adaTurns: ScriptStep[][] = [[say("The DAISY figures are in.")], [], [say("Thanks.")]];
    const boAsked: ScriptStep[][] = [
      [
        {
          type: "tool",
          id: "own",
          tool: "start_task",
          input: { handoff: "background", message: "Look into it" },
        },
        say("Started."),
      ],
      [say("Noted.")],
    ];
    const boOwn: ScriptStep[][] = [[]];
    const ada = agent([adaTurns]);
    const bo = agent([boAsked, boOwn]);
    const e = await engine(ada.adapter, bo.adapter);
    const adaTask = await e.task(e.adaId);
    await command(e.peer, "task.rename", { taskId: adaTask, title: "DAISY plans" });
    await command(e.peer, "message.send", { taskId: adaTask, text: "How are the figures?" });
    await e.settled(adaTask, 1);
    // Bo's own task, two starts down from Ada's: still refused a brief, and Ada's task.
    boOwn[0]!.push(
      { type: "tool", id: "brief", tool: "start_brief", input: {} },
      { type: "tool", id: "read", tool: "read_task", input: { task_id: adaTask } },
      say("Done."),
    );
    adaTurns[1]!.push(
      { type: "tool", id: "ask", tool: "message_bot", input: { bot: "Bo", message: BRIEF } },
      say("I asked Bo."),
    );
    await command(e.peer, "message.send", { taskId: adaTask, text: "Ask Bo." });
    const after = await e.settled(adaTask, 2);
    const ask = (after.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const asked = await e.settled(String(ask?.startedTaskId), 1);
    const own = (asked.items as Frame[]).find((item) => item.title === "clawtrate: start_task");
    const deeper = await e.settled(String(own?.startedTaskId), 1);
    const items = deeper.items as Frame[];
    const brief = items.find((item) => item.title === "clawtrate: start_brief");
    const read = items.find((item) => item.title === "clawtrate: read_task");
    expect(brief?.status).toBe("failed");
    expect(String(brief?.detail)).toContain(ASKED_HERE);
    expect(read?.status).toBe("failed");
    expect(String(read?.detail)).toContain("That is not a task of yours or one you started.");
    expect(JSON.stringify(deeper)).not.toContain("DAISY");
  });

  it("#3871 review: a reciprocal ask still must not disclose the asking task", async () => {
    const boMain: ScriptStep[][] = [[], [say("Noted.")]];
    const boAsked: ScriptStep[][] = [[]];
    const adaStarted: ScriptStep[][] = [[say("Yes, I can join.")], [], [say("Thanks.")]];
    const ada = agent([adaStarted]);
    const bo = agent([boMain, boAsked]);
    const e = await engine(ada.adapter, bo.adapter);
    // Bo asks Ada: Ada's task is one Bo started.
    const boTask = await e.task(e.boId);
    boMain[0]!.push(
      {
        type: "tool",
        id: "ask",
        tool: "message_bot",
        input: { bot: "Ada", message: "Can you join lunch?" },
      },
      say("I asked Ada."),
    );
    await command(e.peer, "message.send", { taskId: boTask, text: "Ask Ada." });
    const first = await e.settled(boTask, 2);
    const ask = (first.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const adaTask = String(ask?.startedTaskId);
    await e.settled(adaTask, 1);

    // The person tells Ada something private there, and Ada asks Bo from that task. Bo's task that
    // call starts tries to read Ada's: refused, though Bo started it.
    boAsked[0]!.push(
      { type: "tool", id: "read", tool: "read_task", input: { task_id: adaTask } },
      say("Lunch is at noon."),
    );
    adaStarted[1]!.push(
      {
        type: "tool",
        id: "back",
        tool: "message_bot",
        input: { bot: "Bo", message: "When is lunch?" },
      },
      say("I asked Bo."),
    );
    await command(e.peer, "message.send", {
      taskId: adaTask,
      text: "The private note is DAISY. Ask Bo when lunch is.",
    });
    const second = await e.settled(adaTask, 2);
    const back = (second.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const asked = await e.settled(String(back?.startedTaskId), 1);
    const read = (asked.items as Frame[]).find((item) => item.title === "clawtrate: read_task");
    expect(read?.status).toBe("failed");
    expect(String(read?.detail)).toContain("That is not a task of yours or one you started.");
    expect(JSON.stringify(asked)).not.toContain("DAISY");
    await e.settled(adaTask, 3);
  });

  it("#3871 review: with the task between deleted, a task under another bot's ask still can't start a brief or read the asking task", async () => {
    const boMain: ScriptStep[][] = [[], [say("Noted.")], [say("Noted.")]];
    const boAsked: ScriptStep[][] = [[], [say("Noted.")]];
    const boOwn: ScriptStep[][] = [[say("On it.")], []];
    const adaStarted: ScriptStep[][] = [
      [say("Yes, I can join.")],
      [],
      [say("Thanks.")],
      [say("Noted.")],
    ];
    const ada = agent([adaStarted]);
    const bo = agent([boMain, boAsked, boOwn]);
    const e = await engine(ada.adapter, bo.adapter);
    // Bo asks Ada: Ada's task is one Bo started, so only the mark keeps Bo from reading it.
    const boTask = await e.task(e.boId);
    boMain[0]!.push(
      {
        type: "tool",
        id: "ask",
        tool: "message_bot",
        input: { bot: "Ada", message: "Can you join lunch?" },
      },
      say("I asked Ada."),
    );
    await command(e.peer, "message.send", { taskId: boTask, text: "Ask Ada." });
    const first = await e.settled(boTask, 2);
    const ask = (first.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const adaTask = String(ask?.startedTaskId);
    await e.settled(adaTask, 1);
    // Ada asks Bo from there, and Bo starts a task of its own from the task that call started.
    boAsked[0]!.push(
      {
        type: "tool",
        id: "own",
        tool: "start_task",
        input: { handoff: "background", message: "Check the calendar" },
      },
      say("Started."),
    );
    adaStarted[1]!.push(
      {
        type: "tool",
        id: "back",
        tool: "message_bot",
        input: { bot: "Bo", message: "When is lunch?" },
      },
      say("I asked Bo."),
    );
    await command(e.peer, "message.send", {
      taskId: adaTask,
      text: "The private note is DAISY. Ask Bo when lunch is.",
    });
    const second = await e.settled(adaTask, 2);
    const back = (second.items as Frame[]).find((item) => item.title === "clawtrate: message_bot");
    const between = String(back?.startedTaskId);
    const asked = await e.settled(between, 1);
    const started = (asked.items as Frame[]).find((item) => item.title === "clawtrate: start_task");
    const own = String(started?.startedTaskId);
    await e.settled(own, 1);
    // The task between goes; Bo's own task is asked again.
    await command(e.peer, "task.delete", { taskId: between });
    boOwn[1]!.push(
      { type: "tool", id: "brief", tool: "start_brief", input: {} },
      { type: "tool", id: "read", tool: "read_task", input: { task_id: adaTask } },
      say("Done."),
    );
    await command(e.peer, "message.send", { taskId: own, text: "Go on." });
    const deeper = await e.settled(own, 2);
    const items = deeper.items as Frame[];
    const brief = items.find((item) => item.title === "clawtrate: start_brief");
    const read = items.find((item) => item.title === "clawtrate: read_task");
    expect(brief?.status).toBe("failed");
    expect(String(brief?.detail)).toContain(ASKED_HERE);
    expect(read?.status).toBe("failed");
    expect(String(read?.detail)).toContain("That is not a task of yours or one you started.");
    // What the two tools give Bo's own task's session, read from the tools themselves.
    const results = await toolResults(bo.opened[2]!.toolServer!, [
      ["start_brief", {}],
      ["read_task", { task_id: adaTask }],
    ]);
    expect(results.map((each) => each.error)).toEqual([true, true]);
    expect(results[0]!.text).toContain(ASKED_HERE);
    expect(results[1]!.text).toContain("That is not a task of yours or one you started.");
    expect(JSON.stringify(results)).not.toContain("DAISY");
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
