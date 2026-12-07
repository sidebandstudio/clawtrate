import { cutAtWord } from "../tasks/commands.ts";
import { afterValues, paging, PREVIEW_MAX_CHARS } from "../tasks/state.ts";
import type { Payload, Reader } from "../types.ts";
import { toCheckIn, toRun, type CheckIn, type ListedCheckIn } from "./state.ts";

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** A check-in as a client sees it: no next run while it is off. */
const listed = (checkIn: CheckIn): CheckIn =>
  checkIn.enabled ? checkIn : { ...checkIn, nextRunAt: null };

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

export const CHECKIN_READERS: Record<string, Reader> = {
  /**
   * A page of the check-ins, or of one bot's, oldest first, each with its text cut to a preview;
   * `next` is the cursor of the page after, or null.
   */
  "checkins.list"(db, payload) {
    const botId = payload.botId === undefined ? null : text(payload, "botId");
    const pages = paging(payload);
    if (botId === undefined || pages === undefined) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT * FROM check_ins WHERE (? IS NULL OR bot_id = ?)
           AND (? IS NULL OR created_at > ? OR (created_at = ? AND id > ?))
         ORDER BY created_at, id LIMIT ?`,
      )
      .all(botId, botId, ...afterValues(pages.after), pages.limit + 1);
    const checkIns = rows.slice(0, pages.limit).map((row): ListedCheckIn => {
      const { text: whole, ...rest } = listed(toCheckIn(row));
      return { ...rest, preview: cutAtWord(oneLine(whole), PREVIEW_MAX_CHARS) };
    });
    const last = checkIns.at(-1);
    const more = rows.length > pages.limit && last !== undefined;
    return { value: { checkIns, next: more ? { at: last.createdAt, id: last.id } : null } };
  },

  /** One check-in whole. */
  "checkin.get"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const row =
      checkInId === undefined
        ? undefined
        : db.prepare("SELECT * FROM check_ins WHERE id = ?").get(checkInId);
    if (row === undefined) return { refused: "That check-in does not exist." };
    return { value: listed(toCheckIn(row)) };
  },

  /**
   * A page of one check-in's runs, newest first; `next` is the cursor of the page after, or null.
   * A cursor that is not one of this check-in's runs is refused.
   */
  "checkin.runs"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const pages = paging(payload);
    if (checkInId === undefined || pages === undefined) return { refused: "Bad read." };
    const { after } = pages;
    if (after !== null) {
      const known = db
        .prepare("SELECT 1 FROM check_in_runs WHERE id = ? AND check_in_id = ? AND fired_at = ?")
        .get(after.id, checkInId, after.at);
      if (known === undefined) return { refused: "That run is not in the check-in." };
    }
    const rows = db
      .prepare(
        `SELECT * FROM check_in_runs WHERE check_in_id = ?
           AND (? IS NULL OR fired_at < ? OR (fired_at = ? AND id < ?))
         ORDER BY fired_at DESC, id DESC LIMIT ?`,
      )
      .all(checkInId, ...afterValues(after), pages.limit + 1);
    const runs = rows.slice(0, pages.limit).map(toRun);
    const last = runs.at(-1);
    const more = rows.length > pages.limit && last !== undefined;
    return { value: { runs, next: more ? { at: last.firedAt, id: last.id } : null } };
  },

  /** The scheduler's, never in the scope table: the check-ins on whose next run is at or before `now`. */
  "checkins.due"(db, payload) {
    const { now } = payload;
    if (!Number.isSafeInteger(now)) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT id, next_run_at FROM check_ins
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at, id`,
      )
      .all(now as number);
    return {
      value: rows.map((row) => ({ id: String(row.id), nextRunAt: Number(row.next_run_at) })),
    };
  },
};
