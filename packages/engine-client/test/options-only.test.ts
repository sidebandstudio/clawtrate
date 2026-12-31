// A question that takes only its choices, from an engine over a real socket to the card an app
// draws: no field for own words, and words sent all the same are refused with the card still there.
import assert from "node:assert/strict";
import { it } from "vitest";
import { bot, engine, peer, until } from "./engine.ts";

it("#5890: a question that takes only its choices has no room for own words, and one sent leaves its card open with the reason", async () => {
  const question = { type: "ask", kind: "question", prompt: "Which trail?" } as const;
  const options = [
    { id: "lake", label: "Lake loop" },
    { id: "ridge", label: "Ridge trail" },
  ];
  const { address } = await engine([
    [
      { ...question, id: "closed", options, optionsOnly: true },
      { ...question, id: "open", options },
      { type: "say", pieces: ["Mapped."] },
    ],
  ]);
  const me = await peer(address);
  const botId = await bot(me, "Wren");
  const { key } = await me.apply({ type: "createTask", botId, label: "Trails", text: "Map one." });
  const pending = (room: boolean) =>
    until(me.client, (state) =>
      state.transcripts[key]?.questions.find(
        (each) => each.status === "pending" && each.questions[0]!.allowsOther === room,
      ),
    );
  const closed = await pending(false);
  const press = { type: "answerQuestion", key, questionId: closed.id } as const;
  // As an app from before it does, which shows the field.
  await assert.rejects(
    me.apply({ ...press, answers: { answer: ["Coast path"] } }),
    /This question takes only the answers it offers\. Pick one of them\./,
  );
  assert.equal((await pending(false)).id, closed.id);
  await me.apply({ ...press, answers: { answer: [{ option: 1 }] } });

  // One that doesn't say, as from an engine before it, takes them as it did.
  const open = await pending(true);
  await me.apply({ ...press, questionId: open.id, answers: { answer: ["Coast path"] } });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const given = me.client.state.transcripts[key]!.questions.map(({ answers }) => answers);
  assert.deepEqual(given, [{ answer: ["Ridge trail"] }, { answer: ["Coast path"] }]);
});
