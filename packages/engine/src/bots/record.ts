// The list of bots in the record. A command changes a row in its transaction and queues the file
// work; the work's report (`bot.settle`) settles the row. A row never shows a file change that has
// not happened: a new bot is `creating` until its folder is made, and a change is counted in
// `pending` until it is written.
import type { DatabaseSync } from "node:sqlite";
import type {
  Command,
  Decider,
  Decision,
  NewEffect,
  NewEvent,
  Payload,
  Projector,
  StoredEvent,
} from "../types.ts";
import {
  AGENTS,
  checkName,
  checkOneOf,
  checkPicture,
  checkSetting,
  folderFor,
  PERMISSIONS,
  PICTURE_MAX_BYTES,
  type Bot,
  type BotAgent,
  type BotPermissions,
  type BotPicture,
  type PictureInput,
} from "./bot.ts";
import { BotError, isDeviceName } from "./files.ts";

export type BotStatus = "creating" | "ready" | "failed" | "removed";

export interface BotRow {
  id: string;
  name: string;
  picture: BotPicture | null;
  agent: BotAgent;
  model: string | null;
  effort: string | null;
  permissions: BotPermissions;
  createdAt: number;
  status: BotStatus;
  /** Why the last file work for this bot failed; null once one succeeds. */
  failure: string | null;
  /** The bot's entry in `.removed` while it is removed; null when it had no folder to move. */
  removedEntry: string | null;
  /** Changes asked for whose file work has not settled yet. */
  pending: number;
}

export interface BotView {
  bot(id: string): BotRow | undefined;
  bots(): BotRow[];
  /** Whether file work queued for the bot has not settled yet. */
  botWorkWaiting(id: string): boolean;
  /** Whether a turn of one of the bot's tasks is queued or running. */
  botTurnRunning(id: string): boolean;
}

type Row = Record<string, unknown>;

const toBot = (row: Row): BotRow => ({
  id: String(row.id),
  name: String(row.name),
  picture: JSON.parse(String(row.picture_json)) as BotPicture | null,
  agent: String(row.agent) as BotAgent,
  model: row.model === null ? null : String(row.model),
  effort: row.effort === null ? null : String(row.effort),
  permissions: String(row.permissions) as BotPermissions,
  createdAt: Number(row.created_at),
  status: String(row.status) as BotStatus,
  failure: row.failure === null ? null : String(row.failure),
  removedEntry: row.removed_entry === null ? null : String(row.removed_entry),
  pending: Number(row.pending),
});

/** Every bot, oldest first. */
export function listBotRows(db: DatabaseSync): BotRow[] {
  return db.prepare("SELECT * FROM bots ORDER BY created_at, id").all().map(toBot);
}

export function botView(db: DatabaseSync): BotView {
  return {
    bot(id) {
      const row = db.prepare("SELECT * FROM bots WHERE id = ?").get(id);
      return row === undefined ? undefined : toBot(row);
    },
    bots: () => listBotRows(db),
    botWorkWaiting(id) {
      const row = db
        .prepare(
          `SELECT 1 FROM effects WHERE status IN ('pending', 'running') AND kind LIKE 'bot.%'
             AND json_extract(payload_json, '$.botId') = ?`,
        )
        .get(id);
      return row !== undefined;
    },
    botTurnRunning(id) {
      const row = db
        .prepare(
          `SELECT 1 FROM effects JOIN tasks ON tasks.id = effects.task_id
           WHERE effects.kind = 'turn.start' AND effects.status IN ('pending', 'running')
             AND tasks.bot_id = ?`,
        )
        .get(id);
      return row !== undefined;
    },
  };
}

/** The work a bot's effect does; its report names it. */
export type BotWork = "create" | "change" | "remove" | "restore" | "purge";

