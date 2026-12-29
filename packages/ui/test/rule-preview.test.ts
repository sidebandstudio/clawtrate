import { initialState, type Bot, type ClawtrateState, type Task } from "@clawtrate/core";
import { expect, it } from "vitest";
import { enforce } from "../../core/src/bounds.ts";
import { TRANSCRIPT } from "../../core/src/state-bounds.ts";
import { applyEvents, type TaskRecord } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { rulePreview } from "../src/bots/rule-preview.ts";
import { toolChoices } from "../src/bots/rule-words.ts";

const bot: Bot = {
  id: "bot",
  name: "Fern",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: true,
};
const task: Task = {
  key: "chat",
  botId: bot.id,
  sessionId: null,
  title: "",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};

function history(skipped: TaskRecord["skipped"] = []) {
  const record: TaskRecord = {
    sequence: 0,
    task: { id: task.key, botId: bot.id } as TaskRecord["task"],
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    skipped,
    live: {},
  };
  let sequence = 0;
  const event = (kind: string, payload: object) => ({
    kind,
    payload: { ...payload },
    sequence: ++sequence,
    occurredAt: sequence,
    commandId: String(sequence),
    eventId: String(sequence),
    taskId: task.key,
  });
  const call = (engineTool?: string, status = "completed") =>
    event("item.changed", {
      itemId: String(sequence),
      turnId: "run",
      kind: "tool_call",
      status,
      title: "mcp__clawtrate__send_file",
      detail: "private output",
      ...(engineTool && { engineTool, engineTitle: "private filename" }),
    });
  const held = applyEvents(record, [
    event("message.sent", {
      messageId: "mine",
      role: "person",
      ordinal: 1,
      startsTurn: "run",
      directInstruction: true,
    }),
    event("turn.began", { turnId: "run" }),
    call("send_file"),
    call("send_file"),
    call("start_task"),
    call("pause_routine"),
    call("resume_routine"),
    call("make_bot"),
    call(),
    call("send_file", "failed"),
    call("send_file", "interrupted"),
    call("read_gmail"),
    event("turn.ended", { turnId: "run", status: "finished" }),
  ]);
  const chat = enforce(TRANSCRIPT, transcriptOf(task.key, held, 5));
  const mine = chat.runs[0]!;
  for (const step of mine.steps)
    for (const key of ["title", "toolName", "raw", "argsText", "args", "engineTitle", "result"])
      Object.defineProperty(step, key, {
        get: () => {
          throw new Error(key);
        },
      });
  const row = { role: "user" as const, timestamp: 1, model: null, blocks: [] };
  chat.items.push({ ...row, id: "another", from: { name: "B" } }, { ...row, id: "unknown" });
  chat.runs = [mine, ...["another", "unknown"].map((id) => ({ ...mine, id, anchorItemId: id }))];
  const read = { gatewayId: "engine", target: 1, connectedAt: 1 };
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      engine: true,
      status: "connected",
      canManage: true,
      scopes: ["owner"],
      ...read,
    },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: read, botsRead: read },
    accounts: { ...initialState.accounts, readOn: read },
    bots: [bot],
    tasksByBot: { bot: [task] },
    transcripts: { chat },
  };
  return { state, chat, mine };
}

it("#6369: previews only new denials for verified Clawtrate tools in your loaded runs", () => {
  const { state, mine } = history();
  const tools = [
    "send_file",
    "start_task",
    "pause_routine",
    "resume_routine",
    "make_bot",
    "message_bot",
  ];
  const choices = toolChoices(bot, "claude", { tools, held: ["own"], connected: false }, false);
  const expected: [string, number[]][] = [
    ["Send you a file", [0, 1]],
    ["Start a task", [2]],
    ["Change routines", [3, 4]],
    ["Make a bot", [5]],
    ["Message another bot", []],
  ];
  const steps = mine.steps;
  for (const [title, matches] of expected) {
    const { patterns } = choices.find((choice) => choice.title === title)!;
    const line = rulePreview(state, bot, task, "codex", patterns);
    expect(line?.summary).toContain(`${matches.length} of 6`);
    expect(line?.detail).toContain("Skipped 2 incomplete records");
    expect(line?.detail).toContain("Couldn't verify 2 actions");
    expect(line?.detail).toContain("another way");
    expect(JSON.stringify(line)).not.toMatch(/private|gmail|mcp__/);
    for (const [i, step] of steps.entries()) {
      mine.steps = [step];
      const one = rulePreview(state, bot, task, "claude", patterns);
      if (i >= 6) expect(one?.summary).not.toMatch(/of 1/);
      else expect(one?.summary).toContain(matches.includes(i) ? "1 of 1" : "0 of 1");
    }
    mine.steps = steps;
  }
  const limited = {
    ...bot,
    rules: { deny: ["shell"], writeOnly: [], status: { deny: { shell: "enforced" } } },
  };
  state.bots = [limited];
  expect(rulePreview(state, limited, task, "claude", send)?.detail).not.toContain("another way");
  expect(rulePreview(state, limited, task, "codex", send)?.summary).toContain("can't enforce");
  const ruled = { ...bot, rules: { deny: ["mcp__Clawtrate"], status: { deny: {} } } };
  state.bots = [ruled];
  expect(rulePreview(state, ruled, task, "claude", send)?.summary).toContain("0 of 6");
});

const send = ["mcp__clawtrate__send_file"];

