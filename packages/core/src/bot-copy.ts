// Duplicating a bot (docs/parity.md F-048; docs/design/bots.md section 24). The
// gateway has no way to copy a bot: the copy is made with `agents.create`
// (`operator.admin`), which makes its id from its name and refuses a taken
// one, then each ticked setting is written on its own and read back:
// IDENTITY.md as New bot writes it, one `config.patch` for the label, the
// model with its empty fallback list, the effort, the tool permissions and the
// skills, and one `agents.files.set` per instruction file. None of it is
// atomic, so each write has a row, and each row says what a read afterwards
// found. Nothing is sent twice: an answer that didn't come is followed by
// reading, and only the person's Try again writes a row again, and only a row
// whose value is still the one the new bot started with.
//
// Every read and write goes through one connection to one gateway, named by its
// identity (the client binds the context, as for a delete). Nothing here is kept:
// each call answers the dialog that asked, and what Check again and Try again
// need travels with the dialog's plan, the instruction texts as their hashes.

import { type InstructionFile } from "./bot-profile.ts";
import { MAX_SHOWN_NAME_CHARS as MAX_NAME_CHARS } from "./bot-delete.ts";
import { type Bot, type ReadStamp } from "./types.ts";

/** A bot's limits or skills, as JSON, that a copy carries; past it, not written, and said so. */
export const MAX_COPY_SETTING_CHARS = 65_536;
/**
 * What of a source's limits is its own and never copied, by kind: its GitHub sign-in
 * (`tools.github`); its sandbox's own set-up (anything under `docker`, `ssh`, `browser`, `prune`,
 * its `workspaceRoot`); and its own paths, machines, senders and free text in its tools (an exec
 * node, `pathPrepend`, its safe binaries, trusted folders, binary profiles, the reviewer, apply-patch settings, who
 * may elevate, per-sender rules, message markers), or any field of the list not of its kind.
 */
export type LimitLeftOut = "github" | "sandbox-setup" | "own-setup";
/** A value shown in a row, cut for display: what is compared is the whole value. */
export const MAX_COPY_SHOWN_CHARS = 512;

/** What the person can tick in Duplicate's checklist. */
export const COPY_ITEMS = ["picture", "model", "instructions", "tools"] as const;
export type CopyItem = (typeof COPY_ITEMS)[number];

/** One write and its read-back, in the order the dialog lists them. */
export const COPY_ROWS = [
  "made",
  "identity",
  "picture",
  "label",
  "model",
  "fallbacks",
  "effort",
  "tools",
  "skills",
  "AGENTS.md",
  "SOUL.md",
  "job",
] as const;
export type CopyRowKey = (typeof COPY_ROWS)[number];

/**
 * What the read after a write found. `written`: the value sent. `starting`: the new bot's own
 * starting value, as read before the write. `changed`: another value, or a file write refused as
 * changed. `unchecked`: no read answered. `no-source`: the source has no such file, so the new
 * bot keeps its own.
 */
export type CopyRowStatus =
  | "written"
  | "starting"
  | "changed"
  | "unchecked"
  | "no-source"
  /** Past what a copy carries: never written, never offered again. */
  | "too-large";

export type CopyRow = {
  key: CopyRowKey;
  status: CopyRowStatus;
  /** What was chosen, as the person reads it. */
  requested: string;
  /** The new bot's starting value, as the person reads it; null when it wasn't read. */
  start: string | null;
  /** What the last read found, when it is neither of those. */
  observed: string | null;
  /** The whole value compared, as JSON or a SHA-256: what was asked for. */
  want: string;
  /** The starting value compared, the same way; null when it wasn't read. */
  from: string | null;
};

/** What Check again and Try again work from: the copy, where it was made, and its rows. */
export type CopyPlan = {
  /** Where the dialog read, with the connection it read on. */
  stamp: ReadStamp;
  sourceId: string;
  botId: string;
  name: string;
  /** `file`: an import, whose source isn't kept, so its picture and files aren't written again. */
  origin?: "file";
  rows: CopyRow[];
};

/** An instruction file of the source: there with its line count, absent, or too large. */
export type CopySourceFile =
  | { state: "present"; lines: number }
  | { state: "missing" }
  | { state: "too-large" };

/** The engine and creation the person selected when opening Duplicate or Export. */
export type CopyOrigin = { gatewayId: string | null; createdAt: number; botSequence: number };
export const COPY_NEEDS_CHECK =
  "Update Clawtrate on your bots' machine before duplicating or exporting a bot.";
export const COPY_REPLACED = "This bot was replaced. Close this window and choose the bot again.";

export type CopySelection = { id: string; name: string; worksOn?: string; source?: CopyOrigin };
export function selectedForCopy(bot: Bot, gatewayId: string | null): CopySelection {
  const { id, name, createdAt, botSequence } = bot;
  return {
    id,
    name,
    ...(bot.worksOn && { worksOn: bot.worksOn }),
    ...(createdAt !== undefined &&
      botSequence !== undefined && { source: { gatewayId, createdAt, botSequence } }),
  };
}

