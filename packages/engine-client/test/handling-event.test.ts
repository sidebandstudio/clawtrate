// Which states are news as it happens (`handlingEvent`): what may notify, against a real engine.
import type { ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

type Seen = { live: boolean; state: ClawtrateState };

/** Each state the client publishes from now on, with whether it was news. */
function published(me: Peer): Seen[] {
  const seen: Seen[] = [];
  me.client.store.subscribe((state) => seen.push({ live: me.client.handlingEvent(), state }));
  return seen;
}

/** Whether each state from `from` on was news, of those where `pick` changed. */
function newsWhere(seen: Seen[], from: number, pick: (state: ClawtrateState) => unknown) {
  const news: boolean[] = [];
  for (let i = from; i < seen.length; i += 1)
    if (i === 0 || pick(seen[i]!.state) !== pick(seen[i - 1]!.state)) news.push(seen[i]!.live);
  return news;
}

const texts = (state: ClawtrateState, key: string) =>
  state.transcripts[key]?.items.map((item) =>
    item.blocks[0]?.kind === "text" ? item.blocks[0].text : "",
  ) ?? [];

describe("news from the engine", () => {
  it("is a live event, never a snapshot, earlier messages or a reconnect's catch-up", async () => {
    const count = 105;
    const { address } = await engine(Array.from({ length: count + 2 }, () => []));
    const writer = await peer(address);
    const botId = await bot(writer);
    const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: null });
    for (let n = 2; n <= count; n += 1) {
      const text = `Note ${n}`;
      await writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    }
    const done = (state: ClawtrateState, runs: number) => {
      const all = state.transcripts[key]?.runs ?? [];
      return all.length === runs && all.every((run) => run.state === "completed");
    };
    await until(writer.client, (state) => done(state, count));

    const reader = await peer(address);
    const seen = published(reader);
    const transcript = (state: ClawtrateState) => state.transcripts[key];
    const row = (state: ClawtrateState) =>
      state.tasksByBot[botId]?.find((task) => task.key === key);

    // The snapshot a follow brings.
    let from = seen.length;
    await reader.apply({ type: "openSession", key });
    await until(reader.client, (state) => transcript(state)?.status === "ready");
    expect(reader.client.handlingEvent()).toBe(false);
    expect(newsWhere(seen, from, transcript)).not.toContain(true);

    // Earlier messages.
    from = seen.length;
    await reader.apply({ type: "loadEarlier", key });
    expect(transcript(reader.client.state)?.hasMore).toBe(false);
    expect(newsWhere(seen, from, transcript)).toEqual([false]);

    // A live event: another's message, its turn, and the list's row.
    from = seen.length;
    const send = (text: string) =>
      writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await send(`Note ${count + 1}`);
    await until(reader.client, (state) => done(state, count + 1));
    const live = seen.slice(from);
    const arrived = live.find((each) => texts(each.state, key).includes(`Note ${count + 1}`));
    expect(arrived?.live).toBe(true);
    expect(newsWhere(seen, from, row)).toContain(true);

    // While the reader is away, the writer sends again and the turn ends: the catch-up is no news.
    reader.sockets.at(-1)!.socket.terminate();
    await until(reader.client, (state) => state.connection.status === "reconnecting");
    await send(`Note ${count + 2}`);
    await until(writer.client, (state) => done(state, count + 2) && row(state)?.status === "done");
    from = seen.length;
    reader.clock.advance(RETRY_FIRST_MS);
    await until(reader.client, (state) => done(state, count + 2) && row(state)?.status === "done");
    expect(newsWhere(seen, from, transcript)).not.toContain(true);
    expect(newsWhere(seen, from, (state) => state.tasksByBot)).not.toContain(true);
    expect(reader.client.handlingEvent()).toBe(false);
  });
});
