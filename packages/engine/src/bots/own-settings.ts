// A bot's own settings changed from its chat (#4094): its job (`SOUL.md`), its instructions
// (`AGENTS.md`) and Ask before changes (`permissions`), each with the write its settings make. Each
// change is said in a line in its task (`bot-setting-changed`) with Undo; what was there before is
// kept in the record (`setting_changes`), never sent. Turning Ask before changes on is one commit
// with its line, and only on an agent the engine can hold to it. Turning it off gives the bot more
// access: only the person does it, with its switch in the bot's settings or on the card the bot asks
// with (`stop-asking.ts`).
import { randomUUID } from "node:crypto";
import { BotError, asMessage, isUnavailable } from "./files.ts";
import { isBotFileWrite, readBotFile, writeBotFile, type OwnFolder } from "./index.ts";
import { checkFolder } from "./own-folder.ts";
import { BOT_DECIDERS } from "./record.ts";
import { LINE_JOB_CHARS } from "./make.ts";
import type { EngineRecord } from "../record.ts";
import type { From } from "../turns/speaker.ts";
import type { Command, Decider, NewEvent, Payload, Projector, Reader } from "../types.ts";
import type { NotPutBack } from "../computer-renames.ts";
import { settingWritten } from "../setting-written.ts";
import { SETTING_UNDO_UNFINISHED, type SettingChange as SettingLine } from "../wire/frames.ts";
import { otherFileBot, otherFileKey, otherFileSaid } from "./another-bot.ts";

export type OwnSetting = "job" | "instructions" | "asking";

/** The file of each setting kept in one. */
export const SETTING_FILES = { job: "SOUL.md", instructions: "AGENTS.md" } as const;

/** The most a job holds, in characters, as its field in Settings takes it. */
export const MAX_JOB_CHARS = 400;
/** The most instructions hold, in bytes, as their editor in Settings saves them. */
export const MAX_INSTRUCTIONS_BYTES = 64 * 1024;

/** Why Undo is refused when the setting is no longer as the change left it. */
export const SETTING_CHANGED_SINCE =
  "That setting changed after this, so Undo would lose the newer change. It was left as it is.";
/** Why Undo is refused for a change already undone, or one the record no longer has. */
export const SETTING_NOTHING_TO_UNDO = "There is nothing to undo.";
/** Why asking is not turned on for a bot on an agent the engine can't hold to it. */
export const CANT_ASK_FIRST =
  "The agent you run on can't be held to ask before changes. Nothing was changed.";

