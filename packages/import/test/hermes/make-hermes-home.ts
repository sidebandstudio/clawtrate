// A made-up Hermes home in a temporary folder: the root profile and two under `profiles/`, their
// files, skills, schedules of each kind, a `state.db` with plain and JSON-marked messages, and
// decoys that must never come over.
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDir } from "../../../../test/temp-dir.ts";
import { DECOY, write } from "../make-home.ts";
import { HERMES_TABLES } from "./hermes-tables.ts";

export { DECOY, write };

export type MadeHermesHome = { root: string; dir: string; coder: string; writer: string };

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

const T0 = 1_764_500_000; // seconds, as Hermes stores times

export function makeHermesHome(): MadeHermesHome {
  const root = tempDir("hermes-home-");
  const dir = join(root, ".hermes");
  const coder = join(dir, "profiles/coder");
  const writer = join(dir, "profiles/writer");
  write(join(dir, "active_profile"), "writer\n");

  // The root profile.
  write(join(dir, "SOUL.md"), "# Soul\n");
  write(join(dir, "AGENTS.md"), "# Agents\n");
  write(join(dir, "memories/MEMORY.md"), "Likes tea.\n");
  write(join(dir, "memories/USER.md"), "Lives by the sea.\n");
  write(join(dir, "profile.yaml"), "display_name: Atlas\ndescription: Helps at home\n");
  write(join(dir, "assets/avatar.png"), new Uint8Array([137, 80, 78, 71]));
  write(
    join(dir, "config.yaml"),
    [
      "model:",
      `  api_key: ${DECOY}-config-key`,
      "skills:",
      "  disabled: [tidy]",
      "  external_dirs:",
      `    - /opt/${DECOY}-skills`,
    ].join("\n") + "\n",
  );
  write(join(dir, "skills/brew/SKILL.md"), skill("brew", "Makes coffee"));
  write(join(dir, "skills/house/tidy/SKILL.md"), skill("tidy", "Tidies up"));
  write(join(dir, "skills/_org/acme/SKILL.md"), skill("acme", `${DECOY} organisation skill`));
  write(join(dir, "CLAUDE.md"), "# Claude\n");
  write(join(dir, "todo.json"), "[]\n");
  write(join(dir, "cron/output/j-cron/2026-11-30.md"), `${DECOY} output\n`);
  writeJobs(join(dir, "cron/jobs.json"), {
    jobs: [
      job("j-once", "Presents", { kind: "once", run_at: "2026-12-24T09:00:00+00:00" }),
      job("j-interval", "Inbox", { kind: "interval", minutes: 30 }),
      {
        ...job("j-cron", "Brief", { kind: "cron", expr: "0 8 * * 1-5" }),
        timezone: "America/New_York",
        enabled: false,
      },
      { ...job("j-script", "Backup", { kind: "cron", expr: "0 3 * * *" }), script: "backup.py" },
    ],
  });
  makeStateDatabase(join(dir, "state.db"));

  // A second profile: a Bot Mode title, earlier names, a webp picture and an id-keyed jobs file.
  write(
    join(coder, "profile.yaml"),
    "ui_meta:\n  hermes-bots:\n    title: Coder Bot\nprevious_names:\n  - helper\n  - ' helper '\n",
  );
  write(join(coder, "assets/avatar.webp"), new Uint8Array([82, 73, 70, 70]));
  write(join(coder, "SOUL.md"), "# Coder\n");
  writeJobs(join(coder, "cron/jobs.json"), {
    jobs: {
      "j-coder": {
        name: "Review",
        schedule: { kind: "interval", minutes: 60 },
        prompt: "Review the PRs",
      },
    },
  });

  // A third, the active one, with nothing but its folder name and one file.
  write(join(writer, "memories/MEMORY.md"), "Writes poems.\n");

  // Decoys: sign-ins, keys and tokens, a folder of HOME, another database, and a link out.
  write(join(dir, ".env"), `OPENAI_API_KEY=${DECOY}\n`);
  write(join(dir, "auth.json"), JSON.stringify({ token: DECOY }));
  write(join(dir, "auth.json.bak"), JSON.stringify({ token: DECOY }));
  write(join(dir, "google_token.json"), JSON.stringify({ refresh_token: DECOY }));
  write(join(dir, "mcp-tokens/server.json"), JSON.stringify({ token: DECOY }));
  write(join(dir, "home/.ssh/id_ed25519"), `${DECOY}\n`);
  write(join(dir, "logs/agent.log"), `${DECOY}\n`);
  write(join(coder, ".env"), `ANTHROPIC_API_KEY=${DECOY}\n`);
  const other = new DatabaseSync(join(dir, "memory_store.db"));
  other.exec(`CREATE TABLE facts (body TEXT); INSERT INTO facts VALUES ('${DECOY}');`);
  other.close();
  write(join(root, "outside/secret.md"), `${DECOY} outside the profile\n`);
  symlinkSync(join(root, "outside/secret.md"), join(coder, "AGENTS.md"));
  symlinkSync(join(root, "outside"), join(dir, "skills/linked"));
  return { root, dir, coder, writer };
}

function job(id: string, name: string, schedule: object) {
  return { id, name, prompt: `${name}, please`, schedule, enabled: true };
}

function writeJobs(path: string, data: unknown): void {
  write(path, JSON.stringify(data, null, 2));
}

type Message = {
  session: string;
  role: string;
  content: string | null;
  at: number;
  toolCallId?: string;
  toolCalls?: unknown[];
  toolName?: string;
  active?: number;
  compacted?: number;
  display?: object;
  /** The display slot, and the identity Hermes keeps beside it. */
  slot?: number;
  uid?: string;
};

