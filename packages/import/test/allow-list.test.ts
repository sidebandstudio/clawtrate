// What the reader must never open or repeat. Made-up homes under a temporary folder only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, type OpenClawHome } from "../src/index.ts";
import {
  agentDatabase,
  all,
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

  it("a FIFO in place of an archive does not hang", async () => {
    const { dir, file } = coldHome();
    rmSync(file);
    execFileSync("mkfifo", [file]);
    const home = readOpenClawHome(dir);
    const text = await everything(home);
    expect(text).toContain("not a file");
  }, 5000);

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
