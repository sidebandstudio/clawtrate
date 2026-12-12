// A bot's thought in a chat on iPhone on the engine (F-423), against a real engine in this process
// with its scripted agent: the engine keeps the thought as the turn's item, not in the reply's
// message, so a run that only thought has no run line and no row of history to hang it on.
// Every name and text is invented.

import { callFromStep } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { expect, it } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { withRunActivity } from "../src/presentation/run-activity.ts";
import { chatRows } from "../src/transcript.ts";

const THOUGHT = "The frost is late this year, so Sunday is safe.";

it("F-423: a run that only thought opens its thought above its reply", async () => {
  const { address } = await engine([
    [
      { type: "work", id: "t", kind: "thinking", title: "Thinking", detail: THOUGHT },
      { type: "say", pieces: ["The seedlings go in on Sunday."] },
    ],
  ]);
  const me = await peer(address);
  const botId = await bot(me);
  const session = createEngineSession(me.client);
  const { key } = await session.apply({ type: "newTask", botId, label: "Seedlings" });
  await session.apply({ type: "openSession", key });
  await session.apply({ type: "sendMessage", key, text: "When?", mode: "auto", attachmentIds: [] });
  const transcript = await until(me.client, () => {
    const found = me.client.state.transcripts[key];
    return found?.runs[0]?.state === "completed" &&
      found.items.some((item) => item.role === "assistant")
      ? found
      : undefined;
  });
  const task = me.client.state.tasksByBot[botId]!.find((each) => each.key === key)!;
  const link = { connected: true, closed: false };
  const rows = (open: boolean) =>
    withRunActivity(
      chatRows(task, transcript, "Ada", Date.now(), link, undefined, { showThinking: true }),
      transcript,
      true,
      (step, run) => callFromStep(step, run),
      undefined,
      () => open,
    ).map((row) => row.kind);

  expect(rows(false)).toEqual(["stamp", "user", "activity", "bot"]);
  expect(rows(true)).toEqual(["stamp", "user", "activity", "thought", "bot"]);
});