const marked = (parts: unknown) => `\u0000json:${JSON.stringify(parts)}`;

/**
 * A `state.db` like Hermes writes, at `version`: a long chat, a chat with tools, one compacted with
 * its tool call kept in the tail, and a sign-in-like decoy table.
 */
export function makeStateDatabase(path: string, version = 35): void {
  const db = hermesDatabase(path, version);
  // In one go: each row by itself is a write to the disk of its own.
  db.exec("BEGIN");
  const session = db.prepare(
    "INSERT INTO sessions (id, source, chat_type, started_at, ended_at, title, archived) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  session.run("s-plain", "cli", null, T0, T0 + 900, "Long chat", 0);
  session.run("s-tools", "telegram", "dm", T0 + 1000, null, "Weather", 1);
  session.run("s-compact", "cli", null, T0 + 2000, null, "Compacted", 0);
  const messages: Message[] = [];
  for (let n = 0; n < 250; n += 1)
    messages.push({
      session: "s-plain",
      role: n % 2 === 0 ? "user" : "assistant",
      content: `line ${n}`,
      at: T0 + n,
    });
  messages.push(
    {
      session: "s-tools",
      role: "user",
      content: "old question",
      at: T0 + 1001,
      active: 0,
      compacted: 1,
    },
    {
      session: "s-tools",
      role: "user",
      content: "taken back",
      at: T0 + 1002,
      active: 0,
      compacted: 0,
    },
    {
      session: "s-tools",
      role: "assistant",
      content: "a summary for the model",
      at: T0 + 1003,
      display: { model_only: true },
    },
    {
      session: "s-tools",
      role: "user",
      content: marked([
        { type: "text", text: "Will it rain?" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${DECOY}` } },
      ]),
      at: T0 + 1004,
    },
    {
      session: "s-tools",
      role: "assistant",
      content: "",
      at: T0 + 1005,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "weather", arguments: '{"city":"Oslo"}' },
        },
      ],
    },
    {
      session: "s-tools",
      role: "tool",
      content: "Rain at noon",
      at: T0 + 1006,
      toolCallId: "call-1",
      toolName: "weather",
    },
    {
      session: "s-tools",
      role: "assistant",
      content: marked({ type: "text", text: "Take an umbrella." }),
      at: T0 + 1007,
    },
  );
  // Compacted: the turn was archived (`compacted = 1`), a summary for the model and a copy of the
  // tool result were written live after it. The first two rows were written out of slot order.
  const archived = { session: "s-compact", active: 0, compacted: 1 };
  const sunny = { role: "tool", content: "Sunny", at: T0 + 2003, toolCallId: "call-9", uid: "u-9" };
  messages.push(
    {
      ...archived,
      role: "assistant",
      content: "Checking.",
      at: T0 + 2002,
      slot: 2,
      toolCalls: [
        { id: "call-9", type: "function", function: { name: "weather", arguments: "{}" } },
      ],
    },
    { ...archived, role: "user", content: "Sunny tomorrow?", at: T0 + 2001, slot: 1 },
    { ...archived, ...sunny, slot: 3 },
    {
      session: "s-compact",
      role: "assistant",
      content: "Summary of the turn",
      at: T0 + 2004,
      slot: 4,
      display: { model_only: true },
    },
    { session: "s-compact", ...sunny, slot: 5 },
    { session: "s-compact", role: "assistant", content: "Enjoy the sun.", at: T0 + 2005, slot: 6 },
  );
  const insert = db.prepare(
    `INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, reasoning, active, compacted, display_metadata, display_order, display_identity, message_uid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const each of messages)
    insert.run(
      each.session,
      each.role,
      each.content,
      each.toolCallId ?? null,
      each.toolCalls ? JSON.stringify(each.toolCalls) : null,
      each.toolName ?? null,
      each.at,
      `${DECOY} reasoning`,
      each.active ?? 1,
      each.compacted ?? 0,
      each.display ? JSON.stringify(each.display) : null,
      each.slot ?? null,
      each.slot === undefined ? null : new Uint8Array([each.slot]),
      each.uid ?? null,
    );
  db.exec(`CREATE TABLE oauth_tokens (provider TEXT, token TEXT);
           INSERT INTO oauth_tokens VALUES ('google', '${DECOY}');`);
  db.exec("COMMIT");
  db.close();
}

/**
 * A chat of one question, `text`, and its answer. `id` is the one its service gave the question.
 * `more` is those of further questions: "<text> 2" and on.
 */
export function addHermesChat(
  db: DatabaseSync,
  chat: {
    source: string;
    kind?: string;
    key?: string;
    origin?: object;
    id?: null;
    text?: string;
    more?: (string | null)[];
  },
): void {
  const { source, kind = null, key = null, origin, id = "m-1", text = "Hello", more = [] } = chat;
  db.prepare(
    `INSERT INTO sessions (id, source, chat_type, session_key, origin_json, title, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(`s-${text}`, source, kind, key, origin ? JSON.stringify(origin) : null, text, T0);
  const insert = db.prepare(
    `INSERT INTO messages (session_id, role, content, platform_message_id, timestamp)
     VALUES (?, ?, ?, ?, ?)`,
  );
  insert.run(`s-${text}`, "user", text, id, T0);
  insert.run(`s-${text}`, "assistant", "Hi", null, T0 + 1);
  for (const [i, given] of more.entries())
    insert.run(`s-${text}`, "user", `${text} ${i + 2}`, given, T0 + 2 + i);
}

/** An empty `state.db` with Hermes's tables at `version`. */
export function hermesDatabase(
  path: string,
  version: number,
  tables = HERMES_TABLES,
): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; ${tables}`);
  db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(version);
  return db;
}
