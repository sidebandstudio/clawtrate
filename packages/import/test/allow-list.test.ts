// What the reader must never open or repeat. Made-up homes under a temporary folder only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, type OpenClawHome } from "../src/index.ts";
import {
  agentDatabase,
  all,
  holdAlone,
  message,
  treeHash,
  write,
  writeArchive,
  writeChat,
} from "./make-home.ts";

const F = (n: number) => `FAKE-PLACEHOLDER-${n}`;
const SESSIONS = "agents/main/sessions";
const DB = "agents/main/agent/openclaw-agent.sqlite";

/** A transcript file: its header, then each event a line; a string is written as it is. */
const transcript = (id: string, events: (object | string)[]) =>
  [{ type: "session", version: 3, id, timestamp: "2026-11-30T10:00:00.000Z", cwd: "/" }, ...events]
    .map((line) => (typeof line === "string" ? line : JSON.stringify(line)))
    .join("\n") + "\n";

async function everything(home: OpenClawHome): Promise<string> {
  const out: unknown[] = [home];
  for (const bot of home.bots)
    for (const chat of bot.chats) {
      out.push(await all(chat.messages()));
      out.push(chat.skipped);
    }
  return JSON.stringify(out);
}

function base(): string {
  const dir = tempDir("oc-allow-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  return dir;
}

/** A home whose chat has two archived messages in one file archive; returns the file's path. */
function coldHome(secretText = "archived hello"): { dir: string; file: string } {
  const dir = base();
  const db = agentDatabase(join(dir, DB));
  const rows = [
    { seq: 1, event: message("m1", "user", secretText), cold: true },
    { seq: 2, event: message("m2", "assistant", "archived reply"), cold: true },
    { seq: 3, event: message("m3", "user", "hot") },
  ];
  writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
  const [file] = writeArchive(db, join(dir, DB), "s-1", rows);
  db.close();
  return { dir, file: file as string };
}

describe("cold archive files", () => {
  it("cold folder linked to credentials/ is not followed", async () => {
    const { dir, file } = coldHome(F(8));
    mkdirSync(join(dir, "credentials"), { recursive: true });
    renameSync(join(dir, SESSIONS, "cold"), join(dir, "credentials/cold"));
    symlinkSync(join(dir, "credentials/cold"), join(dir, SESSIONS, "cold"));
    const home = readOpenClawHome(dir);
    expect(await everything(home)).not.toContain(F(8));
    expect(file).toBeTruthy();
  });

  it("archive file linked outside the home is not followed", async () => {
    const { dir, file } = coldHome(F(9));
    const outside = join(tempDir("oc-out-"), "a.zst");
    renameSync(file, outside);
    symlinkSync(outside, file);
    const home = readOpenClawHome(dir);
    const text = await everything(home);
    expect(text).not.toContain(F(9));
    expect(text).toContain("a link");
  });

  // A folder on Windows can't hold a FIFO; the next test is its own.
  it.skipIf(process.platform === "win32")(
    "a FIFO in place of an archive does not hang",
    async () => {
      const { dir, file } = coldHome();
      rmSync(file);
      execFileSync("mkfifo", [file]);
      const home = readOpenClawHome(dir);
      const text = await everything(home);
      expect(text).toContain("not a file");
    },
    5000,
  );

  it.runIf(process.platform === "win32")(
    "an archive another program holds open on Windows does not hang, and is not read",
    async () => {
      const { dir, file } = coldHome(F(11));
      const release = holdAlone(file);
      onTestFinished(release);
      const text = await everything(readOpenClawHome(dir));
      expect(text).not.toContain(F(11));
      expect(text).toContain("could not be read");
    },
    5000,
  );

  it("a hard link to a file outside the home is not read", async () => {
    const { dir, file } = coldHome(F(10));
    const outside = join(tempDir("oc-out-"), "a.zst");
    renameSync(file, outside);
    linkSync(outside, file);
    const text = await everything(readOpenClawHome(dir));
    expect(text).not.toContain(F(10));
    expect(text).toContain("a file with more than one name");
  });

  it("errors never repeat archive content: a bad line, a wrong hash", async () => {
    const { dir, file } = coldHome();
    const db = new DatabaseSync(join(dir, DB));
    const bad = zstdCompressSync(
      Buffer.from(
        `${JSON.stringify({ kind: "header", version: 1, sessionId: "s-1", generation: "g1" })}\n${F(12)} not json\n`,
      ),
    );
    const hash = createHash("sha256").update(bad).digest("hex");
    rmSync(file);
    writeFileSync(join(dir, SESSIONS, "cold", `${hash}.jsonl.zst`), bad);
    db.prepare(
      "UPDATE session_transcript_cold_archives SET archive_name = ?, archive_sha256 = ?, archive_bytes = ?",
    ).run(`${hash}.jsonl.zst`, hash, bad.length);
    db.close();
    const text = await everything(readOpenClawHome(dir));
    expect(text).not.toContain(F(12));

    const second = coldHome();
    const raw = second.file;
    writeFileSync(raw, `${F(13)}\n`);
    const text2 = await everything(readOpenClawHome(second.dir));
    expect(text2).not.toContain(F(13));
    expect(text2).toContain("does not match its hash");
  });

  it("a non-message line in an archive or a transcript is not returned", async () => {
    const dir = base();
    write(
      join(dir, SESSIONS, "sessions.json"),
      JSON.stringify({ "agent:main:x": { sessionId: "f-1" } }),
    );
    write(
      join(dir, SESSIONS, "f-1.jsonl"),
      transcript("f-1", [
        { type: "custom", id: "c1", parentId: null, data: F(14) },
        { ...message("m1", "user", "ok"), parentId: "c1", secret: F(15) },
        `${F(16)} not json`,
      ]),
    );
    const text = await everything(readOpenClawHome(dir));
    for (const n of [14, 15, 16]) expect(text, F(n)).not.toContain(F(n));
    expect(text).toContain('"ok"');
  });
});

describe("what the earlier version refused", () => {
  it("bot folders pointed at credentials/ or codex-home, and links for built folders", async () => {
    const dir = tempDir("oc-allow-");
    write(join(dir, "credentials/skills/k/SKILL.md"), `---\nname: k\ndescription: ${F(17)}\n---\n`);
    write(join(dir, "credentials/SOUL.md"), F(18));
    write(join(dir, "agents/main/agent/codex-home/AGENTS.md"), F(19));
    write(join(dir, "w/SOUL.md"), "ok");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({
        agents: {
          entries: {
            main: { default: true, workspace: join(dir, "w"), agentDir: join(dir, "credentials") },
            two: { workspace: join(dir, "credentials") },
            three: { workspace: join(dir, "agents/main/agent/codex-home") },
          },
        },
      }),
    );
    // agents/two/sessions built by the reader, as a link to credentials/.
    mkdirSync(join(dir, "agents/two"), { recursive: true });
    write(join(dir, "credentials/sessions.json"), JSON.stringify({ k: { sessionId: "c" } }));
    write(join(dir, "credentials/c.jsonl"), transcript("c", [message("c1", "user", F(20))]));
    symlinkSync(join(dir, "credentials"), join(dir, "agents/two/sessions"));
    const before = treeHash(dir);
    const text = await everything(readOpenClawHome(dir));
    for (const n of [17, 18, 19, 20]) expect(text, F(n)).not.toContain(F(n));
    expect(treeHash(dir)).toEqual(before);
  });
});

