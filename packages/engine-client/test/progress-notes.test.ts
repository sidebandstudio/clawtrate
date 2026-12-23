// What a bot says on the way to its answer, as the engine records it: folded live and read again
// from a snapshot. Every word stands in the chat where it was said, and the Mac's live line names
// the action and never repeats the words (#4730). Every text is invented.
import { randomUUID } from "node:crypto";
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { statusLineFor } from "../../ui/src/live.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const ASKED = "Which plants need water?";
const FIRST = "I'm reading the plant list first.\n\nThen I'll check the soil.";
const STEER = "Only the ones in the kitchen.";
const SECOND = "Then only the kitchen ones.";
const ANSWER = "The fern and the basil need water.";

let n = 0;

/** A turn of a bot whose program takes a message while it works, one step at a time. */
function turn() {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: `c-${++n}`, kind, payload, at: 5000 + n });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const snapshot = () =>
    fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...record.snapshot(taskId),
      task: record.snapshot(taskId).task ?? null,
    });
  const sent = commit("message.send", { taskId, text: ASKED });
  const turnId = String(sent.events[0]?.payload.startsTurn);
  commit("turn.begin", { turnId, canSteer: true });
  const held = snapshot();
  const say = (messageId: string, text: string) =>
    commit("turn.message", { turnId, messageId, text, whole: true });
  return {
    say,
    /** The bot's words and then an action, which makes them a note. */
    note(messageId: string, text: string) {
      say(messageId, text);
      commit("turn.progress", { turnId, messageIds: [messageId], progress: true });
      commit("turn.item", {
        turnId,
        itemId: `after-${messageId}`,
        kind: "command",
        status: "running",
        title: `after-${messageId}`,
      });
    },
    steer: (text: string) => commit("message.send", { taskId, text }),
    ask: (requestId: string, status: string) =>
      commit("turn.request", {
        turnId,
        requestId,
        kind: "question",
        prompt: "The big fern or the small one?",
        options: [
          { id: "option-1", label: "Big" },
          { id: "option-2", label: "Small" },
        ],
        status,
      }),
    end: () => commit("turn.end", { turnId, status: "finished" }),
    /** The chat as the app that followed the turn has it, and as it is read again from the start. */
    chats: (): [string, Transcript][] => [
      [
        "live",
        transcriptOf(
          taskId,
          applyEvents(held, record.eventsAfter(held.sequence, { taskId })),
          null,
        ),
      ],
      ["reopened", transcriptOf(taskId, snapshot(), null)],
    ],
  };
}

const textOf = (item: Transcript["items"][number]) =>
  item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("");
/** The words of the chat in the order they stand: its rows, then a reply still at the run's end. */
const words = (chat: Transcript) => {
  const rows = chat.items.map(textOf).filter(Boolean);
  const reply = chat.runs.at(-1)?.text;
  return reply && !rows.includes(reply) ? [...rows, reply] : rows;
};

describe("everything a bot says stays where it was said", () => {
  it("#4730: notes, a message sent while it works, more notes and the answer stand in the order they were said, live, after the run and reopened", () => {
    const run = turn();
    const inOrder = (expected: string[]) => {
      for (const [which, chat] of run.chats()) expect(words(chat), which).toEqual(expected);
    };
    run.note("note-1", FIRST);
    inOrder([ASKED, FIRST]);
    run.steer(STEER);
    inOrder([ASKED, FIRST, STEER]);
    run.note("note-2", SECOND);
    inOrder([ASKED, FIRST, STEER, SECOND]);
    run.say("answer", ANSWER);
    inOrder([ASKED, FIRST, STEER, SECOND, ANSWER]);
    run.end();
    inOrder([ASKED, FIRST, STEER, SECOND, ANSWER]);
  });

  it("#4730: the bot's words before a message sent while it works are a row above it, never the run's reply under it", () => {
    const run = turn();
    run.say("answer-1", FIRST);
    run.steer(STEER);
    for (const [which, chat] of run.chats()) {
      expect(chat.items.map(textOf), which).toEqual([ASKED, FIRST, STEER]);
      expect(chat.runs.at(-1)?.text, which).toBeFalsy();
    }
  });

  it("#4730: words said before a question stay above it while it waits and after its answer, and the question stays with no reply yet", () => {
    const run = turn();
    run.say("note-1", FIRST);
    run.ask("ask-1", "open");
    for (const status of ["open", "answered"]) {
      if (status !== "open") run.ask("ask-1", status);
      for (const [which, chat] of run.chats()) {
        expect(chat.items.map(textOf), `${which}, ${status}`).toEqual([ASKED, FIRST]);
        expect(chat.runs.at(-1)?.text, `${which}, ${status}`).toBeFalsy();
        expect(chat.questions, `${which}, ${status}`).toHaveLength(1);
      }
    }
  });
});

describe("progress notes on the Mac", () => {
  it("#3704: a note keeps its mark live and after a reload, and the answer has none", () => {
    const run = turn();
    run.note("note-1", FIRST);
    run.say("answer", ANSWER);
    for (const [which, chat] of run.chats()) {
      const bot = chat.items.filter((item) => item.role === "assistant");
      expect(
        bot.map((item) => [item.messageId, item.progress]),
        which,
      ).toEqual([
        ["note-1", true],
        ["answer", undefined],
      ]);
    }
  });

  it("#4730: the live line names the action and never repeats a note, whatever is shown", () => {
    const run = turn();
    run.note("note-1", FIRST);
    for (const [which, chat] of run.chats())
      for (const quiet of [true, false])
        for (const thinking of [true, false]) {
          const line = statusLineFor(chat.runs.at(-1)!, chat, {
            connected: true,
            interactive: true,
            quiet,
            thinking,
          });
          expect(line.phrase, which).not.toBe("");
          expect(line.phrase, which).not.toContain("plant list");
        }
  });
});