it("#6369: excludes unproven writers, mixed runs and their retries even from skipped counts", () => {
  const { state, chat, mine } = history();
  const preview = () => rulePreview(state, bot, task, "claude", send);
  const empty = () => expect(JSON.stringify(preview())).not.toMatch(/\d/);
  state.connection.scopes = ["manage"];
  expect(preview()).toBeNull();
  state.connection.ownersDevice = true;
  expect(preview()?.summary).toContain("2 of 6");
  chat.items.push({ ...chat.items[1]!, id: "steer", intoRun: mine.id });
  empty();
  chat.runs.push({ ...mine, id: "retry" });
  empty();
  chat.items.pop();
  mine.steers = ["unknown"];
  empty();
  delete mine.steers;
  chat.items[0]!.from = { name: "Someone else" };
  empty();
  delete chat.items[0]!.directInstruction;
  chat.items[0]!.from = { owner: true, you: true };
  empty();
  state.connection.canManage = false;
  expect(preview()).toBeNull();
});

it("#6369: an answer from the same person keeps a run eligible, an unverified answer does not", () => {
  const { state, chat, mine } = history();
  const answer = {
    ...chat.items[1]!,
    id: "answer",
    intoRun: mine.id,
    answers: { id: "q", question: "Which report?" },
    from: { you: true as const, owner: true as const },
  };
  chat.items.push(answer);
  const preview = () => rulePreview(state, bot, task, "claude", send);
  expect(preview()?.summary).toContain("2 of 6");
  chat.items.pop();
  chat.items.push({ ...answer, from: { name: "B" } });
  expect(preview()?.summary).toBe("No actions could be checked.");
});

it("#6369: skips the count when missing history could hide who steered a run", () => {
  const { state, chat } = history([{ below: "mine", from: "unreadable", tooLarge: true }]);
  expect(chat.items.some((item) => item.role === "system")).toBe(true);
  expect(rulePreview(state, bot, task, "claude", send)?.summary).toContain("missing");
});

it("#6369: refuses partial history that can hide an earlier queued message or a cut action", () => {
  const { state, chat, mine } = history();
  const preview = () => rulePreview(state, bot, task, "claude", send)?.summary;
  expect(preview()).toContain("2 of 6");
  chat.hasMore = true;
  expect(preview()).not.toMatch(/\d/);
  chat.hasMore = false;
  mine.cut = ["steps"];
  expect(preview()).not.toMatch(/\d/);
  delete mine.cut;
  chat.cut = ["items"];
  expect(preview()).not.toMatch(/\d/);
});

it("#6369: an answer or steer with no known run makes authorship uncertain", () => {
  const { state, chat } = history();
  const item = { ...chat.items[1]!, id: "other" };
  const preview = () => rulePreview(state, bot, task, "claude", send)?.summary;
  chat.items.push({ ...item, answers: { id: "ask", question: "Which report?" } });
  expect(preview()).not.toMatch(/\d/);
  chat.items.pop();
  chat.items.push({ ...item, steered: true });
  expect(preview()).not.toMatch(/\d/);
});

it("#6369: reports missing and unsupported actions even when none can be checked", () => {
  const { state, mine } = history();
  mine.omittedTools = 3;
  mine.steps = mine.steps.slice(6);
  const preview = () => rulePreview(state, bot, task, "claude", send);
  expect(preview()?.summary).not.toMatch(/\d/);
  expect(preview()?.detail).toContain("Skipped 5 incomplete records");
  expect(preview()?.detail).toContain("Couldn't verify 2 actions");
  mine.outcomeKnown = false;
  expect(preview()?.detail).toContain("Skipped 7 incomplete records");
  mine.outcomeKnown = true;
  mine.endUnread = true;
  expect(preview()?.detail).toContain("Skipped 7 incomplete records");
});

it("#6369: withholds counts when the bot, task or any read is stale", () => {
  const { state, chat } = history();
  const preview = (patterns = send) => rulePreview(state, bot, task, "claude", patterns);
  expect(preview(["web"])?.summary).toContain("can't be checked");
  const unavailable = () => expect(preview()?.summary).toContain("Can't check");
  state.bots = [{ ...bot, createdAt: 9 }];
  unavailable();
  state.bots = [bot];
  state.tasksByBot.bot = [{ ...task, botId: "other" }];
  unavailable();
  state.tasksByBot.bot = [task];
  for (const flag of ["unread", "cantWrite"] as const) {
    const row = { ...task, [flag]: true };
    state.tasksByBot.bot = [row];
    expect(rulePreview(state, bot, row, "claude", send)?.summary).toContain("Can't check");
  }
  state.tasksByBot.bot = [task];
  chat.behind = true;
  unavailable();
  delete chat.behind;
  chat.loadedAt = 0;
  unavailable();
  chat.loadedAt = 5;
  const row = { ...task, lastRun: { id: "newer", status: "done" as const } };
  state.tasksByBot.bot = [row];
  expect(rulePreview(state, bot, row, "claude", send)?.summary).toContain("Can't check");
  state.tasksByBot.bot = [task];
  const read = state.discovery.tasksRead!;
  state.discovery.tasksRead = { ...read, target: 9 };
  unavailable();
  state.discovery.tasksRead = read;
  state.discovery.botsRead = { ...read, gatewayId: "another" };
  unavailable();
  state.discovery.botsRead = read;
  state.accounts.readOn = { ...read, connectedAt: 0 };
  unavailable();
  state.accounts.readOn = read;
  expect(preview()?.summary).toContain("2 of 6");
});
