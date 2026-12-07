import { randomBytes } from "node:crypto";
import { linkSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { archiveEvents } from "../src/cold-archive.ts";
import { readOpenClawHome, summarize, type OpenClawChat } from "../src/index.ts";
import {
  agentDatabase,
  all,
  archiveBytes,
  message,
  rehashChunks,
  replacePart,
  treeHash,
  type Row,
  write,
  writeArchive,
  writeChat,
} from "./make-home.ts";

const DB = "agents/main/agent/openclaw-agent.sqlite";
const KEY = "agent:main:main";

type Shape = { chunkSize?: number; navigation?: boolean; noChunksTable?: boolean };

/** A home whose one chat keeps `rows`, its cold ones archived in the given shape. */
function homeWithArchive(rows: Row[], shape: Shape = {}) {
  const dir = tempDir("oc-cold-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  const db = agentDatabase(join(dir, DB));
  writeChat(db, KEY, { sessionId: "s-1" }, [{ id: "s-1", rows }]);
  const files = writeArchive(db, join(dir, DB), "s-1", rows, shape);
  // Agent schemas 20 to 36 have no chunks table.
  if (shape.noChunksTable) db.exec("DROP TABLE session_transcript_cold_archive_chunks");
  db.close();
  return { dir, files };
}

/** Reads the home's one chat and all its messages, and checks the home is as it was. */
async function readChat(dir: string): Promise<{ chat: OpenClawChat; texts: string[] }> {
  const before = treeHash(dir);
  const chat = readOpenClawHome(dir).bots[0]?.chats[0];
  if (!chat) throw new Error("no chat");
  const texts = (await all(chat.messages())).map((each) => each.text);
  expect(treeHash(dir)).toEqual(before);
  return { chat, texts };
}

const said = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) => `line ${from + index}`);

/** `count` archived messages from seq `from`, then two still in the database. */
function longChat(count: number, from = 1): Row[] {
  const rows: Row[] = said(count, from).map((text, index) => ({
    seq: from + index,
    cold: true,
    event: message(`c${from + index}`, index % 2 ? "assistant" : "user", text),
  }));
  const next = from + count;
  rows.push(
    { seq: next, event: message(`h${next}`, "user", "still here") },
    { seq: next + 1, compressed: true, event: message(`h${next + 1}`, "assistant", "and here") },
  );
  return rows;
}

const partWhere = (dir: string, part: number) =>
  `${join(dir, "agents/main/sessions/cold")} (${KEY}, part ${part})`;

/** The text of an archive file of window `s-1`: its header, then `lines`. */
const archiveText = (lines: string[], header: object = { version: 1 }) =>
  [
    JSON.stringify({ kind: "header", sessionId: "s-1", generation: "g1", ...header }),
    ...lines,
  ].join("\n") + "\n";

const eventLine = (seq: number, json: string) =>
  JSON.stringify({ kind: "event", row: { seq, event_json: json, created_at: 1000 + seq } });

