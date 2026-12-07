/** Something the reader left behind: what it is, where it is, and why it did not come over. */
export type Skipped = { what: string; where: string; why: string };

/** Where a found item came from, stable across reads of the same home. */
export type SourceId = {
  home: string;
  agent?: string;
  job?: string;
  session?: string;
  seq?: number;
};

export type OpenClawHomeCandidate = {
  dir: string;
  /** `state-dir` is the folder `OPENCLAW_STATE_DIR` names. */
  from: "state-dir" | "default" | "profile" | "legacy";
};

export type OpenClawPicture =
  { kind: "file"; path: string } | { kind: "url"; url: string } | { kind: "data"; uri: string };

/** A workspace file: its path, size and SHA-256, never its contents. */
export type OpenClawFile = { name: string; path: string; size: number; sha256: string };

/** `profile`: a Hermes profile's own `skills/` folder. */
export type OpenClawSkillSource = "workspace" | "project" | "agent" | "home" | "profile";

export type OpenClawSkill = {
  name: string;
  dir: string;
  from: OpenClawSkillSource;
  description?: string;
  /** Turned off in the source's settings (Hermes's `skills.disabled`). */
  disabled?: boolean;
};

export type OpenClawScheduleWhen =
  | { kind: "at"; at: string }
  | { kind: "every"; everyMs: number; anchorMs?: number }
  | { kind: "cron"; expr: string; tz?: string; staggerMs?: number };

export type OpenClawSchedule = {
  source: SourceId;
  agentId?: string;
  name: string;
  description?: string;
  enabled: boolean;
  /** A one-off job that already ran (Hermes): it never runs again. */
  finished?: boolean;
  when: OpenClawScheduleWhen;
  /** The message the job sends the bot. */
  message: string;
};

export type OpenClawToolCall = { id: string; name: string; arguments: unknown };

export type OpenClawMessage = {
  source: SourceId;
  role: "user" | "assistant" | "toolResult";
  /** Milliseconds since the epoch. */
  at: number;
  text: string;
  toolCalls: OpenClawToolCall[];
  /** For a `toolResult`: the call it answers. */
  toolResult?: { toolCallId: string; toolName?: string; isError: boolean };
  /** Parts not brought over, counted by kind (pictures, files, thinking). */
  skipped: { what: string; count: number }[];
};

export type OpenClawChat = {
  source: SourceId;
  key: string;
  title?: string;
  startedAt?: number;
  updatedAt?: number;
  /** When the chat ended (Hermes). */
  endedAt?: number;
  /** Where the chat took place (Hermes): the app or channel, and its kind of chat. */
  origin?: { source: string; chatType?: string };
  /** The chat this one continues (Hermes's `parent_session_id`). */
  parentKey?: string;
  /** Archived by the person (Hermes). */
  archived?: boolean;
  /** Reads the chat's messages in order, a page at a time. */
  messages(): Generator<OpenClawMessage>;
  /** Rows the iterator could not read, added as it reaches them. */
  skipped: Skipped[];
};

export type OpenClawBot = {
  source: SourceId;
  id: string;
  name: string;
  emoji?: string;
  theme?: string;
  picture?: OpenClawPicture;
  /** The bot's folder: an OpenClaw workspace, or a Hermes profile. */
  workspace: string;
  agentDir?: string;
  /** The profile Hermes had active (Hermes). */
  active?: boolean;
  /** Names the bot had before (Hermes's `previous_names`). */
  previousNames?: string[];
  files: OpenClawFile[];
  skills: OpenClawSkill[];
  chats: OpenClawChat[];
};

export type OpenClawHome = {
  dir: string;
  id: string;
  /** The OpenClaw version that last wrote `openclaw.json`. */
  version?: string;
  bots: OpenClawBot[];
  schedules: OpenClawSchedule[];
  skipped: Skipped[];
};

export type HermesHomeCandidate = {
  dir: string;
  /** `hermes-home` is the folder `HERMES_HOME` names; `local-app-data` is Windows's `%LOCALAPPDATA%\hermes`. */
  from: "hermes-home" | "default" | "local-app-data";
  /** The profile `HERMES_HOME` names: Hermes runs it whatever `active_profile` says. */
  profile?: string;
};

/** How much a read found and what stayed behind, as numbers. */
export type HomeSummary = {
  bots: { id: string; files: number; skills: number; schedules: number; chats: number }[];
  /** Items left behind, by reason. */
  skipped: Record<string, number>;
};
