// A question that takes several answers, from an engine over a real socket to the card an app draws
// and back to the bot, as another device shows it too.
import { expect, it } from "vitest";
import { ONE_ANSWER } from "../src/commands/tasks.ts";
import { bot, engine, peer, until } from "./engine.ts";

it("#6256: a question that takes several answers offers a choice of several, sends each one chosen, and shows them on every device", async () => {
  const options = [
    { id: "1", label: "North" },
    { id: "2", label: "South" },
    { id: "3", label: "East" },
    { id: "decline", label: "Decline" },
  ];
  const { address } = await engine([
    [
      {
        ...{ type: "ask", id: "q", kind: "question", prompt: "Which beds?", options },
        several: true,
        reply: (answer) => `Told: ${"text" in answer ? answer.text : answer.optionId}`,
      },
    ],
  ]);
  const me = await peer(address);
  const botId = await bot(me, "Wren");
  const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Water" });
  const card = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
  // Decline goes with none of the others: Dismiss does it.
  expect(card.questions[0]).toMatchObject({
    multiSelect: true,
    options: [{ label: "North" }, { label: "South" }, { label: "East" }],
  });
  const press = { type: "answerQuestion", key, questionId: card.id } as const;
  await expect(
    me.apply({ ...press, answers: { answer: [{ option: 0 }, "Roses"] } }),
  ).rejects.toThrow(ONE_ANSWER);
  await me.apply({ ...press, answers: { answer: [{ option: 0 }, { option: 2 }] } });

  // The other device opens the chat only now, from the engine's record.
  const other = await peer(address);
  await other.apply({ type: "openSession", key });
  for (const { client } of [me, other]) {
    const done = await until(client, (state) => {
      const transcript = state.transcripts[key];
      return transcript?.runs[0]?.state === "completed" ? transcript : undefined;
    });
    expect(done.questions[0]).toMatchObject({
      status: "answered",
      answers: { answer: ["North", "East"] },
    });
    const texts = done.items.flatMap(({ blocks }) =>
      blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
    );
    expect(texts).toEqual(["Water", "North, East", "Told: North, East"]);
  }
});