/** What Duplicate shows of the bot it copies, read when the dialog opens. */
export type BotCopySource = {
  /** Where it was read, with the connection it was read on: a copy is asked only on that one. */
  stamp: ReadStamp;
  botId: string;
  /** The name for display, cut at `MAX_NAME_CHARS`. */
  name: string;
  listed: boolean;
  /** The gateway has a picture for it that a copy can carry. */
  picture: boolean;
  label: string | null;
  /** Its own model as configured, `<provider>/<model>@<account>` or without the account. */
  model: string | null;
  effort: string | null;
  /** What a bot without its own model or effort runs on. */
  defaultModel: string | null;
  defaultEffort: string | null;
  /** It has a limit of its own on the fixed list (`COPIED_LIMITS`). */
  tools: boolean;
  skills: boolean;
  /** Its limits or skills are past `MAX_COPY_SETTING_CHARS`: a copy would have the defaults. */
  toolsTooLarge: boolean;
  /** Its limits that are its own and aren't copied. */
  limitsLeftOut: LimitLeftOut[];
  files: Record<InstructionFile, CopySourceFile>;
  /** What it is for, as its instructions hold it (`jobOf`); null when it has none. */
  job: string | null;
  /** Its routines by name; null when they couldn't be read. */
  routines: string[] | null;
  routinesOmitted: number;
  /** A channel route sends messages to it; null when the config doesn't say. */
  route: boolean;
};

export type BotCopyOutcome =
  /**
   * Nothing was sent: access, another gateway, or a read before the create that failed. For a
   * create under its own id, `why`: there was no connection, the bot was made and removed since, or
   * the app stopped it before it went (`unsent`). Without `why` the engine refused it.
   */
  | { kind: "not-sent"; message: string; why?: "offline" | "removed" | "unsent" }
  /** The gateway refused the create, in its own words: nothing was made. */
  | { kind: "refused"; message: string }
  /**
   * The create left and no answer came. `listed`: the gateway lists a bot of that name that
   * wasn't there before (`botId`); false: it doesn't; null: the list couldn't be read. Nothing
   * more was written.
   */
  | { kind: "unconfirmed"; name: string; listed: boolean | null; botId: string | null }
  /**
   * Nothing was sent: the accounts read at the press aren't what the dialog showed (the source's
   * account is its own now, or gone, or the one chosen can't be the copy's). The dialog asks again.
   */
  | { kind: "account-changed"; message: string }
  /**
   * `notAdded`: an import's files for the bot that it was made without, by name. `unsure`: the
   * answer for one of them was lost and the bot's list couldn't be read, so it may have them.
   */
  | { kind: "made"; plan: CopyPlan; notAdded?: string[]; unsure?: true; removed?: true };

/** An import's files the made bot goes without, by name; `unsure` as in `BotCopyOutcome`. */
export type GivenToBot = { notAdded: string[]; unsure?: true; removed?: true };

/**
 * What became of a create or a copy whose answer never came, by the id it was sent under: the bot
 * it made, one still being made, why there is none, one removed since, or none, which one still on
 * its way can change. `unread`: no answer to this either. `older`: this engine can't say.
 */
export type BotMade =
  | { kind: "made"; botId: string; botSequence?: number }
  | { kind: "refused"; message: string }
  | { kind: "making" | "removed" | "none" | "unread" | "older" };

export const ACCOUNT_CHANGED =
  "The accounts on the gateway changed since this was read. Choose the copy's account again.";

/** A copy's name as the gateway is asked for it: trimmed, and within the engine's cap. */
export function copyName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed === "" || trimmed.length > MAX_NAME_CHARS ? null : trimmed;
}

/** Rows Try again may write: identified, chosen, and still at the value the new bot started with. */
export const retryable = (plan: CopyPlan): CopyRow[] =>
  plan.rows.filter(
    (row) =>
      row.key !== "made" &&
      row.status === "starting" &&
      row.from !== null &&
      // An import's file isn't kept: what only it had isn't written again.
      !(
        plan.origin === "file" &&
        (row.key === "picture" || row.key === "AGENTS.md" || row.key === "SOUL.md")
      ),
  );

// Export and import (F-049, F-265; docs/design/bots.md section 26) ---------------------------

/** An instruction file as Export offers it. `unshown`: its text is past what this view receives. */
export type ExportFile =
  | { state: "present"; text: string; lines: number }
  | { state: "missing" }
  | { state: "too-large" }
  | { state: "unshown"; lines: number };

/** What Export reads of a bot, read now: the values the file will hold, as they will be written. */
export type BotExportRead = {
  stamp: ReadStamp;
  botId: string;
  name: string;
  label: string | null;
  /**
   * `inline`: a picture a file can carry; `large`: one it can once it is drawn smaller; `outside`:
   * an address, left out; `unfit`: left out, as `tooLarge` or as one that can't be read.
   */
  picture:
    | { kind: "inline" | "large"; url: string }
    | { kind: "outside" }
    | { kind: "unfit"; tooLarge?: true }
    | null;
  /** `<provider>/<model>`, without its account. */
  model: string | null;
  /** The account the bot's model names, left out of the file. */
  account: string | null;
  effort: string | null;
  files: Record<InstructionFile, ExportFile>;
  /** What it is for, as its instructions hold it: the file's own field. Null when it has none. */
  job: string | null;
  /** On the engine, the default a bot with no model runs on, as the screens name it. */
  defaultModel?: string;
  /**
   * On the engine, the files its owner gave it that it still has (#3870); each is read apart.
   * `imported`: it came with an imported bot (#4289).
   */
  references?: { name: string; size: number; imported?: true }[];
};

/** Whether this gateway offers a file's model, and the effort with it, by `models.list`. */
export type ImportModelCheck = {
  /** `listed`: the gateway lists it; `unlisted`: it doesn't; `unknown`: the list didn't answer. */
  model: "listed" | "unlisted" | "unknown" | "none";
  /** `offered`: the model offers the level; `refused`: it doesn't; `unknown`: no choices read. */
  effort: "offered" | "refused" | "unknown" | "none";
  /** What a bot without its own model runs on here. */
  defaultModel: string | null;
  /** On the engine, the model its agent's default is today, when its list names one. */
  today?: string;
  /** On the engine, what the bot would run on, which Add Bot sends as it was shown. */
  runsOn?: ImportRunsOn;
};
export type ImportRunsOn = { agent: string; model: string | null; effort: string | null };
