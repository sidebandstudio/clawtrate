// A delete takes only what its person saw (#5911): what is said in the chat, or to the bot, while
// the question stands refuses it. Against a real engine in this process, with a scripted agent.
import { refusedNewMessages, reviewOf } from "@clawtrate/core";
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { EngineRefusal } from "../src/requests.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
const WAIT: ScriptStep = { type: "pause", ms: 1 };

const listed = (me: Peer, botId: string, key: string) =>
  me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
async function send(me: Peer, key: string, text: string) {
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
}
/** `me` lists the chat with `text` as its last words, and no run of it goes on. */
const saw = (me: Peer, botId: string, key: string, text: string) =>
  until(me.client, () => {
    const task = listed(me, botId, key);
    return task?.preview === text && task.status === "done";
  });

/** The question before a chat's delete, as it opens, and what pressing Delete then does. */
async function chatQuestion(me: Peer, key: string) {
  const { seen } = await me.apply({ type: "readTaskDelete", key, stamp: stamp(me.client) });
  return () => me.apply({ type: "deleteTask", key, stamp: stamp(me.client), seen });
}

/** The same of a bot, whose name is typed. */
async function botQuestion(me: Peer, botId: string) {
  const read = await me.apply({ type: "readBotDelete", botId });
  return () =>
    me.apply({
      type: "deleteBot",
      ...{ botId, stamp: read.stamp, deleteFiles: true },
      ...{ reviewed: reviewOf(read), typed: read.confirm.text },
      ...(read.seen !== undefined && { seen: read.seen }),
    });
}

/** A bot with one chat, begun with "Beds?". Each of its chats plays `turns` from the first. */
async function chat(turns: ScriptStep[][], options: Parameters<typeof peer>[1] = {}) {
  const waits: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => void waits.push(resolve));
  const started = await engine(turns, { agent: { clock: { sleep } } });
  /** The run that waits goes on to its next step. */
  const goOn = () => waits.shift()!();
  const me = await peer(started.address, options);
  const other = await peer(started.address);
  const botId = await bot(me, "Otto");
  const { key } = await me.apply({ type: "createTask", botId, text: "Beds?", label: "Beds" });
  return { goOn, me, other, botId, key };
}

it("#5911: a message from another device while the question stands keeps the chat, and asking again deletes it", async () => {
  const { me, other, botId, key } = await chat([[say("Four.")], [say("Five.")]]);
  await saw(me, botId, key, "Four.");
  const press = await chatQuestion(me, key);
  await send(other, key, "And the wall?");
  await saw(me, botId, key, "Five.");

  const refused = await press().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(EngineRefusal);
  expect(refusedNewMessages(refused)).toBe(true);
  expect((refused as Error).message).toBe("This chat has new messages.");
  expect(listed(me, botId, key)?.preview).toBe("Five.");
  // Pressed again without another look, it is still about the older chat.
  await expect(press()).rejects.toThrow("This chat has new messages.");

  await (
    await chatQuestion(me, key)
  )();
  expect(listed(me, botId, key)).toBeUndefined();
});

it("#5911: a reply that ends while the question stands keeps the chat", async () => {
  const { me, goOn, botId, key } = await chat([[WAIT, say("Four.")]]);
  await until(me.client, () => listed(me, botId, key)?.status === "running");
  const press = await chatQuestion(me, key);
  goOn();
  await saw(me, botId, key, "Four.");
  await expect(press()).rejects.toThrow("This chat has new messages.");
  expect(listed(me, botId, key)).toBeDefined();
});

it("#5911: a chat nobody wrote in goes, whatever else changed there or in the bot's other chats", async () => {
  const { me, other, botId, key } = await chat([[say("Four.")]]);
  await saw(me, botId, key, "Four.");
  const press = await chatQuestion(me, key);
  await other.apply({ type: "renameTask", key, label: "Garden", stamp: stamp(other.client) });
  await other.apply({ type: "pinTask", key, pinned: true, stamp: stamp(other.client) });
  const beside = await other.apply({ type: "createTask", botId, text: "Shed?", label: "Shed" });
  await saw(me, botId, beside.key, "Four.");
  await press();
  expect(listed(me, botId, key)).toBeUndefined();
  expect(listed(me, botId, beside.key)).toBeDefined();
});

