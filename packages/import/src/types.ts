/** Something the reader left behind: what it is, where it is, and why it did not come over. */
export type Skipped = {
  what: string;
  where: string;
  why: string;
  /** Set on what the summary counts: under which reason, how many, and for which bot. */
  left?: LeftReason;
  count?: number;
  bot?: string;
};

/** Why something counted in the summary stayed behind. */
export type LeftReason =
  /** Messages in a chat archive that is missing, fails its check or cannot be read. */
  | "archivedMessages"
  /** Chats whose transcript file is missing, a link or cannot be read. */
  | "unreadableChats"
  /** Chat stores, a bot's database or chat list, that could not be opened. */
  | "unreadableStores"
  /** Schedules of a kind that does not come over. */
  | "scheduleKinds"
  /** Workspace files that are links. */
  | "linkedFiles";

export type OpenClawBotSummary = {
  id: string;
  files: number;
  skills: number;
  schedules: number;
  chats: number;
  left: Record<LeftReason, number>;
};

/**
 * Counts for a screen; the words are the app's. `home.summary` is what is known before any
 * chat's messages are read: what is found only while reading them (an archive whose bytes match
 * its hash but do not decompress) is added to that chat's `skipped`, and `summarize(home)`
 * counts it then.
 */
export type OpenClawSummary = {
  bots: { found: number; skipped: number };
  each: OpenClawBotSummary[];
  /** Schedules of no bot in the result: for a removed bot, or with no default bot to run them. */
  noBot: { schedules: number; scheduleKinds: number };
};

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

export type OpenClawSkillSource = "workspace" | "project" | "agent" | "home";

export type OpenClawSkill = {
  name: string;
  dir: string;
  from: OpenClawSkillSource;
  description?: string;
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
  /** The bot's database, or a transcript file an older OpenClaw wrote. */
  from: "database" | "file";
  key: string;
  title?: string;
  startedAt?: number;
  updatedAt?: number;
  /** Reads the chat's messages in order, a page at a time. */
  messages(): AsyncGenerator<OpenClawMessage>;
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
  workspace: string;
  agentDir?: string;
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
  /** The bot that runs a schedule naming none, when OpenClaw has one. */
  defaultBot?: string;
  skipped: Skipped[];
  summary: OpenClawSummary;
};
