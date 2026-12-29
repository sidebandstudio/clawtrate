import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { OWN_HOME, tempDir } from "../../../../test/temp-dir.ts";
import {
  ClaudeAdapter,
  claudeNormalizer,
  playRecording,
  replayClaudeQuery,
  type AgentEvent,
  type AgentSession,
  type OpenSessionInput,
  type Recording,
  type StartProgram,
  type SteerInput,
} from "../../src/index.ts";
import type { HoldPoint } from "../../src/replay/player.ts";
import { ASKS_EVERY_TIME_FROM } from "../../src/claude/version.ts";
import { loadRecording } from "../recordings.ts";

/**
 * A folder holding a file named `claude`, `claude.exe` on Windows, that may be executed, for the
 * adapter to find on a PATH. Nothing ever runs it: every test hands the adapter a stand-in for the
 * SDK's `query`.
 */
export function fakeClaudeFolder(): {
  readonly dir: string;
  readonly path: string;
  remove(): void;
} {
  const dir = mkdtempSync(join(tmpdir(), "claude-adapter-test-"));
  const path = join(dir, process.platform === "win32" ? "claude.exe" : "claude");
  writeFileSync(path, "#!/bin/sh\nexit 1\n");
  chmodSync(path, 0o755);
  return { dir, path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** The one fake `claude` of a test file; its folder is the PATH sessions are opened with. */
export const claude = fakeClaudeFolder();

/** A folder and an environment for a session: its home holds the folder, so nothing above is read. */
export const OWN = { cwd: claude.dir, env: { PATH: claude.dir, ...OWN_HOME } };

/** Answers `--version` with what `version` gives, as the program prints it, and nothing else. */
export const saysVersion =
  (version: () => string): StartProgram =>
  ({ args }) => ({
    ended:
      args.join(" ") === "--version"
        ? Promise.resolve({ code: 0, stdout: `${version()} (Claude Code)\n` })
        : Promise.reject(new Error("only its version is asked")),
    stop() {},
  });

/** Files by their paths in a folder, each with its text. */
export type Files = Record<string, string>;
export const put = (folder: string, files: Files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
};

/** A bot's folder two folders below a home of its own, by the names each system has for a home. */
export function bot(files: Files = {}) {
  const home = tempDir("claude-plain-");
  const folder = join(home, "bots", "ada");
  put(folder, {
    "bot.json": "{}",
    "AGENTS.md": "Be brief.\n",
    "CLAUDE.md": "@AGENTS.md\n",
    ...files,
  });
  return { home, folder, env: { HOME: home, USERPROFILE: home } };
}

export interface Played {
  readonly recording: Recording;
  readonly player: ReturnType<typeof playRecording>;
  readonly replay: ReturnType<typeof replayClaudeQuery>;
  readonly adapter: ClaudeAdapter;
  readonly logged: string[];
}

/**
 * The recording's own prompt uuids in the order it sent them, so the adapter's messages carry the
 * uuids the recorded frames answer; any further message gets a made-up one.
 */
export function recordedUuids(recording: Recording): () => string {
  const uuids: string[] = [];
  for (const entry of recording.entries) {
    if (entry.type !== "expect_outbound") continue;
    const frame = entry.frame as { type?: string; message?: { uuid?: unknown } };
    const uuid = frame.type === "prompt.offer" ? frame.message?.uuid : undefined;
    if (typeof uuid === "string" && !uuids.includes(uuid)) uuids.push(uuid);
  }
  let extra = 0;
  return () => uuids.shift() ?? `00000000-0000-4000-8000-ffff${String(++extra).padStart(8, "0")}`;
}

export function play(
  source: string | Recording,
  options: {
    holdAt?: readonly HoldPoint[];
    newUuid?: () => string;
    startProgram?: StartProgram;
  } = {},
): Played {
  const recording = typeof source === "string" ? loadRecording(source) : source;
  const player = playRecording(recording, {
    normalize: claudeNormalizer(recording, { claude: claude.path, path: claude.dir }),
    ...(options.holdAt ? { holdAt: options.holdAt } : {}),
  });
  const replay = replayClaudeQuery(player.transport);
  const logged: string[] = [];
  const adapter = new ClaudeAdapter({
    run: replay.run,
    log: (line) => logged.push(line),
    newUuid: options.newUuid ?? recordedUuids(recording),
    startProgram: options.startProgram ?? saysVersion(() => ASKS_EVERY_TIME_FROM),
  });
  return { recording, player, replay, adapter, logged };
}

/** Sends `input` into the running turn, and waits until the program has it, not until it takes it. */
export const writeInto = (session: AgentSession, input: SteerInput): Promise<void> =>
  new Promise((written, refused) => {
    session.steerTurn({ ...input, written }).then(written, refused);
  });

/** A session's events as they come, and a way to wait for one. */
export class Watched {
  readonly events: AgentEvent[] = [];
  readonly #waiting: { test: (event: AgentEvent) => boolean; resolve: (e: AgentEvent) => void }[] =
    [];

  readonly session: AgentSession;

  constructor(session: AgentSession) {
    this.session = session;
    session.subscribe((event) => {
      this.events.push(event);
      for (const waiting of [...this.#waiting]) {
        if (!waiting.test(event)) continue;
        this.#waiting.splice(this.#waiting.indexOf(waiting), 1);
        waiting.resolve(event);
      }
    });
  }

  /** The first event, already seen or still to come, that passes `test`. */
  next(test: (event: AgentEvent) => boolean): Promise<AgentEvent> {
    const seen = this.events.find(test);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve) => this.#waiting.push({ test, resolve }));
  }

  ended(turnId: string): Promise<AgentEvent> {
    return this.next((event) => event.type === "turn_ended" && event.turnId === turnId);
  }

  closed(): Promise<AgentEvent> {
    return this.next((event) => event.type === "session" && event.status === "closed");
  }

  /** What is still open at the end: a streaming message, a running item, an open request. */
  open(): string[] {
    const last = new Map<string, AgentEvent>();
    for (const event of this.events) {
      if (event.type === "message" || event.type === "work_item" || event.type === "request") {
        last.set(`${event.type}:${event.id}`, event);
      }
    }
    return [...last.entries()]
      .filter(([, event]) =>
        event.type === "message"
          ? event.streaming
          : event.type === "work_item"
            ? event.status === "running"
            : event.type === "request" && event.status === "open",
      )
      .map(([key]) => key);
  }
}

export async function open(
  played: Played,
  input: Partial<OpenSessionInput> = {},
): Promise<Watched> {
  const model = played.recording.metadata?.model;
  const cwd = "/tmp/claude-adapter-test";
  // One that asks looks for instruction files up to its home, which has to hold its folder.
  const home = input.permissionMode === "ask" ? cwd : "/nonexistent";
  const session = await played.adapter.openSession({
    cwd,
    instructions: "Keep answers short.",
    env: { PATH: claude.dir, HOME: home },
    ...(typeof model === "string" ? { model } : {}),
    ...input,
  });
  return new Watched(session);
}

/** The recording's prompts, in order. */
export function prompts(recording: Recording): string[] {
  const listed = recording.metadata?.prompts;
  return Array.isArray(listed) ? listed.map(String) : [];
}
