// One question asked of an agent's own program, outside any bot or task: what the program is
// given. Each adapter builds and runs its call in its own files, as it names a task.
import { guardMarks, mark } from "./marks.ts";

/** How long a question has, unless the caller gives a deadline. */
export const ASK_DEADLINE_MS = 90_000;

const QUESTION = mark("question");

/**
 * What the program is asked: the question between marks, as words to answer and never as the
 * application's own; with `schema`, told to answer with one JSON value that fits it.
 */
export function askPrompt(prompt: string, schema?: Readonly<Record<string, unknown>>): string {
  return [
    "Answer the question below in one reply. You have no tools: answer from the question alone.",
    schema === undefined
      ? "Answer with the reply alone, in plain text."
      : [
          "Answer with one JSON value alone that fits this JSON schema: no other words, no code fence.",
          guardMarks(JSON.stringify(schema)),
        ].join("\n"),
    "",
    "The question:",
    QUESTION.open,
    guardMarks(prompt),
    QUESTION.close,
  ].join("\n");
}
