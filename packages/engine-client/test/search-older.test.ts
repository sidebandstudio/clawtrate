// A search through a record too large for one go, over a real engine: the client says how far each
// part of it read, and the next part goes on from there.
import { DatabaseSync } from "node:sqlite";
import { onTestFinished, expect, it } from "vitest";
import type { MessageSearch, SearchedTo } from "@clawtrate/core";
import { recordPath, testRecord } from "../../engine/test/helpers.ts";
import { SECRET, serve } from "../../engine/test/socket.ts";
import { peer, until, type Peer } from "./engine.ts";

/** Messages one part of a search reads: `SEARCH_PAGES` pages of `SEARCH_SCAN_ROWS`. */
const PART = 10_000;
/** 100 messages past two parts of the search. */
const COUNT = 2 * PART + 100;

/** An engine with `COUNT` messages, one a second, and "plum" in each of `plums`, the newest being 0. */
async function filled(
  plums: readonly number[],
  reshape?: (frame: Record<string, unknown>) => void,
) {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["kept", "put-away"])
    db.prepare(
      `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence, archived_at)
       VALUES (?, 'bot-1', ?, 'idle', 0, 0, 0, ?)`,
    ).run(id, id, id === "kept" ? null : 5);
  const insert = db.prepare(
    `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
     VALUES (?, ?, 'person', ?, 'complete', ?, ?)`,
  );
  db.exec("BEGIN");
  for (let ago = 0; ago < COUNT; ago += 1) {
    const task = plums.includes(ago) && ago % 2 === 1 ? "put-away" : "kept";
    const text = plums.includes(ago) ? "A plum" : "A pear";
    insert.run(`m-${ago}`, task, text, (COUNT - ago) * 1000, COUNT - ago);
  }
  db.exec("COMMIT");
  const { port } = await serve(record);
  const me = await peer(`ws://127.0.0.1:${port}/ws`, {
    credential: SECRET,
    ...(reshape && { reshape }),
  });
  await until(me.client, (state) => state.tasksByBot["bot-1"]?.length);
  return me;
}

const part = (me: Peer, after?: SearchedTo): Promise<MessageSearch> =>
  me.apply({
    type: "searchMessages",
    query: "plum",
    botId: null,
    readsOn: true,
    ...(after && { after }),
  });
const found = ({ hits }: MessageSearch) => hits.map(({ messageId }) => messageId);

it("#5362: a search that stops says how far it read, and goes on from there to the end, each message once", async () => {
  // The last of one part and the first of the next, and the oldest of all.
  const me = await filled([0, PART - 2, PART, COUNT - 2, 3, 2 * PART + 1]);
  const first = await part(me);
  expect(found(first)).toEqual(["m-0", `m-${PART - 2}`]);
  expect(first.searchedTo).toEqual({ at: (COUNT - PART + 1) * 1000, id: `m-${PART - 1}` });
  const second = await part(me, first.searchedTo);
  expect(found(second)).toEqual([`m-${PART}`]);
  const last = await part(me, second.searchedTo);
  expect(found(last)).toEqual([`m-${COUNT - 2}`]);
  expect(last).not.toHaveProperty("searchedTo");
  // The settled chat's messages are left out in each part, and it is one chat.
  expect([first, second, last].map(({ excluded }) => excluded)).toEqual([
    ["put-away"],
    undefined,
    ["put-away"],
  ]);
  // An app that doesn't read on is told nothing of it.
  const once = await me.apply({ type: "searchMessages", query: "plum", botId: null });
  expect(found(once)).toEqual(found(first));
  expect(once).toMatchObject({ truncated: true, archivedExcluded: 1 });
  expect(once).not.toHaveProperty("searchedTo");
  expect(once).not.toHaveProperty("excluded");
});

it("#5362: a part full of matches stops at the last of them", async () => {
  const me = await filled(Array.from({ length: 60 }, (_, n) => n * 2));
  const first = await part(me);
  expect(found(first)).toHaveLength(25);
  expect(first.searchedTo?.id).toBe("m-48");
  const second = await part(me, first.searchedTo);
  expect(found(second)[0]).toBe("m-50");
});

it("#5362: with an engine from before the index the search says only that there may be more", async () => {
  const me = await filled([0], (frame) => {
    const value = frame.value as { quick?: true } | undefined;
    if (frame.t === "answer" && value) delete value.quick;
  });
  const first = await part(me);
  expect(first.truncated).toBe(true);
  expect(first).not.toHaveProperty("searchedTo");
});
