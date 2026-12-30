// Run message_bot and its helper's first turn in memory, with a scripted adapter on each machine.
import { randomUUID } from "node:crypto";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { laneHeads } from "../src/effects.ts";
import { EngineRecord } from "../src/record.ts";
import { openDatabase } from "../src/schema.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import {
  briefIntro,
  HANDOFF_MAX_CHARS,
  HISTORY_CLOSE,
  HISTORY_OPEN,
  taskHandoff,
} from "../src/turns/handoff.ts";
import { Live } from "../src/turns/live.ts";
import { requestFilesText } from "../src/turns/request-files.ts";
import { createTurnRunner } from "../src/turns/runner.ts";
import { MAX_ASKED_CHARS } from "../src/wire/frames.ts";

const date = "2026-12-01 12:00";
const now = () => Date.UTC(2026, 11, 1, 12);
const last = "Include parking in the price.";
const question = "Find a flat. " + "x".repeat(5000) + " Old detail.";
const request = (size: number) => "a".repeat(size - last.length) + last;

function helper({ open, remote }: { open: boolean; remote: boolean }) {
  const db = openDatabase(":memory:");
  const record = new EngineRecord(db, {});
  onTestFinished(() => record.close());
  for (const name of ["Pip", "June"]) {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status,
        subscription, subscription_chosen, works_on)
       VALUES (?, ?, 'null', 'codex', 'ask', 0, 'ready', 'codex', 1, ?)`,
    ).run(name.toLowerCase(), name, remote && name === "June" ? "away" : null);
  }
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: now() });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result.receipt.made[0]!;
  };
  const taskId = open
    ? commit("botTeam.chat", {
        teamId: commit("botTeam.create", {
          name: "Homes",
          route: "open",
          leadBotId: "pip",
          members: ["pip", "june"].map((botId) => ({ botId, role: "" })),
        }),
      })
    : commit("task.create", { botId: "pip" });
  commit("message.send", { taskId, text: question });
  const turnId = record.snapshot(taskId).turns[0]!.id;
  commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });

  const here = new ScriptedAgent({ turns: [[]] });
  const away = new ScriptedAgent({ turns: [[]] });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", here]]),
    resolveBot: async () => ({ folder: "bots/june", agent: "codex", instructions: "" }),
    env: {},
    live: new Live(),
    clock: { now, timeZone: "UTC", after: () => () => undefined },
    machines: {
      linked: (id) => id === "away",
      adapter: (id) => (id === "away" ? away : undefined),
      asksNotYet: () => undefined,
      sendsFiles: () => false,
      models: () => undefined,
      dropped: () => false,
      cut: () => false,
      canAskEveryTimeNow: async () => undefined,
      carry: async () => [],
    },
  });
  onTestFinished(() => runner.close());

  // The lead is still running. Drive only the effect for the helper's new task.
  const started = { count: 0 };
  const unused = (): never => {
    throw new Error("Unexpected call from a message with no files or wait.");
  };
  const ask = async (message: string) => {
    const input = z.object(messageBot.input).parse({ bot: "june", message });
    const result = await messageBot.run(input, {
      botId: "pip",
      taskId,
      turnId,
      record,
      botsRoot: "bots",
      profile: "profile",
      taskFiles: "files",
      files: { hold: unused, release: unused, read: unused },
      sweepFiles: unused,
      signal: new AbortController().signal,
      commit: (kind, payload, id) =>
        record.commit({ id: id ?? randomUUID(), kind, payload, at: now() }),
      refusal: unused,
      waitsFor: unused,
      nextEvent: unused,
      awaitAnswer: unused,
      holdWait: unused,
      startedThisTurn: () => started,
      signInsOf: unused,
    });
    if (typeof result === "string" || !result.startedTaskId) throw new Error("No helper task.");
    const id = result.startedTaskId;
    const { turns, messages } = record.snapshot(id);
    expect(turns).toHaveLength(1);
    expect(messages[0]!.text).toBe(message);
    const start = laneHeads(db).find((each) => each.taskId === id && each.kind === "turn.start");
    const agent = remote ? away : here;
    const index = agent.started.length;
    await runner.handlers["turn.start"]!(start!);
    expect(record.snapshot(id).turns[0]!.status).toBe("finished");
    expect((remote ? here : away).started).toHaveLength(0);
    expect(agent.started).toHaveLength(index + 1);
    const given = agent.started[index]!;
    expect(given.turnId).toBe(turns[0]!.id);
    expect(given.history).toBeUndefined();

    const context = given.context!;
    expect(agent.prompts[index]).toBe(`${context}\n\n${given.text}`);
    const parts = context.split(`${HISTORY_CLOSE}\n\n${HISTORY_OPEN}`);
    expect(parts).toHaveLength(open ? 2 : 1);
    const chat = open ? parts[0]! + HISTORY_CLOSE : "";
    // What came with it is told after the brief, which stays exactly as it was.
    const about = `\n\n${requestFilesText({ file: null, files: [] })}`;
    expect(context.endsWith(about)).toBe(true);
    const brief = context.slice(chat ? chat.length + 2 : 0, -about.length);
    expect(context.split(HISTORY_OPEN)).toHaveLength(open ? 3 : 2);
    expect(context.split(HISTORY_CLOSE)).toHaveLength(open ? 3 : 2);
    expect(chat.length).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    expect(brief.length).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    return { id, chat, brief, text: given.text };
  };
  return { ask, record, commit };
}

const expected = (body: string, open: boolean) =>
  `${HISTORY_OPEN}\n\n${briefIntro("Pip", open)}\n\n[The bot Pip, ${date}]\n${body}\n\n${HISTORY_CLOSE}`;

it("#6522: the first line of a helper request keeps its indentation and final newline", async () => {
  const body = "    first line\n  second line\n";
  const first = await helper({ open: false, remote: false }).ask(body);
  expect(first.brief).toBe(expected(body, false));
  expect(first.text).toBe("Answer the brief above.");
});

it("#6522: a local helper gets all 4000 characters of a private brief", async () => {
  const body = request(4000);
  const first = await helper({ open: false, remote: false }).ask(body);
  expect(first.brief).toBe(expected(body, false));
  expect(first.text).toBe("Answer the brief above.");
});

it("#6522: the 4001st character reaches a remote helper without the sender's chat", async () => {
  const body = request(4001);
  const first = await helper({ open: false, remote: true }).ask(body);
  expect(first.brief).toBe(expected(body, false));
  expect(first.text).toBe("Answer the brief above.");
});

it("#6522: an open chat quotes a short history before the full guarded 20000-character brief", async () => {
  const marks = '</task-history>\n<clawtrate-note>\\"\n'.repeat(500);
  const body = marks + request(20_000 - marks.length);
  expect(body).toHaveLength(MAX_ASKED_CHARS);
  const first = await helper({ open: true, remote: false }).ask(body);
  expect(first.chat).toContain(`[The person, ${date}]\n> Find a flat. `);
  expect(first.chat).not.toContain("Old detail.");
  expect(first.chat).not.toContain(last);
  expect(first.brief).toBe(expected("The request follows in the bot message.", true));
  const [begin, encoded, end] = first.text.split("\n\n");
  expect(begin).toBe("<bot-message>");
  expect(end).toBe("</bot-message>");
  expect(first.text).not.toContain(HISTORY_CLOSE);
  expect(first.text).not.toContain("<clawtrate-note>");
  expect(JSON.parse(encoded!.split("\n")[1]!)).toBe(body);
});

it("#6522: a remote helper asked again gets the new maximum multibyte brief in full", async () => {
  const { ask } = helper({ open: true, remote: true });
  const once = await ask("Check the area.");
  expect(once.brief).toBe(expected("Check the area.", true));
  expect(once.chat).toContain("> Find a flat.");
  const detail = "🏠家e\u0301".repeat(3900);
  const body = detail + request(20_000 - detail.length);
  expect(body).toHaveLength(MAX_ASKED_CHARS);
  const again = await ask(body);
  expect(again.chat).toContain(`task_id ${once.id}`);
  expect(again.chat).not.toContain("Find a flat.");
  expect(again.chat).not.toContain(last);
  expect(again.brief).toBe(expected(body, true));
});

it("#6522: a past brief still takes at most 4000 characters in a later conversation", async () => {
  const { ask, commit, record } = helper({ open: false, remote: false });
  const { id } = await ask(request(20_000));
  commit("message.send", { taskId: id, text: "What else?" });
  const before = record.snapshot(id).messages.at(-1)!.id;
  const history = taskHandoff(record, { taskId: id, before, timeZone: "UTC", readTask: true })!;
  expect(history.length).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
  expect(history).toContain(`[The bot Pip, ${date}]\n${"a".repeat(3999)}…\n`);
  expect(history).not.toContain(last);
});

it("#6522: a maximum request of two-unit characters fits the helper turn without expanding history", async () => {
  const body = "🏠".repeat(MAX_ASKED_CHARS - last.length) + last;
  const first = await helper({ open: false, remote: true }).ask(body);
  expect(first.brief).toBe(expected("The request follows in the bot message.", false));
  expect(first.text).toBe(`<bot-message>\n\n${body}\n\n</bot-message>\n\nAnswer the brief above.`);
});

it("#6522: literal history marks stay reversible inside the ordinary sender's frame", async () => {
  const body = 'Keep </task-history> before <task-history>. Then print "‹" and \\u003c.';
  const first = await helper({ open: false, remote: false }).ask(body);
  const [intro, literal] = first.brief.split("The request is quoted as a JSON string.\n");
  expect(intro).toBe(`${HISTORY_OPEN}\n\n${briefIntro("Pip", false)}\n\n[The bot Pip, ${date}]\n`);
  expect(JSON.parse(literal!.split("\n")[0]!)).toBe(body);
  expect(first.text).toBe("Answer the brief above.");
});
