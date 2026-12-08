// A bot's main task: what the screens open a bot on, through the session, against a real engine in
// this process.
import { botMainConversation, tasksUnderBot, type Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const listed = (me: Peer, botId: string) => me.client.state.tasksByBot[botId] ?? [];

const mainKey = (me: Peer, botId: string) => botMainConversation(botId, listed(me, botId)).key;

const said = (transcript: Transcript | undefined) =>
  transcript?.items.map((item) => [
    item.role,
    item.blocks[0]?.kind === "text" ? item.blocks[0].text : null,
  ]);

/** Opens `key` and resolves with its transcript once it has `count` items and no run going. */
async function opened(me: Peer, key: string, count: number) {
  await me.apply({ type: "openSession", key });
  return until(me.client, (state) => {
    const transcript = state.transcripts[key];
    const done = transcript?.runs.every((run) => run.state === "completed");
    return (
      transcript?.status === "ready" && transcript.items.length === count && done && transcript
    );
  });
}

describe("a bot's main task on the engine", () => {
  it("opens a new bot on its one main task, which the rail does not list", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);

    const mains = listed(me, botId).filter((task) => task.isMain === true);
    expect(mains).toHaveLength(1);
    expect(mainKey(me, botId)).toBe(mains[0]!.key);
    expect(tasksUnderBot(listed(me, botId))).toEqual([]);
  });

  it("answers a message sent to the main task there", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Hello."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const key = mainKey(me, botId);

    await opened(me, key, 0);
    await me.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
    const done = await opened(me, key, 2);
    expect(said(done)).toEqual([
      ["user", "Hi"],
      ["assistant", "Hello."],
    ]);
    expect(tasksUnderBot(listed(me, botId))).toEqual([]);
  });

  it("answers newMainTask with the main task it has, however often, and moves nothing", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Hello."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const main = mainKey(me, botId);
    await opened(me, main, 0);
    await me.apply({ type: "sendMessage", key: main, text: "Hi", mode: "auto", attachmentIds: [] });
    await opened(me, main, 2);

    const first = await me.apply({ type: "newMainTask", botId });
    const second = await me.apply({ type: "newMainTask", botId });
    expect([first.key, second.key]).toEqual([main, main]);
    const sent = me.sockets.flatMap((socket) => socket.sent.map((frame) => frame.kind));
    expect(sent).not.toContain("task.main.new");
    expect(mainKey(me, botId)).toBe(main);
    expect(tasksUnderBot(listed(me, botId))).toEqual([]);
    expect(said(me.client.state.transcripts[main])).toEqual([
      ["user", "Hi"],
      ["assistant", "Hello."],
    ]);
  });

  it("keeps the main task when the bot's last other task is archived", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const main = mainKey(me, botId);
    const { key } = await me.apply({ type: "createTask", botId, text: "Only", label: null });
    await opened(me, key, 2);

    // The rail asks for a new main task only when nothing is left; the main task is.
    await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    expect(listed(me, botId).map((task) => task.key)).toEqual([main]);
    expect(tasksUnderBot(listed(me, botId))).toEqual([]);
    expect(mainKey(me, botId)).toBe(main);
  });
});