describe("a chat with an archived part", () => {
  it.each([
    ["its rows kept in the database", { navigation: true }],
    ["no rows left in the database", { navigation: false }],
  ])(
    "comes back whole and in order across pages and chunk files, with %s",
    async (_, shape) => {
      // 450 archived rows in three files, more than two pages of the reader's.
      const { dir, files } = homeWithArchive(longChat(450), { chunkSize: 200, ...shape });
      expect(files).toHaveLength(3);
      const { chat, texts } = await readChat(dir);
      expect(texts).toEqual([...said(450), "still here", "and here"]);
      expect(chat.skipped).toEqual([]);
    },
  );

  it.each([
    ["kept", true],
    ["not kept", false],
  ])("comes back from a database with no chunks table, its rows %s", async (_, navigation) => {
    const { dir } = homeWithArchive(longChat(4), { navigation, noChunksTable: true });
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual([...said(4), "still here", "and here"]);
    expect(chat.skipped).toEqual([]);
  });

  it("comes back whole when its first window is only in the archive, with nothing left behind", async () => {
    const dir = tempDir("oc-cold-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const db = agentDatabase(join(dir, DB));
    const first: Row[] = [
      { seq: 1, cold: true, event: message("o1", "user", "Old hello") },
      { seq: 2, cold: true, event: message("o2", "assistant", "Old reply") },
    ];
    writeChat(db, KEY, { sessionId: "s-2" }, [
      { id: "s-1", rows: first },
      { id: "s-2", rows: [{ seq: 1, event: message("n1", "user", "New hello") }] },
    ]);
    writeArchive(db, join(dir, DB), "s-1", first, { navigation: false });
    db.close();
    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    expect((await all(chat?.messages() ?? [])).map((each) => each.text)).toEqual([
      "Old hello",
      "Old reply",
      "New hello",
    ]);
    expect(chat?.skipped).toEqual([]);
    expect(home.summary.each[0]?.left.archivedMessages).toBe(0);
  });

  it.each([
    ["kept", true],
    ["not kept", false],
  ])("follows the path OpenClaw shows through archived rows, their rows %s", async (_, navigation) => {
    const { dir } = homeWithArchive(
      [
        { seq: 1, cold: true, event: message("a1", "user", "Pick a colour") },
        { seq: 2, cold: true, event: message("a2", "assistant", "Blue") },
        { seq: 3, cold: true, event: { ...message("b2", "assistant", "Red"), parentId: "a1" } },
        { seq: 4, event: { type: "leaf", id: "l1", parentId: "b2", targetId: "a2" } },
        { seq: 5, event: { ...message("a3", "user", "Blue it is"), parentId: "l1" } },
      ],
      { navigation },
    );
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["Pick a colour", "Blue", "Blue it is"]);
    expect(chat.skipped.map((each) => each.what)).toEqual(["1 message"]);
  });

  it("is decompressed as a stream: the first event arrives before the file has all been read", async () => {
    const rows = said(2000).map((_, index) => ({
      seq: index + 1,
      // Text that does not compress, so the file is many times the stream's buffers.
      json: JSON.stringify(message(`c${index}`, "user", randomBytes(64).toString("hex"))),
    }));
    const bytes = archiveBytes("s-1", rows);
    let given = 0;
    const source = new Readable({
      read() {
        const piece = bytes.subarray(given, given + 64);
        given += piece.length;
        this.push(piece.length ? piece : null);
      },
    });
    const part = { firstSeq: 1, lastSeq: 2000, events: 2000, rawBytes: 0, chunked: false };
    const events = archiveEvents(source, { session: "s-1", generation: "g1" }, part);
    const first = await events.next();
    expect(first.value?.[0]).toBe(1);
    expect(given).toBeLessThan(bytes.length);
    await events.return(undefined);
  });
});

describe("an archive file that can't be trusted", () => {
  /** Each fault spoils the first of two files. */
  const faults: [string, string, (dir: string, file: string) => void][] = [
    [
      "a wrong hash",
      "does not match its hash",
      (_, file) => {
        const bytes = readFileSync(file);
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
        writeFileSync(file, bytes);
      },
    ],
    ["a missing file", "missing", (_, file) => rmSync(file)],
    [
      "a broken file",
      "could not be read",
      // Bytes that are not zstd, under the name, hash and size the database records.
      (dir, file) => replacePart(join(dir, DB), "s-1", file, Buffer.from("not zstd at all")),
    ],
    [
      "a hard link",
      "a file with more than one name",
      (_, file) => linkSync(file, join(tempDir("oc-elsewhere-"), "same.zst")),
    ],
  ];

  it.each(faults)(
    "is reported once with %s, and the rest still comes back",
    async (_, why, spoil) => {
      const { dir, files } = homeWithArchive(longChat(6), { chunkSize: 3 });
      spoil(dir, files[0] as string);
      const { chat, texts } = await readChat(dir);
      expect(texts).toEqual(["line 4", "line 5", "line 6", "still here", "and here"]);
      expect(chat.skipped).toEqual([
        { what: "3 messages", where: partWhere(dir, 1), why, left: "archivedMessages", count: 3 },
      ]);
    },
  );

  it("is known, and counted, before any message is read when it fails its hash", () => {
    const { dir, files } = homeWithArchive(longChat(6), { chunkSize: 3 });
    rmSync(files[1] as string);
    const home = readOpenClawHome(dir);
    expect(home.summary.each[0]?.left.archivedMessages).toBe(3);
  });

  it.each([
    ["with no header", archiveText([]).split("\n").slice(1).join("\n") + eventLine(1, "{}")],
    ["of a version the reader does not know", archiveText([], { version: 2 })],
    ["that is empty", ""],
    ["of another window", archiveText([], { sessionId: "s-9" })],
  ])("is refused when it is %s", async (_, text) => {
    const { dir, files } = homeWithArchive(longChat(3));
    replacePart(join(dir, DB), "s-1", files[0] as string, zstdCompressSync(Buffer.from(text)));
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["still here", "and here"]);
    expect(chat.skipped).toEqual([
      expect.objectContaining({ what: "3 messages", why: "does not match its hash", count: 3 }),
    ]);
  });

  it("reports an archived event that is not JSON, and brings the others", async () => {
    const { dir, files } = homeWithArchive(longChat(2));
    const lines = [
      eventLine(1, JSON.stringify({ ...message("c1", "user", "line 1"), parentId: null })),
      eventLine(2, "not json"),
    ];
    replacePart(join(dir, DB), "s-1", files[0] as string, zstdCompressSync(archiveText(lines)));
    const db = new DatabaseSync(join(dir, DB));
    const raw = [JSON.stringify({ ...message("c1", "user", "line 1"), parentId: null }), "not json"];
    db.prepare("UPDATE session_transcript_cold_archives SET raw_bytes = ?").run(
      raw.reduce((sum, each) => sum + Buffer.byteLength(each), 0) + raw.length - 1,
    );
    db.close();
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["line 1", "still here", "and here"]);
    expect(chat.skipped).toContainEqual({
      what: "message",
      where: `${join(dir, DB)} (${KEY}) #2`,
      why: "could not be read",
    });
  });

  it("counts as missing only what it did not return, and no message off the path", async () => {
    // Part 2 holds 50 rows, one of them on a branch OpenClaw no longer shows; it goes bad
    // after the first page has come back.
    const rows = longChat(300);
    const branch = rows.find((row) => row.seq === 260);
    if (branch) branch.event = { ...message("b260", "user", "a branch"), parentId: "c258" };
    const next = rows.find((row) => row.seq === 261);
    if (next) next.event = { ...next.event, parentId: "c259" };
    const { dir, files } = homeWithArchive(rows, { chunkSize: 250 });
    const chat = readOpenClawHome(dir).bots[0]?.chats[0];
    if (!chat) throw new Error("no chat");
    const reading = chat.messages();
    const first = await reading.next();
    writeFileSync(files[1] as string, Buffer.alloc(readFileSync(files[1] as string).length));
    const texts = [first.value?.text, ...(await all(reading)).map((each) => each.text)];
    expect(texts).toEqual([...said(250), "still here", "and here"]);
    expect(chat.skipped).toEqual([
      expect.objectContaining({ what: "1 message", why: "on a branch OpenClaw no longer shows" }),
      {
        what: "49 messages",
        where: partWhere(dir, 2),
        why: "does not match its hash",
        left: "archivedMessages",
        count: 49,
      },
    ]);
  });
});

