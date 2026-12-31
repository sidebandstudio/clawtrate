import { parseBridgeCommand } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const reply = [{ type: "say", pieces: ["Here", " you go."] }] as const;
const task = (me: Peer, botId: string) => me.client.state.tasksByBot[botId]![0]!;
async function ask(me: Peer, botId: string, text: string) {
  const key = task(me, botId).key;
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  await until(me.client, (s) => {
    const chat = s.transcripts[key];
    return (
      chat?.items.some((item) => item.blocks.some((b) => b.kind === "text" && b.text === text)) &&
      chat.runs.at(-1)?.state === "completed" &&
      task(me, botId).status === "done"
    );
  });
  return me.client.state.transcripts[key]!.items.at(-1)!.messageId!;
}

it("#8110: only the first bot offers suggestions and a dismissal in its chat lasts across devices and restarts", async () => {
  const first = await engine([reply]);
  const me = await peer(first.address);
  const one = await bot(me);
  const two = await bot(me, "Fern");
  expect(task(me, one).suggestionsAfter).toBeUndefined();
  await ask(me, two, "Hello there");
  expect(task(me, two).suggestionsAfter).toBeUndefined();
  const messageId = await ask(me, one, "Hello");
  expect(messageId).toBeTruthy();
  expect(task(me, one).suggestionsAfter).toBe(messageId);
  const other = await peer(first.address);
  await until(other.client, (s) => s.tasksByBot[one]?.[0]);
  const dismiss = (key: string) =>
    other.apply(
      parseBridgeCommand({
        type: "dismissSuggestions",
        key,
        messageId,
        stamp: stamp(other.client),
      }),
    );
  await expect(dismiss(task(me, two).key)).rejects.toThrow();
  expect(task(other, one).suggestionsAfter).toBe(messageId);
  await dismiss(task(me, one).key);
  await until(me.client, () => !task(me, one).suggestionsAfter);
  await first.close();
  const again = await peer((await engine([reply], { home: first.home })).address);
  await until(again.client, (s) => s.tasksByBot[one]?.[0]);
  expect(task(again, one).suggestionsAfter).toBeUndefined();
});

it("#8110: suggestions stay under the first completed answer until the third message, even with a new chat", async () => {
  const { address } = await engine([reply, reply]);
  const me = await peer(address);
  const one = await bot(me);
  const id = await ask(me, one, "First");
  expect(id).toBeTruthy();
  expect(await ask(me, one, "Second")).not.toBe(id);
  expect(task(me, one).suggestionsAfter).toBe(id);
  await me.apply({ type: "createTask", botId: one, text: "Third", label: null });
  expect(me.client.state.tasksByBot[one]!.every((row) => !row.suggestionsAfter)).toBe(true);
});

it("#8110: another person cannot dismiss suggestions in the owner's chat", async () => {
  const { address } = await engine([reply], { people: true });
  const owner = await peer(address, { people: true });
  const one = await bot(owner);
  const messageId = await ask(owner, one, "Hello");
  const { code } = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
    code: string;
  };
  const other = await peer(address, { pair: { code, name: "Phone" }, people: true });
  const chat = await until(other.client, (s) => s.tasksByBot[one]?.[0]);
  await expect(
    other.client.command("task.suggestions.dismiss", { taskId: chat.key, messageId }),
  ).rejects.toThrow();
  expect(task(owner, one).suggestionsAfter).toBe(messageId);
});

it("#8110: a progress note does not take the place of the first answer", async () => {
  const { address } = await engine([
    [{ type: "say", pieces: ["Looking."], phase: "commentary" }],
    reply,
  ]);
  const me = await peer(address);
  const one = await bot(me);
  await ask(me, one, "First");
  expect(task(me, one).suggestionsAfter).toBeUndefined();
  const answer = await ask(me, one, "Second");
  expect(task(me, one).suggestionsAfter).toBe(answer);
});
