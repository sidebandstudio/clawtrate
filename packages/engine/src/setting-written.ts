// Takes the Undo away from the lines of a bot's changes to one of Clawtrate's settings
// (`setting-changes.ts`) that a newer write of the same setting comes after. Its own module, with
// nothing of the settings' table, so each setting's own command can call it.
import type { NewEvent, StateView } from "./types.ts";

/** Why an Undo is refused once the setting was changed again. */
export const SETTING_CHANGE_CHANGED_SINCE =
  "That was changed again since, so it was left as it is.";

/** A setting's key, as a line names it: its id and what it is of, "new-bots-start:codex". */
export const settingKey = (setting: string, of: string) => `${setting}:${of}`;

/**
 * What the write `commandId` of the setting `key` adds to its commit: every line of it not undone
 * that no newer write came after yet is replaced by it, in the line's own task, so an open chat
 * takes its Undo away too. Each setting's own command calls it, whoever sent the write. A change's
 * own line comes with its write, so it is never one of them.
 */
export const settingWritten = (state: StateView, key: string, commandId: string): NewEvent[] =>
  state.settingLinesOpen(key).map(({ messageId, taskId }) => ({
    kind: "setting.replaced",
    taskId,
    payload: { messageId, by: commandId },
  }));
