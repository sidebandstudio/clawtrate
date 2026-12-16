// A made-up OpenClaw home in a temporary folder: two bots, their files and skills, schedules of
// every kind, a bot database with plain, compressed and archived messages, and decoys that must
// never come over.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { tempDir } from "../../../test/temp-dir.ts";
import { AGENT_TABLES, STATE_TABLES } from "./openclaw-tables.ts";

/** Written into every decoy; it must appear nowhere in what the reader returns. */
export const DECOY = "decoy-7f3a";

export type MadeHome = {
  root: string;
  dir: string;
  mainWorkspace: string;
  researchWorkspace: string;
};

export function write(path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** libuv's UV_FS_O_EXLOCK, which Node does not name: on Windows, an open that shares nothing. */
const NO_SHARING = 0x10000000;

/**
 * On Windows, opens `path`, a file or a folder, sharing nothing, as another program can. Until the
 * returned function closes it, another open of the file fails (EBUSY) and the folder can't be
 * listed. Calling it again does nothing.
 */
export function holdAlone(path: string): () => void {
  let fd: number | undefined = openSync(path, constants.O_RDONLY | NO_SHARING);
  return () => {
    if (fd !== undefined) closeSync(fd);
    fd = undefined;
  };
}

/** Every item of `items`, read to the end. */
export async function all<T>(items: AsyncIterable<T> | Iterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** Every entry under `dir` with its kind and, for a file, its bytes' hash; a link with its target. */
export function treeHash(dir: string): string[] {
  const out: string[] = [];
  const walk = (path: string) => {
    for (const name of readdirSync(path).sort()) {
      const each = join(path, name);
      const stat = lstatSync(each);
      if (stat.isSymbolicLink()) out.push(`${each} -> ${readlinkSync(each)}`);
      else if (stat.isDirectory()) {
        out.push(`${each}/`);
        walk(each);
      } else out.push(`${each} ${createHash("sha256").update(readFileSync(each)).digest("hex")}`);
    }
  };
  walk(dir);
  return out;
}

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

export function makeHome(): MadeHome {
  const root = tempDir("oc-home-");
  const dir = join(root, "openclaw");
  const mainWorkspace = join(dir, "workspace");
  const researchWorkspace = join(root, "research");
  write(
    join(dir, "openclaw.json"),
    JSON.stringify({
      meta: { lastTouchedVersion: "2026.11.13" },
      gateway: { auth: { token: `${DECOY}-gateway-token` } },
      models: { providers: { example: { apiKey: `${DECOY}-api-key` } } },
      agents: {
        entries: {
          main: {
            default: true,
            identity: { name: "Pebble", emoji: "🪨", avatar: "avatars/pebble.png" },
          },
          research: {
            name: "Research helper",
            workspace: researchWorkspace,
            identity: { avatar: "https://example.com/scout.png" },
            model: "openai/gpt-5.5",
          },
        },
      },
    }),
  );

  for (const name of [
    "AGENTS.md",
    "SOUL.md",
    "USER.md",
    "MEMORY.md",
    "BOOT.md",
    "HEARTBEAT.md",
    "DREAMS.md",
  ]) {
    write(join(mainWorkspace, name), `# ${name}\n`);
  }
  write(
    join(mainWorkspace, "IDENTITY.md"),
    "# IDENTITY.md\n\n- **Name:** Rocky\n- **Creature:**\n",
  );
  write(join(mainWorkspace, "avatars/pebble.png"), new Uint8Array([137, 80, 78, 71]));
  write(join(mainWorkspace, "memory/2026-11-30.md"), "Watered the garden.\n");
  write(join(mainWorkspace, "memory/projects/garden.md"), "Tomatoes.\n");
  write(join(mainWorkspace, "memory/.dreams/night.md"), "A dream.\n");
  write(join(mainWorkspace, "memory/photo.jpg"), new Uint8Array([255, 216]));
  write(join(mainWorkspace, "skills/brew/SKILL.md"), skill("brew", "Makes coffee"));
  write(
    join(mainWorkspace, ".agents/skills/notes/SKILL.md"),
    "---\nname: notes\ndescription: >\n  Keeps notes\n  tidy\n---\n",
  );
  write(join(dir, "skills/brew/SKILL.md"), skill("brew", "Makes tea"));
  write(join(dir, "skills/weather/SKILL.md"), skill("weather", "Says if it rains"));

  write(join(researchWorkspace, "AGENTS.md"), "# Research\n");
  write(join(researchWorkspace, "IDENTITY.md"), "- **Name:** Scout\n- **Emoji:** 🔭\n");

  // Decoys: sign-ins and keys, and links out of the workspace.
  write(join(dir, "credentials/whatsapp/creds.json"), JSON.stringify({ token: DECOY }));
  write(join(dir, ".env"), `OPENAI_API_KEY=${DECOY}\n`);
  write(join(dir, "agents/main/agent/codex-home/auth.json"), JSON.stringify({ key: DECOY }));
  write(join(root, "outside/secret.md"), `${DECOY} outside the workspace\n`);
  symlinkSync(join(root, "outside/secret.md"), join(mainWorkspace, "secret.md"));
  symlinkSync(join(root, "outside/secret.md"), join(mainWorkspace, "memory/linked.md"));

  makeStateDatabase(join(dir, "state/openclaw.sqlite"));
  makeAgentDatabase(join(dir, "agents/main/agent/openclaw-agent.sqlite"));
  return { root, dir, mainWorkspace, researchWorkspace };
}

/** A new database at `path` with `tables`, at `version`, in OpenClaw's journal mode. */
export function database(path: string, tables: string, version: number): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  db.exec(`PRAGMA journal_mode = WAL; ${tables} PRAGMA user_version = ${version};`);
  db.prepare("INSERT INTO schema_meta VALUES ('primary', ?, ?, NULL, '2026.11.13', 1, 1)").run(
    tables === STATE_TABLES ? "state" : "agent",
    version,
  );
  return db;
}

export function makeStateDatabase(path: string, version = 42): void {
  const db = database(path, STATE_TABLES, version);
  db.exec("BEGIN");
  db.prepare(
    "INSERT INTO config_machine_state VALUES ('cron.defaultStoreKey', '\"default\"', 1)",
  ).run();
  const job = db.prepare(
    `INSERT INTO cron_jobs (store_key, job_id, owner_agent_id, name, enabled, agent_id, payload_kind, job_json, sort_order, updated_at)
     VALUES ('default', ?, ?, ?, 1, ?, ?, ?, ?, 1)`,
  );
  const turn = (message: string) => ({ kind: "agentTurn", message });
  const jobs: [string, string, unknown, { kind: string; [field: string]: unknown }][] = [
    ["j-at", "Presents", { kind: "at", at: "2026-12-24T09:00:00Z" }, turn("Wrap the presents")],
    [
      "j-every",
      "Inbox",
      { kind: "every", everyMs: 3_600_000, anchorMs: 0 },
      turn("Check the inbox"),
    ],
    [
      "j-cron",
      "Brief",
      { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
      turn("Morning brief"),
    ],
    [
      "j-system",
      "Nudge",
      { kind: "every", everyMs: 60_000 },
      { kind: "systemEvent", text: "nudge" },
    ],
    [
      "j-command",
      "Backup",
      { kind: "cron", expr: "0 3 * * *" },
      { kind: "command", argv: ["backup"] },
    ],
    ["j-script", "Tidy", { kind: "cron", expr: "0 4 * * *" }, { kind: "script", script: "tidy()" }],
    ["j-event", "On mail", { kind: "event", source: "gmail" }, turn("Read the mail")],
    ["j-stream", "Tail", { kind: "stream", command: ["tail", "-f", "log"] }, turn("Watch the log")],
  ];
  jobs.forEach(([id, name, schedule, payload], index) => {
    const agent = id === "j-every" ? "research" : "main";
    job.run(
      id,
      agent,
      name,
      agent,
      payload.kind,
      JSON.stringify({ id, name, schedule, payload }),
      index,
    );
  });
  db.exec("COMMIT");
  db.close();
}

const NAVIGATION_KEYS = ["type", "id", "parentId", "targetId", "appendParentId", "appendMode"];

/** OpenClaw's `navigation_json` for an event whose body is compressed or archived. */
const navigation = (event: Record<string, unknown>) =>
  JSON.stringify({
    version: 1,
    report: { kind: "canonical" },
    navigation: Object.fromEntries(
      NAVIGATION_KEYS.filter((key) => key in event).map((key) => [key, event[key]]),
    ),
    reset: {},
    model: {},
    modelBytes: 0,
    modelWithoutCheckpointBytes: 0,
    withoutCustomDataBytes: 0,
  });

export type Row = {
  seq: number;
  event: Record<string, unknown>;
  compressed?: boolean;
  cold?: boolean;
};

/** A message event; without a `parentId`, `writeEvents` links it to the event before it. */
export const message = (id: string, role: string, content: unknown, extra: object = {}) => ({
  type: "message",
  id,
  timestamp: `2026-11-30T10:00:0${id.slice(-1)}.000Z`,
  message: { role, content, ...extra },
});

/** Each row's event as written: linked to the event before it when it names no parent. */
function linked(rows: Row[]): (Row & { json: string })[] {
  let last: string | null = null;
  return rows.map((row) => {
    const body = row.event;
    const event =
      body.type === "session" || "parentId" in body ? body : { ...body, parentId: last };
    if (typeof body.id === "string" && body.type !== "session") last = body.id;
    return { ...row, event, json: JSON.stringify(event) };
  });
}

export function writeEvents(db: DatabaseSync, session: string, rows: Row[]): void {
  const insert = db.prepare(
    `INSERT INTO transcript_events (session_id, seq, event_json, created_at, event_zstd, event_utf8_bytes, navigation_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { seq, event, json, compressed, cold } of linked(rows)) {
    const packed = compressed || cold;
    insert.run(
      session,
      seq,
      packed ? null : json,
      1000 + seq,
      compressed ? zstdCompressSync(Buffer.from(json)) : null,
      packed ? Buffer.byteLength(json) : null,
      packed ? navigation(event) : null,
    );
  }
}

/** One archive file's bytes: a header naming the window, then its events, compressed. */
export function archiveBytes(session: string, rows: { seq: number; json: string }[]): Buffer {
  const lines = [
    { kind: "header", version: 1, sessionId: session, generation: "g1" },
    ...rows.map(({ seq, json }) => ({
      kind: "event",
      row: { seq, event_json: json, created_at: 1000 + seq },
    })),
  ].map((line) => `${JSON.stringify(line)}\n`);
  return zstdCompressSync(Buffer.from(lines.join("")));
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Writes the cold rows of `rows` (the list given to `writeEvents`) to the window's archive beside
 * the database at `path`, as OpenClaw does: one file, or one per chunk of `chunkSize` rows, with
 * the archive's and chunks' rows. Without `navigation`, the archived rows are then taken out of
 * `transcript_events`, as in a home Doctor has not yet backfilled. Returns each file's path.
 */
export function writeArchive(
  db: DatabaseSync,
  path: string,
  session: string,
  rows: Row[],
  { chunkSize = Infinity, navigation = true }: { chunkSize?: number; navigation?: boolean } = {},
): string[] {
  const cold = linked(rows).filter((row) => row.cold);
  if (cold.length === 0) return [];
  const chunks: (typeof cold)[] = [];
  for (let start = 0; start < cold.length; start += chunkSize)
    chunks.push(cold.slice(start, start + chunkSize));
  const dir = join(dirname(dirname(path)), "sessions", "cold");
  const raw = (chunk: typeof cold) =>
    chunk.reduce((sum, row) => sum + Buffer.byteLength(row.json), 0) + chunk.length - 1;
  const parts = chunks.map((chunk, index) => {
    const bytes = archiveBytes(session, chunk);
    const hash = sha256(bytes);
    write(join(dir, `${hash}.jsonl.zst`), bytes);
    return {
      index,
      name: `${hash}.jsonl.zst`,
      hash,
      firstSeq: chunk[0]?.seq ?? 0,
      lastSeq: chunk.at(-1)?.seq ?? 0,
      events: chunk.length,
      raw: raw(chunk),
      bytes: bytes.length,
    };
  });
  // OpenClaw's hashSessionColdChunks, in its field order.
  const manifest = sha256(
    Buffer.from(
      JSON.stringify(
        parts.map((part) => [
          part.index,
          part.name,
          part.hash,
          part.firstSeq,
          part.lastSeq,
          part.events,
          part.raw,
          part.bytes,
        ]),
      ),
    ),
  );
  const whole = parts.length === 1 ? (parts[0]?.hash ?? "") : manifest;
  db.prepare(
    `INSERT INTO session_transcript_cold_archives (session_id, generation, archive_name, archive_sha256,
       event_count, raw_bytes, archive_bytes, last_seq, archived_at, storage)
     VALUES (?, 'g1', ?, ?, ?, ?, ?, ?, 1, 'file')`,
  ).run(
    session,
    `${whole}.jsonl.zst`,
    whole,
    cold.length,
    parts.reduce((sum, part) => sum + part.raw, parts.length - 1),
    parts.reduce((sum, part) => sum + part.bytes, 0),
    cold.at(-1)?.seq ?? 0,
  );
  if (parts.length > 1)
    for (const part of parts)
      db.prepare(
        `INSERT INTO session_transcript_cold_archive_chunks (session_id, chunk_index, archive_name,
           archive_sha256, first_seq, last_seq, event_count, raw_bytes, archive_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        session,
        part.index,
        part.name,
        part.hash,
        part.firstSeq,
        part.lastSeq,
        part.events,
        part.raw,
        part.bytes,
      );
  if (!navigation)
    db.prepare(
      "DELETE FROM transcript_events WHERE session_id = ? AND event_json IS NULL AND event_zstd IS NULL",
    ).run(session);
  return parts.map((part) => join(dir, part.name));
}

/** Makes a chunked archive's row match its chunk rows again, by OpenClaw's hash of the list. */
export function rehashChunks(db: DatabaseSync, session: string): void {
  const rows = db
    .prepare(
      "SELECT * FROM session_transcript_cold_archive_chunks WHERE session_id = ? ORDER BY chunk_index",
    )
    .all(session);
  const manifest = sha256(
    Buffer.from(
      JSON.stringify(
        rows.map((row) => [
          row.chunk_index,
          row.archive_name,
          row.archive_sha256,
          row.first_seq,
          row.last_seq,
          row.event_count,
          row.raw_bytes,
          row.archive_bytes,
        ]),
      ),
    ),
  );
  db.prepare(
    "UPDATE session_transcript_cold_archives SET archive_name = ?, archive_sha256 = ?, archive_bytes = ? WHERE session_id = ?",
  ).run(
    `${manifest}.jsonl.zst`,
    manifest,
    rows.reduce((sum, row) => sum + Number(row.archive_bytes), 0),
    session,
  );
}

/**
 * Puts `bytes` in place of archive file `file` of window `session`, under the name, hash and size
 * they have, with its archive's rows changed to match, as if OpenClaw had written them.
 */
export function replacePart(
  path: string,
  session: string,
  file: string,
  bytes: Uint8Array,
): string {
  const old = basename(file);
  const hash = sha256(bytes);
  const name = `${hash}.jsonl.zst`;
  rmSync(file);
  const replaced = join(dirname(file), name);
  write(replaced, bytes);
  const db = new DatabaseSync(path);
  const chunks = db
    .prepare(
      "SELECT * FROM session_transcript_cold_archive_chunks WHERE session_id = ? ORDER BY chunk_index",
    )
    .all(session);
  if (chunks.length === 0) {
    db.prepare(
      "UPDATE session_transcript_cold_archives SET archive_name = ?, archive_sha256 = ?, archive_bytes = ? WHERE session_id = ?",
    ).run(name, hash, bytes.length, session);
  } else {
    db.prepare(
      "UPDATE session_transcript_cold_archive_chunks SET archive_name = ?, archive_sha256 = ?, archive_bytes = ? WHERE archive_name = ?",
    ).run(name, hash, bytes.length, old);
    rehashChunks(db, session);
  }
  db.close();
  return replaced;
}

/** A chat `key` whose windows are written in order; the last is the current one. */
export function writeChat(
  db: DatabaseSync,
  key: string,
  entry: object,
  windows: { id: string; rows: Row[] }[],
  at = 1,
): void {
  const current = windows.at(-1)?.id ?? key;
  db.prepare(
    "INSERT INTO session_nodes (session_key, current_session_id, entry_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run(key, current, JSON.stringify(entry), at, at + 4);
  windows.forEach(({ id, rows }, index) => {
    db.prepare(
      "INSERT INTO session_windows (session_id, session_key, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run(id, key, index === 0 ? "initial" : "reset", at + index * 2, at + index * 2 + 1);
    writeEvents(db, id, rows);
  });
}

export const agentDatabase = (path: string, version = 47) => database(path, AGENT_TABLES, version);

export function makeAgentDatabase(path: string, version = 47): void {
  const db = agentDatabase(path, version);
  db.exec("BEGIN");
  db.prepare("INSERT INTO auth_profile_store VALUES ('default', ?, 1)").run(
    JSON.stringify({ profiles: { anthropic: { key: `sk-ant-${DECOY}` } } }),
  );
  const header = {
    type: "session",
    version: 3,
    id: "s-a",
    timestamp: "2026-11-30T10:00:00.000Z",
    cwd: "/",
  };
  writeChat(db, "agent:main:main", { sessionId: "s-a", label: "Morning plans", updatedAt: 5 }, [
    {
      id: "s-a",
      rows: [
        { seq: 1, event: header },
        { seq: 2, event: message("m2", "user", "What's on today?") },
        {
          seq: 3,
          compressed: true,
          event: message("m3", "assistant", [
            { type: "thinking", thinking: "Look at the calendar." },
            { type: "text", text: "Two meetings." },
            { type: "toolCall", id: "call-1", name: "calendar", arguments: { day: "today" } },
          ]),
        },
        {
          seq: 4,
          event: message("m4", "toolResult", [{ type: "text", text: "10:00 standup" }], {
            toolCallId: "call-1",
            toolName: "calendar",
            isError: false,
          }),
        },
        {
          seq: 5,
          compressed: true,
          event: message("m5", "assistant", [
            { type: "text", text: "Standup at ten." },
            { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          ]),
        },
      ],
    },
  ]);
  const older: Row[] = [
    { seq: 1, cold: true, event: message("o1", "user", "Old hello") },
    { seq: 2, cold: true, event: message("o2", "assistant", "Archived reply") },
  ];
  writeChat(
    db,
    "agent:main:telegram:direct:42",
    { sessionId: "s-b2", displayName: "Telegram", updatedAt: 9 },
    [
      { id: "s-b1", rows: older },
      {
        id: "s-b2",
        rows: [
          { seq: 1, compressed: true, event: message("n1", "user", "New hello") },
          { seq: 2, event: message("n2", "assistant", [{ type: "text", text: "Hi again" }]) },
        ],
      },
    ],
    6,
  );
  writeArchive(db, path, "s-b1", older);
  db.exec("COMMIT");
  db.close();
}
