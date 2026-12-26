import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DECLINE } from "../turns/commands.ts";
import { defineTool, refuse, runningTurn } from "./tool.ts";

/** A question offers at most this many options. */
export const MAX_QUESTION_OPTIONS = 6;

/** What the bot is told when its routine's next run is due while it waits, or before it asks again. */
const NEXT_RUN_DUE =
  "Nobody answered before this routine's next run, which is starting now. Don't wait or ask " +
  "again. Finish what you can, then say what's missing and what you need to know.";

export const askQuestion = defineTool({
  name: "ask_question",
  description:
    "Puts a question to the person in this task and waits for the answer. Use it whenever you " +
    "need the person to decide or tell you something. With options, the person picks one or " +
    "writes their own answer; the person can also skip the question. Returns the answer as text, " +
    "or says the question was skipped. If this call ends before an answer comes, the question " +
    "stays open and its answer comes to you later as a new message.",
  input: {
    question: z.string().min(1).max(2000).describe("The question, as the person will read it."),
    options: z
      .array(z.string().min(1).max(200))
      .max(MAX_QUESTION_OPTIONS)
      .optional()
      .describe(`Up to ${MAX_QUESTION_OPTIONS} answers to choose from, each a short label.`),
  },
  async run({ question, options = [] }, context) {
    const turnId = runningTurn(context);
    if (context.gaveWay?.(turnId)) return NEXT_RUN_DUE;
    const requestId = `ask-${randomUUID()}`;
    const choices = options.map((label, index) => ({ id: `option-${index + 1}`, label }));
    const answer = await context.awaitAnswer(turnId, requestId, () => {
      const opened = context.commit("turn.request", {
        turnId,
        requestId,
        kind: "question",
        prompt: question,
        options: choices,
        status: "open",
      });
      return opened.events.length > 0;
    });
    if (answer === undefined) {
      if (context.gaveWay?.(turnId))
        return `${NEXT_RUN_DUE} The question stays open; its answer will come as a new message.`;
      return "You stopped waiting. The question stays open; its answer will come as a new message.";
    }
    if ("text" in answer) return `The person answered: ${answer.text}`;
    if (answer.optionId === DECLINE) return "The person skipped the question.";
    const chosen = choices.find((choice) => choice.id === answer.optionId);
    return chosen === undefined ? refuse("The answer was not one of the options.") : chosen.label;
  },
});