describe("a lookalike under a name the reader queries", () => {
  const tables = [
    "transcript_events",
    "session_transcript_cold_archives",
    "session_transcript_cold_archive_chunks",
  ];
  const capitalised = (name: string) =>
    name.replace(/(^|_)([a-z])/g, (_, gap: string, letter: string) => gap + letter.toUpperCase());

  /** A home with an archived chat, whose table `name` is replaced by `lookalike`. */
  async function readWith(name: string, lookalike: string, n: number) {
    // Two chunks, so the chunks table holds rows too.
    const dir = base();
    const db = agentDatabase(join(dir, DB));
    const rows = [1, 2, 3].map((seq) => ({
      seq,
      cold: seq < 3,
      event: message(`m${seq}`, "user", `line ${seq}`),
    }));
    writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
    writeArchive(db, join(dir, DB), "s-1", rows, { chunkSize: 1 });
    db.prepare("INSERT INTO auth_profile_store VALUES ('default', ?, 1)").run(F(n));
    db.exec(`DROP TABLE ${name}; ${lookalike}`);
    db.close();
    const home = readOpenClawHome(dir);
    return { home, text: await everything(home) };
  }

  it.each(tables)("is refused when it is a view under a capitalised name: %s", async (name) => {
    const { home, text } = await readWith(
      name,
      `CREATE VIEW ${capitalised(name)} AS SELECT store_json AS session_id, store_json AS seq,
         store_json AS event_json, store_json AS archive_name FROM auth_profile_store;`,
      21,
    );
    expect(text).not.toContain(F(21));
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", why: "a view or trigger where a table belongs" }),
    );
  });

  it.each(tables)("is refused when it is a virtual table under its own name: %s", async (name) => {
    const { home, text } = await readWith(
      name,
      `CREATE VIRTUAL TABLE ${name} USING fts5(session_id, seq, event_json, archive_name);
       INSERT INTO ${name} SELECT 's-1', 1, store_json, store_json FROM auth_profile_store;`,
      22,
    );
    expect(text).not.toContain(F(22));
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", why: "a view or trigger where a table belongs" }),
    );
  });
});
