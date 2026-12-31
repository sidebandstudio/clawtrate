// The engine's own settings, which are no bot's: one row, and the shell's `settings`.
import type { DatabaseSync } from "node:sqlite";
import {
  TURN_LIMIT_DEFAULT_MINUTES,
  TURN_LIMIT_MAX_MINUTES,
  TURN_LIMIT_MIN_MINUTES,
  type EngineSettings,
} from "./wire/frames.ts";
import { readMeta, writeMeta } from "./schema.ts";
import { settingKey, settingWritten } from "./setting-written.ts";
import { t3Changed } from "./t3code/record.ts";
import type { Decider, Projector } from "./types.ts";

export interface SettingsView {
  settings(): EngineSettings;
}

/** Why a turn limit is refused, in the engine's words. */
export const TURN_LIMIT_REFUSED = `The turn limit is whole minutes from ${TURN_LIMIT_MIN_MINUTES} to ${TURN_LIMIT_MAX_MINUTES}.`;

/** Why a turn of the T3 Code switch is refused: only the owner turns it (#49). */
export const T3_CODE_OWNER_ONLY = "Only the owner can turn this on or off.";

/** Where the choice of OpenCode's free models is kept, once it is made. */
const FREE_MODELS = "free_models";
/** Where it is kept that the computer may sleep while a bot works (#6095), once that is chosen. */
const MAY_SLEEP = "may_sleep";

/** The settings as kept; the defaults where the row has none. */
export function readSettings(db: DatabaseSync): EngineSettings {
  const row = db.prepare("SELECT turn_limit_minutes, t3_code FROM settings WHERE id = 1").get();
  return {
    turnLimitMinutes: Number(row?.turn_limit_minutes ?? TURN_LIMIT_DEFAULT_MINUTES),
    ...(row?.t3_code === 1 && { t3Code: true as const }),
    ...(readMeta(db, FREE_MODELS) !== undefined && {
      freeModels: true as const,
      canResetFreeModels: true as const,
    }),
    // On until turned off: the server says so to an app where the host can hold it (`shellFrame`).
    ...(readMeta(db, MAY_SLEEP) !== undefined && { staysAwake: false as const }),
  };
}

export const settingsView = (db: DatabaseSync): SettingsView => ({
  settings: () => readSettings(db),
});

const isTurnLimit = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= TURN_LIMIT_MIN_MINUTES &&
  (value as number) <= TURN_LIMIT_MAX_MINUTES;

export const SETTINGS_DECIDERS: Record<string, Decider> = {
  /**
   * Each setting given, checked; one that is as it was writes nothing. T3 Code's switch is turned
   * only by the original owner, by their credential or on a device they marked as theirs
   * (`Command.from.owner`), or by the engine itself once the owner allowed it on its card.
   */
  "settings.set"(state, command) {
    const { turnLimitMinutes, t3Code, freeModels, resetFreeModels, staysAwake } = command.payload;
    if (resetFreeModels !== undefined && (resetFreeModels !== true || freeModels !== undefined))
      return { refused: "Choose whether to use free models or ask again." };
    if (freeModels !== undefined && freeModels !== true)
      return { refused: "The free models can only be chosen." };
    if (
      turnLimitMinutes === undefined &&
      t3Code === undefined &&
      freeModels === undefined &&
      resetFreeModels === undefined &&
      staysAwake === undefined
    )
      return { refused: TURN_LIMIT_REFUSED };
    if (turnLimitMinutes !== undefined && !isTurnLimit(turnLimitMinutes))
      return { refused: TURN_LIMIT_REFUSED };
    if (t3Code !== undefined && typeof t3Code !== "boolean")
      return { refused: "T3 Code is on or off." };
    if (staysAwake !== undefined && typeof staysAwake !== "boolean")
      return { refused: "Staying awake is on or off." };
    if (t3Code !== undefined && command.from !== undefined && !command.from.owner)
      return { refused: T3_CODE_OWNER_ONLY };
    const now = state.settings();
    const seen = command.payload.seenTurnLimitMinutes;
    if (turnLimitMinutes !== undefined && seen !== undefined) {
      if (!isTurnLimit(seen)) return { refused: TURN_LIMIT_REFUSED };
      if (seen !== now.turnLimitMinutes && turnLimitMinutes !== now.turnLimitMinutes) {
        const minutes = now.turnLimitMinutes;
        return {
          refused: `The reply limit changed to ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Check the current limit and try again.`,
        };
      }
    }
    const changed = {
      ...(turnLimitMinutes !== undefined &&
        now.turnLimitMinutes !== turnLimitMinutes && { turnLimitMinutes }),
      ...(t3Code !== undefined && (now.t3Code === true) !== t3Code && { t3Code }),
      ...(freeModels === true && now.freeModels !== true && { freeModels }),
      ...(resetFreeModels === true && now.freeModels === true && { resetFreeModels }),
      ...(staysAwake !== undefined && (now.staysAwake !== false) !== staysAwake && { staysAwake }),
    };
    if (Object.keys(changed).length === 0) return { events: [], effects: [] };
    // A bot's line of an earlier change of the limit loses its Undo.
    const replaced =
      changed.turnLimitMinutes === undefined
        ? []
        : settingWritten(state, settingKey("turn-limit", "every-bot"), command.id);
    // Off, nothing sent there is asked about any more, also once it is on again.
    const watched = changed.t3Code === false ? state.t3Watched() : [];
    return {
      events: [
        { kind: "settings.changed", payload: changed },
        ...watched.map((row) => t3Changed(row, { watch: "ended" })),
        ...replaced,
      ],
      effects: [],
    };
  },
};

export const SETTINGS_PROJECTORS: Record<string, Projector> = {
  /** Each setting the event names, and no other. */
  "settings.changed"(db, event) {
    const now = readSettings(db);
    const { turnLimitMinutes, t3Code, freeModels, resetFreeModels, staysAwake } = event.payload;
    if (resetFreeModels === true) db.prepare("DELETE FROM meta WHERE key = ?").run(FREE_MODELS);
    if (freeModels === true) writeMeta(db, FREE_MODELS, 1);
    if (staysAwake === true) db.prepare("DELETE FROM meta WHERE key = ?").run(MAY_SLEEP);
    if (staysAwake === false) writeMeta(db, MAY_SLEEP, 1);
    db.prepare(
      `INSERT INTO settings (id, turn_limit_minutes, t3_code) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET turn_limit_minutes = excluded.turn_limit_minutes,
         t3_code = excluded.t3_code`,
    ).run(
      Number(turnLimitMinutes ?? now.turnLimitMinutes),
      (typeof t3Code === "boolean" ? t3Code : now.t3Code === true) ? 1 : 0,
    );
  },
};
