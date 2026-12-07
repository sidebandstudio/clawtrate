// A made-up OpenClaw home in a temporary folder: two bots, their files and skills, schedules of
// every kind, a bot database with plain and compressed messages, and decoys that must never come over.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
            model: `${DECOY}-model`,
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
  db.close();
}

const NAVIGATION = JSON.stringify({
  version: 1,
  report: { kind: "canonical" },
  navigation: {},
  reset: {},
  model: {},
  modelBytes: 0,
  modelWithoutCheckpointBytes: 0,
  withoutCustomDataBytes: 0,
});

type Row = { seq: number; event: unknown; compressed?: boolean; cold?: boolean };

const message = (id: string, role: string, content: unknown, extra: object = {}) => ({
  type: "message",
  id,
  parentId: null,
  timestamp: `2026-11-30T10:00:0${id.slice(-1)}.000Z`,
  message: { role, content, ...extra },
});

export function makeAgentDatabase(path: string, version = 47): void {
  const db = database(path, AGENT_TABLES, version);
  db.prepare("INSERT INTO auth_profile_store VALUES ('default', ?, 1)").run(
    JSON.stringify({ profiles: { anthropic: { key: `sk-ant-${DECOY}` } } }),
  );
  const node = db.prepare(
    "INSERT INTO session_nodes (session_key, current_session_id, entry_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const window = db.prepare(
    "INSERT INTO session_windows (session_id, session_key, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const event = db.prepare(
    `INSERT INTO transcript_events (session_id, seq, event_json, created_at, event_zstd, event_utf8_bytes, navigation_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const events = (session: string, rows: Row[]) => {
    for (const { seq, event: body, compressed, cold } of rows) {
      const json = JSON.stringify(body);
      const packed = compressed || cold;
      event.run(
        session,
        seq,
        packed ? null : json,
        1000 + seq,
        compressed ? zstdCompressSync(Buffer.from(json)) : null,
        packed ? Buffer.byteLength(json) : null,
        packed ? NAVIGATION : null,
      );
    }
  };

  node.run(
    "agent:main:main",
    "s-a",
    JSON.stringify({ sessionId: "s-a", label: "Morning plans", updatedAt: 5 }),
    1,
    5,
  );
  window.run("s-a", "agent:main:main", "initial", 1, 5);
  events("s-a", [
    {
      seq: 1,
      event: {
        type: "session",
        version: 3,
        id: "s-a",
        timestamp: "2026-11-30T10:00:00.000Z",
        cwd: "/",
      },
    },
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
  ]);

  const key = "agent:main:telegram:direct:42";
  node.run(
    key,
    "s-b2",
    JSON.stringify({ sessionId: "s-b2", displayName: "Telegram", updatedAt: 9 }),
    6,
    9,
  );
  window.run("s-b1", key, "initial", 6, 7);
  window.run("s-b2", key, "reset", 8, 9);
  events("s-b2", [
    { seq: 1, compressed: true, event: message("n1", "user", "New hello") },
    { seq: 2, event: message("n2", "assistant", [{ type: "text", text: "Hi again" }]) },
  ]);
  events("s-b1", [
    { seq: 1, event: message("o1", "user", "Old hello") },
    { seq: 2, cold: true, event: message("o2", "assistant", "Archived reply") },
  ]);
  db.close();
}
