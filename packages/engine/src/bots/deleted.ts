// The bots someone besides the original owner deleted, for the owner to be told of once and to read
// again (`bots.deleted`): the bot's name then, who deleted it or else the device it came from, when,
// and whether its folder went too. Kept from the first other person on, never of what the owner
// deleted, and never while nobody else uses the engine.
import type { DatabaseSync } from "node:sqlite";
import type { Command, NewEvent, Payload, Projector, StateView } from "../types.ts";
import { nobodysDevice, type NobodysDevice } from "../turns/sender.ts";
import type { DeletedBots } from "../wire/frames.ts";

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

export interface DeletedView {
  /** Each kept delete, newest first. */
  deletedBots(): DeletedRow[];
}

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
});

/** `bots.deleted`, for the owner alone. A device goes by its name now, or once gone by the one then. */
export function deletedBots(state: StateView, now: number): DeletedBots {
  const rows = state.deletedBots();
  const settled = rows.filter(
    ({ folder, at, botId }) =>
      folder !== "kept" || (at <= now - SETTLES_MS && !state.botWorkWaiting(botId)),
  );
  const bots = settled.map(({ id, name, person, device, folder, at, told }) => {
    const by = person === null ? undefined : state.person(person)?.name;
    const from = device === null ? undefined : (state.deviceName(device.id) ?? device.name);
    return {
      id,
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