// As the job field in Settings cleans a job (`cleanJob` in `@clawtrate/core`): control and
// direction characters become spaces, so words never run together.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A job as Settings saves it: one plain paragraph, at most `MAX_JOB_CHARS`; empty when none is left. */
export function cleanJob(text: string): string {
  const plain = text
    .replace(UNSAFE, " ")
    .replace(/\s+/g, " ")
    .replace(/<!--/g, "< !--")
    .trim()
    .replace(/^#+\s*/, "");
  return Array.from(plain).slice(0, MAX_JOB_CHARS).join("").trim();
}

/** The job a `SOUL.md` holds: none without the file, or with only blank text in it. */
export const jobOf = ({ text, hash }: { text: string; hash: string | null }): string | null =>
  hash === null || text.trim() === "" ? null : text.replace(/\n$/, "");

/** A longer personality the job field can't hold: the person changes it in Personality. */
export const isJobDocument = (job: string | null): boolean =>
  job !== null && job.trim() !== "" && (job.length > MAX_JOB_CHARS * 2 || cleanJob(job) !== job);

/** What a line says, as the task's text holds it. */
export function settingText(setting: OwnSetting, name: string): string {
  if (setting === "job") return `${name} changed its job.`;
  if (setting === "instructions") return `${name} changed its instructions.`;
  return `${name} turned on Ask before changes.`;
}

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * The events of one change: kept with what was there before, and said in a line in its task. `by` is
 * the bot that made it, when that is another one (`another-bot.ts`): the line is in that bot's task.
 */
function changed(
  state: Parameters<Decider>[0],
  change: {
    botId: string;
    taskId: string;
    setting: OwnSetting;
    before: string | null;
    after: string;
    job?: string;
    by?: string;
  },
  newId: () => string,
): NewEvent[] | undefined {
  const { botId, taskId, setting, before, after, job, by = botId } = change;
  const task = state.task(taskId);
  const bot = state.bot(botId);
  const maker = state.bot(by);
  if (task?.botId !== by || bot === undefined || maker === undefined) return undefined;
  const changeId = newId();
  const messageId = newId();
  const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
  if (by !== botId && setting !== "asking") {
    const key = otherFileKey(setting, botId);
    const said: SettingLine = {
      ...{ changeId, setting: key, botId: by },
      ...{ from: "before", to: "after", undone: false },
    };
    return [
      ...settingWritten(state, key, changeId),
      {
        kind: "bot.setting.changed",
        payload: { changeId, botId, taskId, messageId, setting, before, after },
      },
      {
        kind: "message.sent",
        taskId,
        payload: {
          ...{ messageId, role: "system", status: "whole", ordinal, change: said },
          text: otherFileSaid(maker.name, bot.name, setting),
        },
      },
    ];
  }
  const shown: Payload = { kind: "bot-setting-changed", botId, changeId, setting };
  if (setting === "job" && job !== undefined) {
    const chars = Array.from(job);
    shown.job = chars.slice(0, LINE_JOB_CHARS).join("");
    shown.jobCut = chars.length > LINE_JOB_CHARS;
  }
  shown.undone = false;
  return [
    // No task: what it keeps, the earlier text among it, is never sent to an app.
    {
      kind: "bot.setting.changed",
      payload: { changeId, botId, taskId, messageId, setting, before, after },
    },
    {
      kind: "message.sent",
      taskId,
      payload: {
        messageId,
        role: "system",
        text: settingText(setting, bot.name),
        status: "whole",
        ordinal,
        line: shown,
      },
    },
  ];
}

/** The bot's `bot.update` of its permissions to `permissions`, as its switch in Settings sends it. */
export const permissionsTo = (
  state: Parameters<Decider>[0],
  command: Command,
  botId: string,
  permissions: string,
  newId: () => string,
) =>
  (BOT_DECIDERS["bot.update"] as Decider)(
    state,
    { ...command, payload: { botId, permissions } },
    newId,
  );

const NOT_THE_BOTS = { refused: "That task is not the bot's." };

/**
 * `bot.setting.change`, the engine's once a bot's own call changed one of its settings: kept, and
 * said in a line in the call's task. No client sends it. A file setting names the hash it wrote
 * (`after`) and the text it replaced (`before`). Asking names neither: it is turned on here, with
 * `bot.update`, in the same commit as its line; when it is on already, nothing is. It is refused on
 * an agent `asksFirst` says the engine can't hold to it (`canAskFirst` in `agents/setup.ts`).
 */
export const settingChange =
  (asksFirst: (agent: unknown) => boolean): Decider =>
  (state, command, newId) => {
    const { payload } = command;
    const [botId, taskId, setting] = ["botId", "taskId", "setting"].map((key) =>
      text(payload, key),
    );
    if (botId === undefined || taskId === undefined) return NOT_THE_BOTS;
    if (setting === "asking") {
      const bot = state.bot(botId);
      if (bot === undefined) return NOT_THE_BOTS;
      if (!asksFirst(bot.agent)) return { refused: CANT_ASK_FIRST };
      if (bot.permissions === "ask") return { events: [], effects: [] };
      const change = { botId, taskId, setting, before: bot.permissions, after: "ask" } as const;
      const line = changed(state, change, newId);
      if (line === undefined) return NOT_THE_BOTS;
      const updated = permissionsTo(state, command, botId, "ask", newId);
      if ("refused" in updated) return updated;
      return { ...updated, events: [...updated.events, ...line] };
    }
    const after = text(payload, "after");
    const { before, job } = payload;
    if (
      (setting !== "job" && setting !== "instructions") ||
      after === undefined ||
      (before !== null && typeof before !== "string") ||
      (job !== undefined && typeof job !== "string")
    ) {
      return { refused: "That change is not one of a bot's own settings." };
    }
    const change = {
      botId,
      taskId,
      setting: setting as Exclude<OwnSetting, "asking">,
      before,
      after,
      ...(typeof job === "string" && { job }),
      ...(typeof payload.by === "string" && { by: payload.by }),
    };
    const events = changed(state, change, newId);
    return events === undefined ? NOT_THE_BOTS : { events, effects: [] };
  };

export const OWN_SETTING_DECIDERS: Record<string, Decider> = {
  // A record with no agents to ask, such as a test's: every bot can be held to ask first.
  "bot.setting.change": settingChange(() => true),

  /**
   * The engine's, as `undoSetting` is about to put a file back: keeps which write (`write`) is that
   * Undo's, so one that stops before its line is marked can be finished. Nothing shows it.
   */
  "bot.setting.undoing"(_state, command) {
    const { changeId, write } = command.payload;
    return {
      events: [{ kind: "bot.setting.undoing", payload: { changeId, write } }],
      effects: [],
    };
  },

  /**
   * The engine's, once `undoSetting` put a file back, or for asking, to put it back: its line says
   * so. Asking's names what it was before (`before`) and what the change left (`after`), and puts it
   * back with `bot.update` in the same commit, while the bot's permissions are still `after`.
   * `begun` names the newer changes a file's Undo finds undone too (`SettingChange.begun`).
   */
  "bot.setting.undo"(state, command, newId) {
    const { changeId, messageId, before, after, begun } = command.payload;
    const message = typeof messageId === "string" ? state.message(messageId) : undefined;
    const line = message?.line;
    if (line?.kind !== "bot-setting-changed" || line.changeId !== changeId || line.undone) {
      return { refused: SETTING_NOTHING_TO_UNDO };
    }
    const undone: NewEvent = {
      kind: "bot.setting.undone",
      taskId: message!.taskId,
      payload: { changeId, messageId },
    };
    if (line.setting !== "asking") {
      const newer = (begun as SettingChange["begun"] | undefined) ?? [];
      const events = newer.map(({ taskId, ...payload }) => ({ ...undone, taskId, payload }));
      return { events: [undone, ...events], effects: [] };
    }
    const botId = String(line.botId);
    if (typeof before !== "string" || state.bot(botId)?.permissions !== after) {
      return { refused: SETTING_CHANGED_SINCE };
    }
    const put = permissionsTo(state, command, botId, before, newId);
    if ("refused" in put) return put;
    return { ...put, events: [...put.events, undone] };
  },
};

/** The bot whose job or instructions a change of `changeId` was: they are read again. */
const instructionsChanged = (db: Parameters<Projector>[0], changeId: string): void => {
  db.prepare(
    `UPDATE bots SET instructions_rev = instructions_rev + 1
     WHERE id = (SELECT bot_id FROM setting_changes WHERE id = ? AND setting <> 'asking')`,
  ).run(changeId);
};

export const OWN_SETTING_PROJECTORS: Record<string, Projector> = {
  "bot.setting.changed"(db, event) {
    const p = event.payload;
    db.prepare(
      `INSERT INTO setting_changes (id, bot_id, task_id, message_id, setting, before_text, after,
         changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(p.changeId),
      String(p.botId),
      String(p.taskId),
      String(p.messageId),
      String(p.setting),
      typeof p.before === "string" ? p.before : null,
      String(p.after),
      event.occurredAt,
    );
    instructionsChanged(db, String(p.changeId));
  },
  // Kept after the hash the change left, a space between: the latest Undo's write.
  "bot.setting.undoing"(db, event) {
    db.prepare(
      "UPDATE setting_changes SET after = substr(after, 1, 64) || ' ' || ? WHERE id = ?",
    ).run(String(event.payload.write), String(event.payload.changeId));
  },
  "bot.setting.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE setting_changes SET undone = 1 WHERE id = ?").run(
      String(event.payload.changeId),
    );
    instructionsChanged(db, String(event.payload.changeId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};

/** One change as the record keeps it, while it can be undone. */
export interface SettingChange {
  botId: string;
  messageId: string;
  setting: OwnSetting;
  before: string | null;
  after: string;
  /** The write its latest Undo put the file back with (`isBotFileWrite`), once one began. */
  undoing: string | undefined;
  /**
   * The newer changes of the same setting whose own Undo began and never marked its line. Once this
   * one can be undone, what it left is there again, so nothing of theirs is: they are undone too.
   */
  begun: { changeId: string; messageId: string; taskId: string }[];
}

export const OWN_SETTING_READERS: Record<string, Reader> = {
  "bot.setting.change"(db, payload) {
    const row = db
      .prepare("SELECT * FROM setting_changes WHERE id = ? AND undone = 0")
      .get(String(payload.changeId));
    if (row === undefined) return { refused: SETTING_NOTHING_TO_UNDO };
    const [after, undoing] = String(row.after).split(" ");
    const begun = db
      .prepare(
        `SELECT id, message_id, task_id FROM setting_changes
         WHERE bot_id = ? AND setting = ? AND undone = 0 AND instr(after, ' ') > 0
           AND rowid > (SELECT rowid FROM setting_changes WHERE id = ?)
         ORDER BY rowid`,
      )
      .all(String(row.bot_id), String(row.setting), String(row.id));
    return {
      value: {
        botId: String(row.bot_id),
        messageId: String(row.message_id),
        setting: String(row.setting) as OwnSetting,
        before: row.before_text == null ? null : String(row.before_text),
        after: after!,
        undoing,
        begun: begun.map((each) => ({
          changeId: String(each.id),
          messageId: String(each.message_id),
          taskId: String(each.task_id),
        })),
      } satisfies SettingChange,
    };
  },
};

/** An Undo whose file or record failed: Undo again may work, and its refusal says so by its kind. */
export class UndoUnfinished extends BotError {
  constructor() {
    super("unavailable", asMessage(SETTING_UNDO_UNFINISHED));
  }
}

/** Runs a step of an Undo. A file or record that failed may work next time; a refusal stays one. */
function finishing<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof BotError && error.code === "changed") {
      throw new BotError("invalid", asMessage(SETTING_CHANGED_SINCE));
    }
    if (error instanceof BotError && !isUnavailable(error)) throw error;
    throw new UndoUnfinished();
  }
}

/** Puts a file setting back, unless an Undo that stopped already has; `writing` keeps its write. */
function putBack(
  botsRoot: string,
  change: SettingChange,
  writing: (write: string) => void,
  own?: OwnFolder,
): void {
  const { botId, before, after, undoing } = change;
  const name = SETTING_FILES[change.setting as Exclude<OwnSetting, "asking">];
  const now = readBotFile(botsRoot, botId, name);
  if (now.hash === after) {
    writeBotFile(botsRoot, botId, name, before ?? "", now.hash, writing, own);
  } else if (undoing === undefined || !isBotFileWrite(botsRoot, botId, name, undoing)) {
    throw new BotError("invalid", asMessage(SETTING_CHANGED_SINCE));
  }
}

/**
 * Undo of the change `changeId` of the bot `botId`: puts back what was there, with the write its
 * settings make, while the setting is as the change left it. Refused, with nothing changed, when it
 * is not. Its line is marked undone: for asking, in the commit that puts it back. A file is put back
 * first, so an Undo can stop between the two: Undo again only marks the line, while the file is
 * still the very one that Undo wrote. The same text written by anything later is another write, and
 * refused. A newer change whose Undo stopped there is marked with the older one it is undone with,
 * as nothing could finish it after. `UndoUnfinished` when the file or the record failed: Undo again
 * may work.
 */
export function undoSetting(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  changeId: string,
  at: number,
  from?: From,
  own?: OwnFolder,
): void {
  const kept = record.readers()["bot.setting.change"]?.({ changeId });
  if (kept === undefined || !("value" in kept)) {
    throw new BotError("invalid", asMessage(SETTING_NOTHING_TO_UNDO));
  }
  const change = kept.value as SettingChange;
  if (change.botId !== botId) throw new BotError("invalid", asMessage(SETTING_NOTHING_TO_UNDO));
  const payload: Payload = { changeId, messageId: change.messageId };
  // Each its own id: a refused one, kept under its id, never answers a later Undo.
  const commit = (kind: string, given: Payload) => {
    const id = `${kind}:${changeId}:${randomUUID()}`;
    return record.commit({ id, kind, payload: given, at, ...(from && { from }) });
  };
  if (change.setting === "asking") {
    Object.assign(payload, { before: change.before, after: change.after });
  } else {
    const writing = (write: string) => void commit("bot.setting.undoing", { changeId, write });
    finishing(() => putBack(botsRoot, change, writing, own));
    payload.begun = change.begun;
  }
  const undone = finishing(() => commit("bot.setting.undo", payload));
  if (undone.receipt.status === "refused") {
    throw new BotError("invalid", asMessage(undone.receipt.error ?? SETTING_NOTHING_TO_UNDO));
  }
}

/**
 * Puts the file back that the line `change` says another bot changed, while it is as that change
 * left it; or why it was left as it is. The line is marked after it, by `setting.undo`.
 */
export function putOtherBack(
  record: EngineRecord,
  botsRoot: string,
  { changeId, setting }: SettingLine,
  at: number,
): NotPutBack | undefined {
  const kept = record.readers()["bot.setting.change"]?.({ changeId });
  if (kept === undefined || !("value" in kept)) return { reason: SETTING_NOTHING_TO_UNDO };
  const change = kept.value as SettingChange;
  const { refused, own } = checkFolder(record, botsRoot, otherFileBot(setting));
  if (refused !== undefined) return { reason: refused };
  const writing = (write: string) =>
    void record.commit({
      id: `bot.setting.undoing:${changeId}:${randomUUID()}`,
      kind: "bot.setting.undoing",
      payload: { changeId, write },
      at,
    });
  try {
    finishing(() => putBack(botsRoot, change, writing, own));
  } catch (error) {
    if (error instanceof UndoUnfinished)
      return { reason: SETTING_UNDO_UNFINISHED, kind: "undo-unfinished" };
    if (error instanceof BotError) return { reason: error.message };
    throw error;
  }
  return undefined;
}
