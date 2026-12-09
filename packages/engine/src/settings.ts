// The engine's own settings, which are no bot's: one row, and the shell's `settings`.
import type { DatabaseSync } from "node:sqlite";
import {
  TURN_LIMIT_DEFAULT_MINUTES,
  TURN_LIMIT_MAX_MINUTES,
  TURN_LIMIT_MIN_MINUTES,
  type EngineSettings,
} from "./wire/frames.ts";
import type { Decider, Projector } from "./types.ts";

export interface SettingsView {
  settings(): EngineSettings;
}

/** Why a turn limit is refused, in the engine's words. */
export const TURN_LIMIT_REFUSED = `The turn limit is whole minutes from ${TURN_LIMIT_MIN_MINUTES} to ${TURN_LIMIT_MAX_MINUTES}.`;

/** The settings as kept; the defaults where the row has none. */
export function readSettings(db: DatabaseSync): EngineSettings {
  const row = db.prepare("SELECT turn_limit_minutes FROM settings WHERE id = 1").get();
  return { turnLimitMinutes: Number(row?.turn_limit_minutes ?? TURN_LIMIT_DEFAULT_MINUTES) };
}

export const settingsView = (db: DatabaseSync): SettingsView => ({
  settings: () => readSettings(db),
});

const isTurnLimit = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= TURN_LIMIT_MIN_MINUTES &&
  (value as number) <= TURN_LIMIT_MAX_MINUTES;

export const SETTINGS_DECIDERS: Record<string, Decider> = {
  /** Each setting given, checked; one that is as it was writes nothing. */
  "settings.set"(state, command) {
    const { turnLimitMinutes } = command.payload;
    if (!isTurnLimit(turnLimitMinutes)) return { refused: TURN_LIMIT_REFUSED };
    if (state.settings().turnLimitMinutes === turnLimitMinutes) return { events: [], effects: [] };
    return { events: [{ kind: "settings.changed", payload: { turnLimitMinutes } }], effects: [] };
  },
};

export const SETTINGS_PROJECTORS: Record<string, Projector> = {
  "settings.changed"(db, event) {
    db.prepare(
      `INSERT INTO settings (id, turn_limit_minutes) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET turn_limit_minutes = excluded.turn_limit_minutes`,
    ).run(Number(event.payload.turnLimitMinutes));
  },
};