it("#5911: a chat and a bot at work are deleted though the run says more while the question stands", async () => {
  const works = [say("Looking."), WAIT, say("Still looking."), WAIT, say("Four.")];
  for (const what of ["chat", "bot"] as const) {
    const { me, goOn, botId, key } = await chat([works]);
    await me.apply({ type: "openSession", key });
    const words = (text: string) =>
      until(me.client, (state) => JSON.stringify(state.transcripts[key]?.items).includes(text));
    await words("Looking.");
    const press = await (what === "chat" ? chatQuestion(me, key) : botQuestion(me, botId));
    goOn();
    await words("Still looking.");
    expect(listed(me, botId, key)?.status, what).toBe("running");
    const answer = await press();
    if (what === "bot") expect(answer).toMatchObject({ kind: "answered", purgeFailed: false });
    expect(listed(me, botId, key), what).toBeUndefined();
  }
});

it("#5911: a message to a bot at work while the question stands stops nothing and keeps it", async () => {
  const { me, other, botId, key } = await chat([[WAIT, say("Four.")]]);
  await until(me.client, () => listed(me, botId, key)?.status === "running");
  const press = await botQuestion(me, botId);
  await other.apply({ type: "createTask", botId, text: "Shed?", label: "Shed" });
  await until(me.client, (state) =>
    state.tasksByBot[botId]?.some((task) => task.preview === "Shed?"),
  );

  const answer = await press();
  expect(answer).toMatchObject({ kind: "changed", reason: "messages", read: { listed: true } });
  expect(listed(me, botId, key)?.status).toBe("running");
  // The question that comes again is about the bot as it is now.
  expect(await (await botQuestion(me, botId))()).toMatchObject({ kind: "answered" });
  expect(me.client.bot(botId)).toBeUndefined();
});

it("#5911: a message taken back while the question stands is not a new one", async () => {
  const { me, other, botId, key } = await chat([[WAIT, say("Four.")]]);
  await until(me.client, () => listed(me, botId, key)?.status === "running");
  await other.apply({ type: "openSession", key });
  const press = await chatQuestion(me, key);
  const { messageId } = await other.apply({
    type: "sendMessage",
    ...{ key, text: "Wait", attachmentIds: [] },
    mode: "queue",
  });
  await expect(press()).rejects.toThrow("This chat has new messages.");
  await other.client.command("queued.take-back", { messageId });
  await press();
  expect(listed(me, botId, key)).toBeUndefined();
});

it("#5911: an app that sends no place deletes as before", async () => {
  const { me, other, botId, key } = await chat([[say("Four.")], [say("Five.")]]);
  await saw(me, botId, key, "Four.");
  await send(other, key, "And the wall?");
  await saw(other, botId, key, "Five.");
  await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
  expect(listed(me, botId, key)).toBeUndefined();
  await me.client.command("bot.remove", { botId, stopWork: true });
  await until(me.client, () => me.client.bot(botId)?.status !== "ready");
});

it("#5911: on an engine that ignores the place, a delete goes through as before", async () => {
  // What such an engine reads of the command.
  const rewrite = ({ payload }: Record<string, unknown>) =>
    delete (payload as { seen?: number } | undefined)?.seen;
  const { me, other, botId, key } = await chat([[say("Four.")], [say("Five.")], [say("Six.")]], {
    rewrite,
  });
  await saw(me, botId, key, "Four.");
  const [press, pressBot] = [await chatQuestion(me, key), await botQuestion(me, botId)];
  await send(other, key, "And the wall?");
  await saw(me, botId, key, "Five.");
  await press();
  expect(listed(me, botId, key)).toBeUndefined();
  expect(await pressBot()).toMatchObject({ kind: "answered" });
});
