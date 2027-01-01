// The bots someone besides the original owner deleted, for the owner to be told of once and to read
// again (`bots.deleted`): the bot's name then, who deleted it or else the device it came from, when,
// and whether its folder went too. Kept from the first other person on, never of what the owner
// deleted, and never while nobody else uses the engine. And the deleted bots that can be put back,
// whoever deleted them (`bots.removed`): each whose folder is still there.
import type { DatabaseSync } from "node:sqlite";
import type { Command, NewEvent, Payload, Projector, StateView } from "../types.ts";
import { nobodysDevice, type NobodysDevice } from "../turns/sender.ts";
import { pausedWith } from "../checkins/helper.ts";
import type { DeletedBots, RemovedBot, RemovedBots } from "../wire/frames.ts";
import { isOffered } from "../wire/frames.ts";
import { removedThere } from "./index.ts";

/** The most that stay kept once the owner was told of them, the newest. */
const KEPT_MAX = 50;
/**
 * How long one whose folder was kept isn't answered yet: an app that deletes a bot for good asks for
 * its folder to go right after the bot, and what is said is what came of both.
 */
const SETTLES_MS = 10_000;

/** Who sent a delete, as its file work carries it to its report; a device only for nobody known. */
export interface DeletedBy extends NobodysDevice {
  owner?: true;
  person?: string;
}

/** `by`, for the file work of a client's delete on an engine with a team. */
export function deletedBy(state: StateView, command: Pick<Command, "from">): { by?: DeletedBy } {
  const { from } = command;
  if (from === undefined || !state.team()) return {};
  const { owner, person } = from;
  if (owner) return { by: { owner: true } };
  return { by: person === undefined ? nobodysDevice(state, command) : { person } };
}

/** What a delete that is done now keeps, beside the events of its report. */
export function botsDeleted(
  state: StateView,
  command: Pick<Command, "payload">,
  events: readonly NewEvent[],
): NewEvent[] {
  const by = command.payload.by as DeletedBy | undefined;
  if (by === undefined || by.owner || !state.severalPeople()) return [];
  return events.flatMap(({ kind, payload }) => {
    const removed = kind === "bot.settled" && payload.status === "removed";
    // One that had no folder was told of as it was removed.
    if (!removed && !(kind === "bot.purged" && payload.folder !== undefined)) return [];
    const bot = state.bot(String(payload.botId));
    if (bot === undefined) return [];
    const folder: DeletedRow["folder"] = !removed ? "gone" : payload.entry === null ? "" : "kept";
    const { id: botId, botSequence, name } = bot;
    return [{ kind: "bot.deleted", payload: { botId, botSequence, name, by, folder } }];
  });
}

interface DeletedRow {
  id: number;
  botId: string;
  name: string;
  person: string | null;
  device: { id: string; name: string } | null;
  /** Kept, or gone too; empty for a bot that had none any more. */
  folder: "kept" | "gone" | "";
  at: number;
  told: boolean;
}

/** A deleted bot with a folder, and what of it stays off when it is put back. */
export interface RemovedRow {
  botId: string;
  name: string;
  entry: string;
  at: number;
  /** How many routines its delete paused. */
  routines: number;
  /** The other bots' routines its delete paused with it, as it was a helper in their teams. */
  teamRoutines: NonNullable<RemovedBot["teamRoutines"]>;
  /** It had access to an account, or a Slack or Discord link, which its delete ended. */
  accounts: boolean;
  links: boolean;
}

export interface DeletedView {
  /** Each kept delete, newest first. */
  deletedBots(): DeletedRow[];
  /** Each deleted bot whose folder was kept and has no work waiting, newest first. */
  removedBots(): RemovedRow[];
}

/** What a bot's delete ended that putting it back doesn't bring, under this and its id. */
const ENDED = "removed-access:";

/** Called in the delete's own commit, before its access and links go. */
export function keepEnded(db: DatabaseSync, botId: string): void {
  const had = (table: string) =>
    db.prepare(`SELECT 1 FROM ${table} WHERE bot_id = ? LIMIT 1`).get(botId) !== undefined;
  const ended = [
    ...(had("connection_grants") ? ["accounts"] : []),
    ...(had("chat_links") ? ["links"] : []),
  ];
  forgetEnded(db, botId);
  if (ended.length > 0)
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(ENDED + botId, ended.join(" "));
}

export const forgetEnded = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(ENDED + botId);

