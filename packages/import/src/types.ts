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
  /**
   * Chats whose transcript file is missing, a link or cannot be read, or whose reading failed part
   * way in a way reading again would not mend: such a chat comes with what was read.
   */
  | "unreadableChats"
  /** Chat stores, a bot's database or chat list, that could not be opened. */
  | "unreadableStores"
  /**
   * A bot's database a newer OpenClaw wrote, refused because a table or column the reader reads
   * is gone: a newer Clawtrate may read it. Not also counted under `unreadableStores`.
   */
  | "storesFromNewer"
  /** Schedules of a kind that does not come over. */
  | "scheduleKinds"
  /** Workspace files that are links, symbolic or hard. */
  | "linkedFiles"
  /**
   * Not read this time: messages archived or removed between the reader's two passes over a
   * chat, or written while it read the chat. The next import reads the chat again and brings them.
   */
  | "messagesNotReadYet"
  /** Over the budget: a chat's oldest events past `MAX_CHAT_EVENTS`; the newest are kept. */
  | "eventsOverLimit"
  /**
   * Files not found: a bot's workspace that is missing or can't be read. Counted for every bot read,
   * one that doesn't come over included.
   */
  | "workspacesNotFound";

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
  /** A message's place in its chat; it stays the same when the source writes a copy of it. */
  seq?: number;
};

export type OpenClawHomeCandidate = {
  dir: string;
  /** `state-dir` is the folder `OPENCLAW_STATE_DIR` names. */
  from: "state-dir" | "default" | "profile" | "legacy";
};

export type OpenClawPicture =
  | { kind: "file"; path: string }
  | { kind: "url"; url: string }
  | { kind: "data"; uri: string };

/** A workspace file: its path, size and SHA-256, never its contents. */
export type OpenClawFile = { name: string; path: string; size: number; sha256: string };

/** `profile`: a Hermes profile's own `skills/` folder. */
export type OpenClawSkillSource = "workspace" | "project" | "agent" | "home" | "profile";

export type OpenClawSkill = {
  name: string;
  dir: string;
  /** Volume and file id of the folder that supplied SKILL.md. */
  dirId: string;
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
  /** The database or transcript that supplied this chat, for comparing a preview with a new read. */
  sourceFile: { path: string; id: string };
  /** The bot's database (Hermes's `state.db`), or a transcript file an older OpenClaw wrote. */
  from: "database" | "file";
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
  messages(): AsyncGenerator<OpenClawMessage>;
  /** Rows the iterator could not read, added as it reaches them. */
  skipped: Skipped[];
};

type CopyRoot = { path: string; seen: RootSeen };

export type OpenClawBot = {
  source: SourceId;
  id: string;
  name: string;
  emoji?: string;
  theme?: string;
  picture?: OpenClawPicture;
  /** The bot's folder: an OpenClaw workspace, or a Hermes profile; none when it was not found. */
  workspace?: string;
  agentDir?: string;
  /** Each source as this bot saw it. The same path can change between bots or roles. */
  copyRoots?: {
    workspace?: CopyRoot;
    agent?: CopyRoot;
    homeSkills?: CopyRoot;
    defaultAgent?: CopyRoot;
  };
  /** The profile Hermes had active (Hermes). */
  active?: boolean;
  /** Names the bot had before (Hermes's `previous_names`). */
  previousNames?: string[];
  /**
   * The model the settings name for the bot, as written: OpenClaw's entry `model` (or its
   * `primary`), else `agents.defaults.model`; Hermes's profile `config.yaml` `model` (or its
   * `default`). None when they name none.
   */
  model?: string;
  files: OpenClawFile[];
  skills: OpenClawSkill[];
  chats: OpenClawChat[];
  /**
   * Each chat database looked at for this bot, by its volume and file id, whether or not its chats
   * could be read: one mid-write or busy now is still the database a preview saw.
   */
  chatStores: ChatStore[];
};

/** A chat database by its path and its volume and file id. */
export type ChatStore = { path: string; id: string };

/**
 * Where a folder the reader took as given led when it was read: the folder as the system names it,
 * and its volume and file id. What is read below it later is read only while it still leads there
 * (`stillLeads`).
 */
export type RootSeen = {
  real: string;
  id: string;
  /**
   * Protected folders under this otherwise readable root, as the system names them, each with its
   * volume and file id when it was a folder as the root was checked.
   */
  sealed?: { path: string; id?: string }[];
  /** A folder or file below the root that must also keep its identity on later reads. */
  child?: { path: string; id: string };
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
  /**
   * The home and each bot's workspace and agent folder as first seen by path.
   * A Hermes profile's folder is its workspace. Copies use the bot's own observations.
   */
  roots: Record<string, RootSeen>;
};

/** An OpenClaw home as `readOpenClawHome` returns it, with its counts for a screen. */
export type OpenClawHomeRead = OpenClawHome & { summary: OpenClawSummary };

export type HermesHomeCandidate = {
  dir: string;
  /** `hermes-home` is the folder `HERMES_HOME` names; `local-app-data` is Windows's `%LOCALAPPDATA%\hermes`. */
  from: "hermes-home" | "default" | "local-app-data";
  /** The profile `HERMES_HOME` names: Hermes runs it whatever `active_profile` says. */
  profile?: string;
};

/**
 * Why a home can't be read, for the list of homes: its folder can't be listed (`folder`), or its
 * settings can't be read (`settings`: not JSON5 or YAML, too large, or not a plain file).
 */
export type UnreadableHome = "folder" | "settings";

/** How much a read found and what stayed behind, as numbers. */
export type HomeSummary = {
  bots: { id: string; files: number; skills: number; schedules: number; chats: number }[];
  /** Items left behind, by reason. */
  skipped: Record<string, number>;
};