describe("an archive's chunk list", () => {
  /** A chat of six archived rows in two chunks, with `change` made to its rows. */
  async function changed(change: (db: DatabaseSync) => void) {
    const { dir } = homeWithArchive(longChat(6), { chunkSize: 3 });
    const db = new DatabaseSync(join(dir, DB));
    change(db);
    db.close();
    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    return { dir, home, chat, texts: (await all(chat?.messages() ?? [])).map((m) => m.text) };
  }

  it("missing a chunk is refused when the home is read, and counted", async () => {
    const { dir, home, chat, texts } = await changed((db) =>
      db.exec("DELETE FROM session_transcript_cold_archive_chunks WHERE chunk_index = 1"),
    );
    expect(home.summary.each[0]?.left.archivedMessages).toBe(6);
    expect(chat?.skipped).toEqual([
      {
        what: "6 messages",
        where: `${join(dir, DB)} (${KEY})`,
        why: "does not match its hash",
        left: "archivedMessages",
        count: 6,
      },
    ]);
    expect(texts).toEqual(["still here", "and here"]);
  });

  it("with overlapping chunks is refused, even when its hash is made to match", async () => {
    const { home, texts } = await changed((db) => {
      db.exec("UPDATE session_transcript_cold_archive_chunks SET first_seq = 3 WHERE chunk_index = 1");
      rehashChunks(db, "s-1");
    });
    expect(home.summary.each[0]?.left.archivedMessages).toBe(6);
    expect(texts).toEqual(["still here", "and here"]);
  });

  it("pointing at another window's file is refused when it is read", async () => {
    const dir = tempDir("oc-cold-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const db = agentDatabase(join(dir, DB));
    const rows = (id: string): Row[] => [
      { seq: 1, cold: true, event: message(`${id}1`, "user", `${id} archived`) },
    ];
    writeChat(db, KEY, { sessionId: "s-2" }, [
      { id: "s-1", rows: rows("a") },
      { id: "s-2", rows: rows("b") },
    ]);
    writeArchive(db, join(dir, DB), "s-1", rows("a"));
    writeArchive(db, join(dir, DB), "s-2", rows("b"));
    // Window s-1's row names s-2's file.
    db.exec(`UPDATE session_transcript_cold_archives SET archive_name = 'x', archive_sha256 = 'x'
      WHERE session_id = 's-1';
      UPDATE session_transcript_cold_archives
         SET (archive_name, archive_sha256, archive_bytes, raw_bytes) =
             (SELECT archive_name, archive_sha256, archive_bytes, raw_bytes
                FROM session_transcript_cold_archives WHERE session_id = 's-2')
       WHERE session_id = 's-1';`);
    db.close();
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["b archived"]);
    expect(chat.skipped).toEqual([expect.objectContaining({ why: "does not match its hash" })]);
  });

  it("names its files by their place, never by a name taken from a row", async () => {
    for (const name of ["../../../credentials/x.jsonl.zst", "/etc/x.jsonl.zst", "notahash.jsonl.zst"]) {
      const { dir } = homeWithArchive(longChat(2));
      const db = new DatabaseSync(join(dir, DB));
      // The real schema forbids these names; a crafted one without its checks.
      db.exec(`CREATE TABLE t AS SELECT * FROM session_transcript_cold_archives;
        DROP TABLE session_transcript_cold_archives; ALTER TABLE t RENAME TO session_transcript_cold_archives;`);
      db.prepare("UPDATE session_transcript_cold_archives SET archive_name = ?").run(name);
      db.close();
      const home = readOpenClawHome(dir);
      const text = JSON.stringify([home, await all(home.bots[0]?.chats[0]?.messages() ?? [])]);
      expect(text, name).toContain("does not match its hash");
      expect(text, name).not.toContain("x.jsonl.zst");
      expect(text, name).not.toContain("notahash");
    }
  });
});

