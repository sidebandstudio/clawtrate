// A chat longer than a transcript keeps, on a real engine in this process, for the tests that read it
// back: its messages, a reader of it and what that reader holds.
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import { MAX_HISTORY_ITEMS } from "@clawtrate/core";
import { expect } from "vitest";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

export const COUNT = 450;
/** What stays of the newest messages while older ones are read. */
export const NEWEST = 50;
export const done: readonly ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/**
 * Writes notes after the chat's last message until it has `count`, straight into a closed engine's
 * record, as sending each takes seconds. All its messages' ids, in order.
 */
export function writeNotes(home: string, count: number, without: readonly string[] = []): string[] {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    for (const id of without) db.prepare("DELETE FROM messages WHERE id = ?").run(id);
    const rows = db.prepare("SELECT * FROM messages ORDER BY ordinal").all();
    const ids = rows.map((row) => String(row.id));
    const from = rows[0]!;
    const last = Number(rows.at(-1)!.ordinal);
    const names = Object.keys(from);
    const add = db.prepare(
      `INSERT INTO messages (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    );
    db.exec("BEGIN");
    for (let n = 1; ids.length < count; n += 1) {
      const ordinal = last + n;
      const id = `note-${ordinal}`;
      const own = { id, text: `Note ${ordinal}`, ordinal, turn_id: null, command_id: null };
      add.run(...Object.values({ ...from, ...own } as Record<string, SQLInputValue>));
      ids.push(id);
    }
    // No event says what was written: whoever held the chat is sent its newest page.
    db.prepare(
      `INSERT INTO meta (key, value) SELECT 'events_pruned_through', seq + 1 FROM sqlite_sequence
       WHERE name = 'events'
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run();
    db.exec("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'events'; COMMIT");
    return ids;
  } finally {
    db.close();
  }
}

/** The chat goes on while the reader's connection is gone: its messages' ids, once they are back. */
export async function goesOn(
  at: { home: string; key: string; close(): Promise<void> },
  me: Peer,
  count: number,
  without: readonly string[] = [],
) {
  await at.close();
  await until(me.client, (state) => state.connection.status === "reconnecting");
  const ids = writeNotes(at.home, count, without);
  const now = await engine([done], { home: at.home });
  me.routeTo(now);
  me.clock.advance(2 * RETRY_FIRST_MS);
  await until(me.client, () => {
    const { newest } = parts(me, at.key);
    return newest.at(-1) === ids.at(-1) && !me.client.state.transcripts[at.key]!.behind;
  });
  return { ids, close: now.close };
}

/** How often a closed engine's record has a message of a person's with these words. */
export function countOf(home: string, text: string): number {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT count(*) AS n FROM messages WHERE text = ?").get(text);
    return Number(row!.n);
  } finally {
    db.close();
  }
}

/**
 * A chat of `count` messages, on an engine started again with it: its key and its messages' ids, in
 * order. Written straight into the record, as sending each takes seconds.
 */
export async function longChat(turns: (readonly ScriptStep[])[] = [done], count = COUNT) {
  const first = await engine([done]);
  const writer = await peer(first.address);
  const botId = await bot(writer);
  const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: "Notes" });
  await until(writer.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  writer.client.stop();
  await first.close();
  const ids = writeNotes(first.home, count);
  const started = await engine(turns, { home: first.home });
  return { key, ids, botId, ...started };
}

export async function reader(
  address: string,
  key: string,
  options: Parameters<typeof peer>[1] = {},
): Promise<Peer> {
  const me = await peer(address, { readsBack: true, ...options });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return me;
}

export const chat = (me: Peer, key: string) => me.client.state.transcripts[key]!;
export const shown = (me: Peer, key: string) => chat(me, key).items.map(({ id }) => id);

/** What is shown above the gap, and what is shown below it: all of it below when there is none. */
export function parts(me: Peer, key: string) {
  const ids = shown(me, key);
  const { gapBefore } = chat(me, key);
  const at = gapBefore === undefined ? 0 : gapBefore === "" ? ids.length : ids.indexOf(gapBefore);
  expect(at).not.toBe(-1);
  return { older: ids.slice(0, at), newest: ids.slice(at) };
}

/** Each part is a piece of the chat with nothing missing in it and nothing twice. */
export function expectWhole(me: Peer, key: string, ids: readonly string[]) {
  const { older, newest } = parts(me, key);
  for (const part of [older, newest]) {
    const from = ids.indexOf(part[0] ?? ids[0]!);
    expect(part).toEqual(ids.slice(from, from + part.length));
  }
  expect(newest.at(-1)).toBe(ids.at(-1));
  expect(older.length + newest.length).toBeLessThanOrEqual(MAX_HISTORY_ITEMS);
}

/** Whether there is a page above all that is shown. */
export const goesUp = (me: Peer, key: string) => {
  const { hasMore, earlierLimit, readsBack } = chat(me, key);
  return hasMore && (!earlierLimit || readsBack === true);
};

/** Reads on for as long as there is more that way, as a reader who goes on scrolling does. */
export async function readOn(
  me: Peer,
  key: string,
  way: "up" | "down",
  each: () => void = () => {},
) {
  for (let reads = 0; reads < 30; reads += 1) {
    const more = way === "up" ? goesUp(me, key) : chat(me, key).gapBefore !== undefined;
    if (!more) return;
    await me.apply({ type: "loadEarlier", key, way });
    each();
  }
  throw new Error(`Still more to read ${way} after 30 reads.`);
}
