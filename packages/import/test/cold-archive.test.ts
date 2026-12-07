import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { archiveEvents } from "../src/cold-archive.ts";
import { readOpenClawHome, type OpenClawChat } from "../src/index.ts";
import {
  agentDatabase,
  all,
  archiveBytes,
  message,
  treeHash,
  type Row,
  write,
  writeArchive,
  writeChat,
} from "./make-home.ts";

const DB = "agents/main/agent/openclaw-agent.sqlite";

/** A home whose one chat keeps `rows`, its cold ones in an archive of `chunkSize`-row files. */
function homeWithArchive(rows: Row[], chunkSize?: number) {
  const dir = tempDir("oc-cold-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  const db = agentDatabase(join(dir, DB));
  writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
  const files = writeArchive(db, join(dir, DB), "s-1", rows, chunkSize);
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

describe("a chat with an archived part", () => {
  it("comes back whole and in order, across pages and chunk files", async () => {
    // 450 archived rows in three files, more than two pages of the reader's.
    const { dir, files } = homeWithArchive(longChat(450), 200);
    expect(files).toHaveLength(3);
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual([...said(450), "still here", "and here"]);
    expect(chat.skipped).toEqual([]);
  });

  it("follows the path OpenClaw shows through archived rows, by their kept navigation", async () => {
    const { dir } = homeWithArchive([
      { seq: 1, cold: true, event: message("a1", "user", "Pick a colour") },
      { seq: 2, cold: true, event: message("a2", "assistant", "Blue") },
      { seq: 3, cold: true, event: { ...message("b2", "assistant", "Red"), parentId: "a1" } },
      { seq: 4, event: { type: "leaf", id: "l1", parentId: "b2", targetId: "a2" } },
      { seq: 5, event: { ...message("a3", "user", "Blue it is"), parentId: "l1" } },
    ]);
    const { chat, texts } = await readChat(dir);
    expect(texts).toEqual(["Pick a colour", "Blue", "Blue it is"]);
    expect(chat.skipped.map((each) => each.what)).toEqual(["1 message"]);
  });

  it("is decompressed as a stream: the first event arrives before the file has all been read", async () => {
    const bytes = archiveBytes(
      "s-1",
      // Text that does not compress, so the file is many times the stream's buffers.
      said(2000).map((text, index) => ({
        seq: index + 1,
        json: JSON.stringify(message(`c${index}`, "user", randomBytes(64).toString("hex"))),
      })),
    );
    let given = 0;
    const source = new Readable({
      read() {
        const piece = bytes.subarray(given, given + 64);
        given += piece.length;
        this.push(piece.length ? piece : null);
      },
    });
    const events = archiveEvents(source, { session: "s-1", generation: "g1" });
    const first = await events.next();
    expect(first.value?.[0]).toBe(1);
    expect(given).toBeLessThan(bytes.length);
    await events.return(undefined);
  });
});

describe("an archive file that can't be trusted", () => {
  /** Each fault spoils the first of two files and returns where the reader finds it. */
  const faults: [string, string, (dir: string, file: string) => string][] = [
    [
      "a wrong hash",
      "does not match its hash",
      (_, file) => {
        const bytes = readFileSync(file);
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
        writeFileSync(file, bytes);
        return file;
      },
    ],
    [
      "a missing file",
      "missing",
      (_, file) => {
        rmSync(file);
        return file;
      },
    ],
    [
      "a broken file",
      "could not be read",
      (dir, file) => {
        // Bytes that are not zstd, under the name, hash and size the database records.
        const garbage = Buffer.from("not zstd at all");
        const hash = createHash("sha256").update(garbage).digest("hex");
        const broken = join(dirname(file), `${hash}.jsonl.zst`);
        rmSync(file);
        write(broken, garbage);
        const db = new DatabaseSync(join(dir, DB));
        db.prepare(
          `UPDATE session_transcript_cold_archive_chunks
              SET archive_name = ?, archive_sha256 = ?, archive_bytes = ? WHERE chunk_index = 0`,
        ).run(`${hash}.jsonl.zst`, hash, garbage.length);
        db.close();
        return broken;
      },
    ],
  ];

  it.each(faults)(
    "is reported once with %s, and the rest still comes back",
    async (_, why, spoil) => {
      const { dir, files } = homeWithArchive(longChat(6), 3);
      const where = spoil(dir, files[0] as string);
      const { chat, texts } = await readChat(dir);
      expect(texts).toEqual(["line 4", "line 5", "line 6", "still here", "and here"]);
      expect(chat.skipped).toEqual([
        { what: "3 messages", where, why, left: "archivedMessages", count: 3 },
      ]);
    },
  );
});