describe("the bounds on what one archive may make the reader hold", () => {
  it("closes each file it checks before the home read returns", () => {
    const { dir } = homeWithArchive(longChat(300), { chunkSize: 1 });
    const open = () => readdirSync("/dev/fd").length;
    const before = open();
    const home = readOpenClawHome(dir);
    expect(open() - before).toBeLessThan(5);
    expect(home.bots[0]?.chats[0]?.skipped).toEqual([]);
  });

  it("ends a part with a line longer than its limit, fast, and brings the rest", async () => {
    const { dir, files } = homeWithArchive(longChat(2));
    // A few hundred bytes that decompress to 20 MiB with no line end.
    const text = `${archiveText([])}${"x".repeat(20 * 1024 * 1024)}`;
    replacePart(join(dir, DB), "s-1", files[0] as string, zstdCompressSync(Buffer.from(text)));
    const started = Date.now();
    const { chat, texts } = await readChat(dir);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(texts).toEqual(["still here", "and here"]);
    expect(chat.skipped).toEqual([
      expect.objectContaining({ why: "a line over the reader's length limit", count: 2 }),
    ]);
  });

  it("ends a part past its decompressed size limit", async () => {
    const { dir, files } = homeWithArchive(longChat(2));
    const text = `${archiveText([])}${"\n".repeat(65 * 1024 * 1024)}`;
    replacePart(join(dir, DB), "s-1", files[0] as string, zstdCompressSync(Buffer.from(text)));
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["still here", "and here"]);
    expect(chat.skipped).toEqual([
      expect.objectContaining({ why: "over the reader's size limit", count: 2 }),
    ]);
  });

  it("leaves a compressed row past its limit, and brings the others", async () => {
    const big = message("h2", "user", "y".repeat(5 * 1024 * 1024));
    const { dir } = homeWithArchive([
      { seq: 1, event: message("h1", "user", "small") },
      { seq: 2, compressed: true, event: big },
      { seq: 3, event: { ...message("h3", "user", "after"), parentId: "h1" } },
    ]);
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["small", "after"]);
    expect(chat.skipped).toContainEqual(
      expect.objectContaining({ what: "message", why: "over the reader's size limit" }),
    );
  });
});

describe("the summary of a chat read later", () => {
  it("counts what was found only while reading its messages", async () => {
    const { dir, files } = homeWithArchive(longChat(6), { chunkSize: 3 });
    replacePart(join(dir, DB), "s-1", files[0] as string, Buffer.from("not zstd at all"));
    const home = readOpenClawHome(dir);
    expect(home.summary.each[0]?.left.archivedMessages).toBe(0);
    await all(home.bots[0]?.chats[0]?.messages() ?? []);
    expect(summarize(home).each[0]?.left.archivedMessages).toBe(3);
  });
});

describe("an archive folder", () => {
  it("of another bot is never read for this one", async () => {
    const { dir, files } = homeWithArchive(longChat(2));
    const file = files[0] as string;
    const other = join(dir, "agents/research/sessions/cold");
    write(join(other, "keep"), "");
    renameSync(file, join(other, file.split("/").at(-1) as string));
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["still here", "and here"]);
    expect(chat.skipped).toEqual([expect.objectContaining({ why: "missing", count: 2 })]);
  });
});