/** The largest picture, as base64, a command takes; checked before it is decoded or stored. */
const PICTURE_MAX_BASE64 = Math.ceil(PICTURE_MAX_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A picture as a command or an effect carries it: `{ bytes }` in base64, a description, or null. */
export function pictureInput(value: unknown): PictureInput | null {
  if (value === null || value === undefined) return null;
  if (isObject(value) && "bytes" in value) {
    const { bytes } = value;
    if (typeof bytes !== "string" || !BASE64.test(bytes) || Object.keys(value).length !== 1) {
      throw new BotError("invalid", "a picture's bytes are base64");
    }
    if (bytes.length > PICTURE_MAX_BASE64)
      throw new BotError("too-large", "the picture is too large");
    return { bytes: new Uint8Array(Buffer.from(bytes, "base64")) };
  }
  if (isObject(value)) return { creature: value.creature, colour: value.colour } as PictureInput;
  throw new BotError("invalid", "a picture is bytes or a description");
}

/** A BotError's message as a sentence for a person. */
export const sentence = (message: string): string =>
  `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;

const NOTHING: Decision = { events: [], effects: [] };

function decide(run: () => Decision): Decision {
  try {
    return run();
  } catch (error) {
    if (error instanceof BotError) return { refused: sentence(error.message) };
    throw error;
  }
}

const botIdOf = (command: Command): string => {
  const { botId } = command.payload;
  if (typeof botId !== "string") throw new BotError("invalid", "a bot is named by its id");
  return botId;
};

/** The first id from the name that no row has, removed and failed bots included. */
function freeId(taken: (id: string) => boolean, name: string): string {
  const base = folderFor(name);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!isDeviceName(id) && !taken(id)) return id;
  }
}

/** A change to a bot in the state given: one `bot.requested` and its effect. */
function request(
  row: BotRow | undefined,
  statuses: readonly BotStatus[],
  effect: (row: BotRow) => NewEffect,
): Decision {
  if (row === undefined) return { refused: "That bot does not exist." };
  if (!statuses.includes(row.status)) return { refused: `That bot is ${row.status}.` };
  return {
    events: [{ kind: "bot.requested", payload: { botId: row.id } }],
    effects: [effect(row)],
  };
}

function settled(payload: Payload): Decision {
  return { events: [{ kind: "bot.settled", payload }], effects: [] };
}

const botFields = (bot: Bot) => ({
  name: bot.name,
  picture: bot.picture,
  agent: bot.agent,
  model: bot.model,
  effort: bot.effort,
  permissions: bot.permissions,
});

export const BOT_DECIDERS: Record<string, Decider> = {
  "bot.create": (state, command) =>
    decide(() => {
      const { payload } = command;
      const name = checkName(payload.name);
      if (typeof payload.job !== "string") throw new BotError("invalid", "a bot's job is text");
      const picture = pictureInput(payload.picture);
      const bot: Bot = {
        id: freeId((id) => state.bot(id) !== undefined, name),
        name,
        picture: picture === null ? null : checkPicture(picture).picture,
        agent: checkOneOf(AGENTS, payload.agent, "agent"),
        model: checkSetting(payload.model ?? null, "model"),
        effort: checkSetting(payload.effort ?? null, "effort"),
        permissions: checkOneOf(PERMISSIONS, payload.permissions ?? "full", "permissions"),
        createdAt: command.at,
      };
      const work = { ...bot, botId: bot.id, job: payload.job, picture: payload.picture ?? null };
      return {
        events: [{ kind: "bot.reserved", payload: { bot } }],
        effects: [{ kind: "bot.create", payload: work }],
        made: [bot.id],
      };
    }),

  "bot.rename": (state, command) =>
    decide(() => {
      const name = checkName(command.payload.name);
      return request(state.bot(botIdOf(command)), ["ready"], (row) => ({
        kind: "bot.change",
        payload: { botId: row.id, change: { name } },
      }));
    }),

  "bot.update": (state, command) =>
    decide(() => {
      const { payload } = command;
      const change: Payload = {};
      if ("agent" in payload) change.agent = checkOneOf(AGENTS, payload.agent, "agent");
      if ("model" in payload) change.model = checkSetting(payload.model, "model");
      if ("effort" in payload) change.effort = checkSetting(payload.effort, "effort");
      if ("permissions" in payload) {
        change.permissions = checkOneOf(PERMISSIONS, payload.permissions, "permissions");
      }
      if (Object.keys(change).length === 0) return { refused: "Nothing to change." };
      return request(state.bot(botIdOf(command)), ["ready"], (row) => ({
        kind: "bot.change",
        payload: { botId: row.id, change },
      }));
    }),

  "bot.picture": (state, command) =>
    decide(() => {
      const { picture = null } = command.payload;
      const input = pictureInput(picture);
      if (input !== null) checkPicture(input);
      return request(state.bot(botIdOf(command)), ["ready"], (row) => ({
        kind: "bot.picture",
        payload: { botId: row.id, picture },
      }));
    }),

  "bot.file.write": (state, command) =>
    decide(() => {
      const { name, text, hash } = command.payload;
      if (typeof name !== "string" || typeof text !== "string") {
        throw new BotError("invalid", "a file is a name and its text");
      }
      if (hash !== null && typeof hash !== "string") {
        throw new BotError("invalid", "the hash is the one the file was read with, or null");
      }
      return request(state.bot(botIdOf(command)), ["ready"], (row) => ({
        kind: "bot.file.write",
        payload: { botId: row.id, name, text, hash },
      }));
    }),

  "bot.remove": (state, command) =>
    decide(() => {
      const botId = botIdOf(command);
      if (state.botTurnRunning(botId)) {
        return { refused: "That bot is working on a task. Stop it first." };
      }
      return request(state.bot(botId), ["ready", "failed"], (row) => ({
        kind: "bot.remove",
        payload: { botId: row.id, at: command.at },
      }));
    }),

  "bot.restore": (state, command) =>
    decide(() => {
      const row = state.bot(botIdOf(command));
      if (row?.status === "removed" && row.removedEntry === null) {
        return { refused: "That bot had no folder to put back." };
      }
      return request(row, ["removed"], ({ id, removedEntry }) => ({
        kind: "bot.restore",
        payload: { botId: id, entry: removedEntry },
      }));
    }),

  "bot.purge": (state, command) =>
    decide(() =>
      request(state.bot(botIdOf(command)), ["removed"], ({ id, removedEntry }) => ({
        kind: "bot.purge",
        payload: { botId: id, entry: removedEntry },
      })),
    ),

  /** The report of a bot's file work. Never refused, so the work is never run again. */
  "bot.settle"(state, command) {
    const { botId, work, ok, bot, entry, reason } = command.payload as {
      botId: string;
      work: BotWork;
      ok: boolean;
      bot?: Bot;
      entry?: string | null;
      reason?: string;
    };
    const row = state.bot(botId);
    if (row === undefined) return NOTHING;
    const failure = ok ? null : (reason ?? "The bot's files could not be changed.");
    if (work === "create") {
      if (row.status !== "creating") return NOTHING;
      return settled(ok ? { botId, status: "ready", bot } : { botId, status: "failed", failure });
    }
    if (work === "purge" && ok) {
      return { events: [{ kind: "bot.purged", payload: { botId } }], effects: [] };
    }
    const patch: Payload = { botId, done: 1, failure };
    if (ok && bot !== undefined) patch.bot = bot;
    if (ok && work === "remove") Object.assign(patch, { status: "removed", entry: entry ?? null });
    if (ok && work === "restore") Object.assign(patch, { status: "ready", entry: null });
    return settled(patch);
  },

  /**
   * At start, the bots root as found (`found`, the valid bots; `present`, every folder) against
   * the rows. A row whose work is still queued is left to it. Nothing is deleted.
   */
  "bot.check"(state, command) {
    const found = command.payload.found as Bot[];
    const present = new Set(command.payload.present as string[]);
    const unknown = new Map(found.map((bot) => [bot.id, bot]));
    const events: NewEvent[] = [];
    for (const row of state.bots()) {
      const bot = unknown.get(row.id);
      unknown.delete(row.id);
      if (state.botWorkWaiting(row.id)) continue;
      let patch: Payload = {};
      if ((row.status === "creating" || row.status === "failed") && bot !== undefined) {
        patch = { status: "ready", bot, failure: null };
      } else if (row.status === "creating") {
        patch = {
          status: "failed",
          failure: "The engine stopped before the bot's folder was made.",
        };
      } else if (row.status === "ready" && !present.has(row.id)) {
        patch = { status: "failed", failure: "The bot's folder is missing." };
      }
      if (Object.keys(patch).length > 0 || row.pending > 0) {
        events.push({
          kind: "bot.settled",
          payload: { botId: row.id, done: row.pending, ...patch },
        });
      }
    }
    for (const bot of unknown.values()) events.push({ kind: "bot.adopted", payload: { bot } });
    return { events, effects: [] };
  },
};

const insertBot = (db: DatabaseSync, bot: Bot, status: BotStatus): void => {
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, model, effort, permissions, created_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    bot.id,
    bot.name,
    JSON.stringify(bot.picture),
    bot.agent,
    bot.model,
    bot.effort,
    bot.permissions,
    bot.createdAt,
    status,
  );
};

const botOf = (event: StoredEvent): Bot => event.payload.bot as Bot;

export const BOT_PROJECTORS: Record<string, Projector> = {
  "bot.reserved": (db, event) => insertBot(db, botOf(event), "creating"),
  "bot.adopted": (db, event) => insertBot(db, botOf(event), "ready"),
  "bot.requested"(db, event) {
    db.prepare("UPDATE bots SET pending = pending + 1 WHERE id = ?").run(
      String(event.payload.botId),
    );
  },
  "bot.settled"(db, event) {
    const { payload } = event;
    const id = String(payload.botId);
    if (payload.bot !== undefined) {
      const fields = botFields(botOf(event));
      db.prepare(
        `UPDATE bots SET name = ?, picture_json = ?, agent = ?, model = ?, effort = ?, permissions = ?
         WHERE id = ?`,
      ).run(
        fields.name,
        JSON.stringify(fields.picture),
        fields.agent,
        fields.model,
        fields.effort,
        fields.permissions,
        id,
      );
    }
    db.prepare(
      `UPDATE bots SET status = COALESCE(?, status), pending = MAX(0, pending - ?),
         failure = CASE WHEN ? THEN ? ELSE failure END,
         removed_entry = CASE WHEN ? THEN ? ELSE removed_entry END
       WHERE id = ?`,
    ).run(
      typeof payload.status === "string" ? payload.status : null,
      Number(payload.done ?? 0),
      "failure" in payload ? 1 : 0,
      typeof payload.failure === "string" ? payload.failure : null,
      "entry" in payload ? 1 : 0,
      typeof payload.entry === "string" ? payload.entry : null,
      id,
    );
  },
  "bot.purged"(db, event) {
    const id = String(event.payload.botId);
    db.prepare("DELETE FROM messages WHERE task_id IN (SELECT id FROM tasks WHERE bot_id = ?)").run(
      id,
    );
    db.prepare("DELETE FROM tasks WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM bots WHERE id = ?").run(id);
  },
};
