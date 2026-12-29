// A long Hermes chat is put in order once, however many pages it is read in (#6094).
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { readHermesChats } from "../../src/hermes/chats.ts";
import type { OpenClawMessage } from "../../src/types.ts";
import { HERMES_TABLES } from "./hermes-tables.ts";

const COUNT = 1_000;

/** A profile with one chat of `COUNT` messages; `compacted`, a third are tool results Hermes archived. */
function longChat(compacted = false) {
  const dir = tempDir("hermes-long-");
  const path = join(dir, "state.db");
  const db = new DatabaseSync(path);
  db.exec(HERMES_TABLES);
  db.exec("INSERT INTO schema_version (version) VALUES (35)");
  db.exec("INSERT INTO sessions (id, source, started_at) VALUES ('s-long', 'cli', 1)");
  const add = db.prepare(
    `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_identity, display_order, message_uid)
     VALUES ('s-long', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.exec("BEGIN");
  for (let n = 0; n < COUNT; n += 1) {
    const tool = compacted && n % 3 === 2;
    const role = tool ? "tool" : n % 2 === 0 ? "user" : "assistant";
    const slot = compacted
      ? [Buffer.from(`${n}`), n, tool ? `call-${n}` : null]
      : [null, null, null];
    add.run(
      role,
      `line ${n}`,
      n,
      tool ? 0 : 1,
      tool ? 1 : 0,
      ...(slot as [Buffer, number, string]),
    );
  }
  db.exec("COMMIT");
  db.close();
  const [chat] = readHermesChats(dir, { home: dir, agent: "main" }, []);
  return { path, chat: chat! };
}

const LINES = Array.from({ length: COUNT }, (_, n) => `line ${n}`);

async function allOf(messages: AsyncIterable<OpenClawMessage>): Promise<OpenClawMessage[]> {
  const out: OpenClawMessage[] = [];
  for await (const message of messages) out.push(message);
  return out;
}

/** Runs `sql` on the database as Hermes would, while the chat is being read. */
function hermesWrites(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
}

/** A newer copy of row `id` that Hermes shows in its place, as when it shortens a chat. */
const newerCopy = (id: number) =>
  `INSERT INTO messages (session_id, role, content, timestamp, display_identity, display_order)
     SELECT session_id, role, content, timestamp, display_identity, display_order FROM messages WHERE id = ${id};
   UPDATE messages SET active = 0, compacted = 1 WHERE id = ${id}`;

/** Takes back the newest copy of row `id`; its older copy stays shown. */
const takeBackNewest = (id: number) =>
  `UPDATE messages SET active = 0 WHERE id = (SELECT MAX(id) FROM messages WHERE content = (SELECT content FROM messages WHERE id = ${id}))`;

afterEach(() => vi.restoreAllMocks());

describe("a long Hermes chat", () => {
  it.each([
    ["", false],
    [" that Hermes shortened, with tool results", true],
  ])("#6094: one%s is put in order once, not again for each page", async (_, compacted) => {
    const { path, chat } = longChat(compacted);
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const read = await allOf(chat.messages());
    const orders = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes(" OVER "));
    prepare.mockRestore();
    expect(read.map(({ text }) => text)).toEqual(LINES);
    expect(read.map(({ source }) => source.seq)).toEqual(LINES.map((_line, n) => n + 1));
    expect(chat.skipped).toEqual([]);
    expect(orders).toHaveLength(1);

    // Nor does putting it in order go through the chat again for each of its messages.
    const db = new DatabaseSync(path, { readOnly: true });
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${orders[0]}`).all({ $chat: "s-long" });
    db.close();
    const steps = plan.map(({ detail }) => String(detail));
    expect(steps.filter((step) => /CORRELATED|SCAN originals/u.test(step))).toEqual([]);
  });

  it("#6094: what Hermes writes while it is read comes the next time, and what it takes back meanwhile doesn't come", async () => {
    const { path, chat } = longChat();
    const read: string[] = [];
    for await (const { text } of chat.messages()) {
      if (read.push(text) !== 1) continue;
      // The first page is out: one more message is written, and two of a later page are taken back.
      hermesWrites(
        path,
        `INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-long', 'user', 'new', ${COUNT});
         UPDATE messages SET active = 0 WHERE content IN ('line 500', 'line 501')`,
      );
    }
    const left = LINES.filter((line) => !["line 500", "line 501"].includes(line));
    expect(read).toEqual(left);
    expect(chat.skipped).toMatchObject([{ what: "2 messages", why: "not shown in Hermes" }]);

    const again = await allOf(chat.messages());
    expect(again.map(({ text }) => text)).toEqual([...left, "new"]);
    // Each keeps the number an import knows it by.
    expect(again.at(-1)?.source.seq).toBe(COUNT + 1);
    expect(again[500]?.source.seq).toBe(503);
  });

  it.each([
    ["with no slots", false],
    ["with slots", true],
  ])(
    "#6094: %s, a message keeps its place and its number once Hermes shows a newer copy of it",
    async (_, slotted) => {
      const { path, chat } = longChat(slotted);
      const before = await allOf(chat.messages());
      hermesWrites(path, newerCopy(301));
      const after = await allOf(chat.messages());
      expect(after.map(({ text, source }) => [text, source.seq])).toEqual(
        before.map(({ text, source }) => [text, source.seq]),
      );
      expect(after[300]?.source.seq).toBe(301);
    },
  );

  it("#6249: a chat Hermes changes while it is read says so for what comes the next time", async () => {
    const { path, chat } = longChat();
    hermesWrites(path, newerCopy(301));
    const read: string[] = [];
    for await (const { text } of chat.messages()) {
      if (read.push(text) !== 1) continue;
      // Hermes takes back the copy of line 300 it shows, and lines 500 and 501 for good.
      hermesWrites(
        path,
        `${takeBackNewest(301)};
         UPDATE messages SET active = 0 WHERE content IN ('line 500', 'line 501')`,
      );
    }
    expect(read).toEqual(
      LINES.filter((line) => !["line 300", "line 500", "line 501"].includes(line)),
    );
    const where = `${path} (s-long)`;
    expect(chat.skipped).toEqual([
      // The older copy of line 300, and lines 500 and 501.
      { what: "3 messages", where, why: "not shown in Hermes" },
      {
        what: "1 message",
        where,
        why: "changed in Hermes while the chat was read",
        left: "messagesNotReadYet",
        count: 1,
      },
    ]);
  });

  it.each([
    ["with no slots", false],
    ["with slots", true],
  ])(
    "#6249: %s, a message whose shown copy Hermes takes back while it is read, with an older copy left, is counted as left out",
    async (_, slotted) => {
      const { path, chat } = longChat(slotted);
      hermesWrites(path, newerCopy(301));
      let first = true;
      for await (const _message of chat.messages()) {
        if (!first) continue;
        first = false;
        hermesWrites(path, takeBackNewest(301));
      }
      expect(chat.skipped.filter((entry) => entry.left)).toMatchObject([
        { what: "1 message", left: "messagesNotReadYet", count: 1 },
      ]);
      // The next import brings it, under the number it is known by.
      const again = await allOf(chat.messages());
      expect(again[300]).toMatchObject({ text: "line 300", source: { seq: 301 } });
    },
  );
});
