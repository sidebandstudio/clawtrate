// What a start does with words the last engine was giving a bot when it ended without writing down
// how that went, as on a full disk: they are given once, and the person decides about the rest.
import { UnansweredError, type ScriptStep } from "@clawtrate/agents";
import { expect, it, vi } from "vitest";
import { MAX_ATTEMPTS, type Command } from "../src/index.ts";
import {
  ada,
  ask,
  chat,
  fill,
  HOLD,
  killed,
  SAID,
  send,
  settled,
  type Engine,
} from "./full-disk.ts";

const maybe = (what: string, { bot = "Ada", who = bot }: { bot?: string; who?: string } = {}) =>
  `Clawtrate restarted before it could tell whether ${bot} got ${what}. ` +
  `Check what ${who} did before you send it again.`;

/** The worker takes its next work, and nothing it writes after that goes through. */
const outcomeRefused = () => {
  let own = 0;
  return (command: Command | undefined) => command === undefined && ++own > 1;
};

const lines = (engine: Engine, taskId: string) =>
  engine.record
    .snapshot(taskId)
    .turns.map((turn) => turn.failureMessage)
    .filter((line) => line?.includes("could tell"));

it("#5957: a message a bot may have got isn't given to it again after a restart, and the person can send it again", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toEqual(["Also this"]));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([
    ["person", "Start", "stopped"],
    ["person", "Also this", maybe("this")],
  ]);
  // Each app shows the reason of such a run as it stands.
  expect(next.record.snapshot(taskId).turns.at(-1)).toMatchObject({
    failureKind: "other",
    failureDetail: maybe("this"),
  });

  // A further start says no more of it.
  const third = killed(next);
  await settled();
  expect(third.agent.prompts).toEqual([]);
  expect(chat(third, taskId)).toEqual(chat(next, taskId));

  send(third, taskId, "Also this");
  await vi.waitFor(() => expect(chat(third, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(third.agent.prompts).toHaveLength(1);
});

it("#5957: an answer a bot may have got isn't given to it again after a restart, and the person can answer again", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  const words = 'Answer to "Which one?": The red one';
  expect(chat(next, taskId)).toEqual({
    messages: [
      ["person", "Start", "stopped"],
      ["person", words, maybe("your answer")],
    ],
    requests: ["answered"],
  });

  send(next, taskId, words);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
});

it("#5957: in a chat with several bots, the bot that may have got a message is named", async () => {
  const { engine } = ada([[HOLD], [HOLD]]);
  const made = engine.person("botTeam.create", {
    name: "House",
    goal: "Find a flat.",
    leadBotId: "bot-1",
    members: [
      { botId: "bot-1", role: "" },
      { botId: "bot-2", role: "Looks around" },
    ],
  });
  const [chatId] = engine.person("botTeam.chat", { teamId: made.receipt.made[0] }).receipt.made;
  send(engine, chatId!, "Find a flat");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const [lead] = engine.record.snapshot(chatId!).turns;
  const startedBy = { botId: "bot-1", taskId: chatId, turnId: lead!.id, tool: "message_bot" };
  const asked = engine.person("task.start", { botId: "bot-2", text: "Look around", startedBy });
  const taskId = String(asked.events[0]!.taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(2));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Near the park");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(lines(next, taskId)).toEqual([maybe("this", { bot: "June" })]);
});

it("#5957: a routine's run isn't run again after a restart, and words sent into it name the routine", async () => {
  const { engine } = ada([[HOLD]]);
  const made = engine.person("checkin.create", {
    botId: "bot-1",
    name: "Review",
    text: "Look at the reviews",
    schedule: { kind: "once", at: 99_000_000 },
  });
  const { id } = made.events[0]!.payload.checkIn as { id: string };
  const taskId = String(engine.person("checkin.run", { checkInId: id }).events[0]!.taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([
    ["person", "Look at the reviews", "stopped"],
    ["person", "Also this", maybe("this", { who: "this routine" })],
  ]);
});

it("#5957: a message the record shows was never given goes out after a restart", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // The worker can't even take it: the program is given nothing.
  fill(engine, (command) => command === undefined);
  send(engine, taskId, "Not taken");
  await settled();
  expect(engine.program.steered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(next.agent.prompts[0]).toContain("Not taken");
  expect(lines(next, taskId)).toEqual([]);
});

it("#5957: an answer the record shows was never given goes out after a restart", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, (command) => command === undefined);
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await settled();
  expect(engine.program.answered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(next.agent.prompts[0]).toContain("The red one");
  expect(lines(next, taskId)).toEqual([]);
});

