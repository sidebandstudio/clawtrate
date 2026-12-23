// A person's message sent straight to another bot (#4324), on the iPhone: it draws no card for it, so
// the answer keeps a row of its own. A real engine in this process, its bots run by the scripted
// agent; the message goes as the desktop app sends it.
import { expect, it } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { chatRows } from "../src/transcript.ts";

const REPLY = "Bed 3 is pH 6.1.";

it("#4324: an app that draws no card for it, as the iPhone, still shows the answer in a row of its own", async () => {
  const { address } = await engine([[{ type: "say", pieces: [REPLY] }]]);
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const bo = await bot(me, "Bo");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({
    type: "sendMessage",
    key,
    text: "Check the soil numbers for bed 3.",
    mode: "auto",
    attachmentIds: [],
    handTo: bo,
  });
  const shown = await until(me.client, (state) => {
    const transcript = state.transcripts[key];
    return transcript?.items.some((item) => item.handedTo?.answer) && transcript;
  });
  const task = me.client.state.tasksByBot[ada]!.find((each) => each.key === key)!;
  const rows = chatRows(task, shown, "Ada", 0, { connected: true, closed: false });
  // Its row names the message, whose words the phone reads from `interSession`.
  const received = rows.flatMap((row) => (row.kind === "received" ? [row.itemId] : []));
  const texts = received.map((id) => shown.interSession.find((each) => each.itemId === id)?.text);
  expect(texts).toEqual([REPLY]);
});