export const deletedView = (db: DatabaseSync): DeletedView => ({
  deletedBots: () =>
    db
      .prepare("SELECT * FROM deleted_bots ORDER BY sequence DESC")
      .all()
      .map((row) => ({
        id: Number(row.sequence),
        botId: String(row.bot_id),
        name: String(row.name),
        person: row.person_id === "" ? null : String(row.person_id),
        device:
          row.device_id === ""
            ? null
            : { id: String(row.device_id), name: String(row.device_name) },
        folder: String(row.folder) as DeletedRow["folder"],
        at: Number(row.deleted_at),
        told: row.told === 1,
      })),
  removedBots: () =>
    db
      .prepare(
        `SELECT id, name, agent, removed_entry,
           (SELECT COUNT(*) FROM check_ins WHERE bot_id = bots.id
              AND paused_reason = 'bot-removed' AND removed_at IS NULL) AS routines,
           (SELECT value FROM meta WHERE key = '${ENDED}' || bots.id) AS ended
         FROM bots WHERE status = 'removed' AND removed_entry IS NOT NULL AND pending = 0`,
      )
      .all()
      .filter((row) => isOffered(String(row.agent)))
      .map((row) => {
        const entry = String(row.removed_entry);
        const ended = String(row.ended ?? "").split(" ");
        return {
          ...{ botId: String(row.id), name: String(row.name), entry },
          at: Number(entry.split("-").at(-1)),
          routines: Number(row.routines),
          teamRoutines: pausedWith(db, String(row.id), entry),
          ...{ accounts: ended.includes("accounts"), links: ended.includes("links") },
        };
      })
      .sort((a, b) => b.at - a.at),
});

/** The deleted bots that can be put back now: the folder of each is still there. */
export const canPutBack = (state: StateView, botsRoot: string): RemovedRow[] =>
  state.removedBots().filter(({ entry }) => removedThere(botsRoot, entry));

/** `bots.removed`. What a bot had of the owner's accounts and links is for the owner alone. */
export function removedBots(
  state: StateView,
  botsRoot: string,
  now: number,
  owner: boolean,
): RemovedBots {
  const bots = canPutBack(state, botsRoot).map(
    ({ botId, name, at, routines, teamRoutines, accounts, links }) => ({
      ...{ botId, name, at, routines },
      ...(teamRoutines.length > 0 && { teamRoutines }),
      ...(owner && accounts && { accounts: true as const }),
      ...(owner && links && { links: true as const }),
    }),
  );
  // One deleted for good is among them until its folder has gone too.
  return { bots, ...(bots.some(({ at }) => at > now - SETTLES_MS) && { wait: true as const }) };
}

/** `bots.deleted`, for the owner alone. A device goes by its name now, or once gone by the one then. */
export function deletedBots(state: StateView, now: number): DeletedBots {
  const rows = state.deletedBots();
  const settled = rows.filter(
    ({ folder, at, botId }) =>
      folder !== "kept" || (at <= now - SETTLES_MS && !state.botWorkWaiting(botId)),
  );
  const bots = settled.map(({ id, botId, name, person, device, folder, at, told }) => {
    const by = person === null ? undefined : state.person(person)?.name;
    const from = device === null ? undefined : (state.deviceName(device.id) ?? device.name);
    return {
      id,
      botId,
      name,
      at,
      ...(folder === "gone" && { forGood: true as const }),
      ...(folder === "kept" && { folderKept: true as const }),
      ...(by && { by }),
      ...(from && { device: from }),
      ...(told && { told: true as const }),
    };
  });
  return { bots, ...(settled.length < rows.length && { wait: true as const }) };
}

/** The owner was told of these, by the ids they were answered with. */
export function deletedSaid(db: DatabaseSync, ids: readonly number[]): void {
  const said = db.prepare("UPDATE deleted_bots SET told = 1 WHERE sequence = ?");
  for (const id of ids) said.run(id);
}

/** A bot put back from its kept folder is no deleted one. */
export const forgetDeleted = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM deleted_bots WHERE bot_id = ? AND folder = 'kept'").run(botId);

export const DELETED_PROJECTORS: Record<string, Projector> = {
  /** Its folder gone too is told anew, in the place of the same person's delete that kept it. */
  "bot.deleted"(db, { payload, occurredAt, sequence }) {
    const { botId, botSequence, name, by, folder } = payload as Payload & { by: DeletedBy };
    db.prepare(
      `INSERT INTO deleted_bots
         (bot_id, bot_sequence, name, person_id, device_id, device_name, folder, deleted_at, sequence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (bot_id, bot_sequence, person_id, device_id) DO UPDATE SET
         folder = excluded.folder, deleted_at = excluded.deleted_at,
         sequence = excluded.sequence, told = 0 WHERE folder = 'kept'`,
    ).run(
      String(botId),
      Number(botSequence),
      String(name),
      by.person ?? "",
      by.device ?? "",
      by.deviceName ?? "",
      String(folder),
      occurredAt,
      sequence,
    );
    db.prepare(
      `DELETE FROM deleted_bots WHERE told = 1 AND sequence NOT IN
         (SELECT sequence FROM deleted_bots ORDER BY sequence DESC LIMIT ?)`,
    ).run(KEPT_MAX);
  },
};
