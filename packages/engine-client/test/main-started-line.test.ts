// The line that says who started a main chat that is somebody else's (#3617), as this client is told
// it: the engine's words, and "You" on that person's own devices.
import { expect, it } from "vitest";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

function shown(text: string, line: object) {
  const none = {
    turnId: null,
    fromBot: null,
    checkInId: null,
    reactions: [],
    files: [],
    links: [],
  };
  const message = { id: "m1", taskId: "t1", role: "system", status: "whole", createdAt: 50 };
  const record = fromSnapshot({
    ...{ t: "task.snapshot", taskId: "t1", task: null, sequence: 1, earlier: false },
    messages: [{ ...message, ...none, text, line, ordinal: 1 }],
    ...{ turns: [], items: [], requests: [] },
  } as unknown as Parameters<typeof fromSnapshot>[0]);
  return transcriptOf("t1", record, 0).items[0]!;
}

it("#3617: who started a main chat that is somebody else's is said by name, and as you to them", () => {
  const kind = "main-started";
  const says = (words: string) => ({ role: "system", blocks: [{ kind: "text", text: words }] });
  const noor = "Noor started a new main chat.";
  expect(shown(noor, { kind, name: "Noor" })).toMatchObject(says(noor));
  const you = says("You started a new main chat.");
  expect(shown(noor, { kind, name: "Noor", you: true })).toMatchObject(you);
  const owner = "The owner started a new main chat.";
  expect(shown(owner, { kind, owner: true })).toMatchObject(says(owner));
  expect(shown(owner, { kind, owner: true, you: true })).toMatchObject(you);
  // Every app draws the words themselves: there is no line of its own to know.
  expect(shown(noor, { kind, name: "Noor" })).not.toHaveProperty("engineLine");
});