it("#5957: a message whose note that it is being given is refused isn't given, and goes out after a restart", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // Neither that note nor anything the engine writes after it goes through.
  const later = outcomeRefused();
  const notes = new Set(["message.hand", "message.requeue"]);
  fill(engine, (command) => notes.has(command?.kind ?? "") || later(command));
  send(engine, taskId, "Not given");
  await settled();
  expect(engine.program.steered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(lines(next, taskId)).toEqual([]);
});

it("#6093: an ordinary close and start, as for an update, gives nothing again that the program had not answered", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  // One more, on its way to the program as the engine closes, which never answers it.
  let fail = (_: Error) => {};
  engine.program.steer = () => new Promise((_, reject) => (fail = reject));
  send(engine, taskId, "And this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(2));
  const closing = engine.close();
  fail(new UnansweredError("the session closed"));
  await closing;

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  const { messages } = chat(next, taskId);
  expect(messages.at(-1)).toEqual(["person", "And this", maybe("this")]);
});

it("#5957: an approval nothing shows a bot got is closed after a restart, and is no yes", async () => {
  const { engine, taskId } = ada([[ask("approval"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).requests).toEqual(["closed"]));
  await settled();
  expect(next.program.answered).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([["person", "Start", "stopped"]]);
});

it("#6125: an approval the engine was killed over at its last try is closed after a restart too, and is no yes", async () => {
  const { engine, taskId } = ada([[ask("approval"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(
    engine,
    [SAID],
    `UPDATE effects SET attempt_count = ${MAX_ATTEMPTS} WHERE kind = 'request.respond'`,
  );
  await vi.waitFor(() => expect(chat(next, taskId).requests).toEqual(["closed"]));
  await settled();
  expect(next.program.answered).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
});

/** Ada hands its whole job to a new chat after it spoke; the disk refuses what `refuses` picks. */
async function handedOver(
  refuses: (command: Command | undefined) => boolean,
  words: ScriptStep[] = [{ type: "say", pieces: ["I pass this on,", " but look out."] }],
) {
  const { engine, taskId } = ada([[...words, HOLD], [HOLD]]);
  let full = false;
  fill(engine, (command) => (full && command?.kind === "turn.end") || refuses(command));
  send(engine, taskId, "Do it all");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const turnId = engine.record.snapshot(taskId).turns[0]!.id;
  full = true;
  const startedBy = { botId: "bot-1", taskId, turnId, tool: "start_task" };
  engine.person("task.start", { botId: "bot-1", text: "All of it", startedBy, handoff: "task" });
  await settled();
  const next = killed(engine, [[], []]);
  await settled();
  const { messages, turns } = next.record.snapshot(taskId);
  expect(turns[0]?.status).toBe("finished");
  return messages.filter(({ role }) => role !== "person").map(({ role, text }) => [role, text]);
}

it("#5957: a reply whose end was never saved says so once its job was handed to a new chat", async () => {
  const whole = (command: Command | undefined) =>
    command?.kind === "turn.message" && command.payload.whole === true;
  const said = await handedOver(whole);
  expect(said[0]?.[0]).toBe("bot");
  expect(said.slice(1)).toEqual([["system", "The end of this reply may be missing."]]);
});

it("#5957: a handoff warns of a reply cut short even when another reply finished first", async () => {
  const end = "Check the figures.";
  const said = await handedOver(
    (command) => command?.kind === "turn.message" && command.payload.text === end,
    [
      { type: "say", id: "r", pieces: ["Check"], unfinished: true },
      { type: "say", pieces: ["Passing this on."] },
      { type: "say", id: "r", pieces: [end] },
    ],
  );
  expect(said).toEqual([
    ["bot", "Check"],
    ["bot", "Passing this on."],
    ["system", "The end of this reply may be missing."],
  ]);
});

it("#5957: a reply saved whole stands alone once its job was handed to a new chat", async () => {
  expect(await handedOver(() => false)).toEqual([["bot", "I pass this on, but look out."]]);
});

it("#5957: a question never saved doesn't open in a chat the person settled, also after they open it again", async () => {
  const { engine, taskId } = ada([[ask("question")]]);
  const asked: Command[] = [];
  const room = fill(engine, (command) => {
    if (command?.kind !== "turn.request") return false;
    asked.push(command);
    return true;
  });
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(asked).not.toEqual([]));
  engine.person("task.archive", { taskId, stop: true });
  room();
  for (let second = 0; second < 5; second++) {
    engine.clock.advance(1000);
    await settled();
  }
  expect(chat(engine, taskId)).toEqual({
    messages: [["person", "Start", "stopped"]],
    requests: [],
  });
  engine.person("task.restore", { taskId });
  await settled();
  expect(chat(engine, taskId).requests).toEqual([]);
});
