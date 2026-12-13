// What became of an `import.start` whose answer never reached the app that sent it, found by the
// command's own id and nothing else: never by time, agent, home or sender. The engine keeps a
// receipt for every command and never prunes one, so the answer outlives a restart and pruning.
//
// `import.started` only reads. `import.settle` decides, once: a start that came first stands, taken
// or refused, and is reported; otherwise a receipt is written for its id as settled, and a start
// arriving under that id later is given that refusal and never runs. Only an id in the start
// format (`START_ID`), which an app makes for each press and shows no other app, can be settled,
// and a settle goes only under the id made from it (`settleIdOf`).
//
// This is `manage`'s authority: holding a start's id is not proof of having sent it. The server
// checks the caller's scopes on every read and every settle, a repeat of one included, before
// anything kept is read; a caller without `manage` is refused as any other caller would be.
import type { Decider, NewEffect, NewEvent, Reader } from "../types.ts";
import { isStartId, MAX_MESSAGE_COMMAND_ID_CHARS, settleIdOf } from "../wire/frames.ts";

/**
 * A start the engine took, with its import; one it refused, with its words; one settled before it
 * came, which never runs; or no receipt yet. No receipt yet is never final: never grounds to say
 * nothing started, nor to offer a fresh start. An id of another kind of command reads as none.
 */
export type ImportStarted =
  | { state: "started"; importId: string }
  | { state: "refused"; refused: string }
  | { state: "settled" }
  | { state: "no-receipt" };

/** The refusal a start settled before it came is given, under its id. */
export const SETTLED_LINE = "That import was settled before it arrived, so it didn't start.";
/**
 * For every target `import.settle` can't settle, the same words whatever is kept under it: another
 * format, malformed, an `effect:` id, its own id, a settle not under the id made from its target
 * (all refused at the server, before the record), or a target held by another kind's receipt
 * (refused here). Apart from "reserved id", which the server gives first, before scopes, to any
 * command sent under a start's or a settle's id for the wrong kind. Neither gives back or changes
 * anything kept.
 */
export const NOT_SETTLEABLE = "That isn't a start that can be settled.";

export const IMPORT_STARTED_READERS: Record<string, Reader> = {
  "import.started"(db, payload) {
    const { commandId } = payload;
    if (
      typeof commandId !== "string" ||
      commandId === "" ||
      commandId.length > MAX_MESSAGE_COMMAND_ID_CHARS
    ) {
      return { refused: "Bad read." };
    }
    const row = db
      .prepare("SELECT kind, status, error, made_json FROM receipts WHERE command_id = ?")
      .get(commandId);
    const answer = (value: ImportStarted) => ({ value });
    if (row?.kind === "import.settled") return answer({ state: "settled" });
    if (row?.kind !== "import.start") return answer({ state: "no-receipt" });
    if (row.status === "refused") {
      return answer({
        state: "refused",
        refused: row.error === null ? "refused" : String(row.error),
      });
    }
    const [importId] = JSON.parse(String(row.made_json)) as string[];
    if (importId === undefined) return { refused: "That start's import can't be read." };
    return answer({ state: "started", importId });
  },
};

const NOTHING: { events: NewEvent[]; effects: NewEffect[] } = { events: [], effects: [] };

export const IMPORT_SETTLE_DECIDERS: Record<string, Decider> = {
  /**
   * Settles a start by its own id: one taken is reported with its import (`made`), never stopped;
   * one refused, or settled before, is left as it is; none yet is settled now (`seal`). No event,
   * no work. A replay of this command under its own id is given the same answer.
   */
  "import.settle"(state, command) {
    const { commandId } = command.payload;
    if (!isStartId(commandId) || command.id !== settleIdOf(commandId)) {
      return { refused: NOT_SETTLEABLE };
    }
    const receipt = state.receipt(commandId);
    if (receipt === undefined) return { ...NOTHING, seal: commandId };
    // A receipt of another kind under it, from a record before these formats: not a start.
    if (receipt.kind !== "import.start" && receipt.kind !== "import.settled") {
      return { refused: NOT_SETTLEABLE };
    }
    if (receipt.kind === "import.start" && receipt.status === "accepted") {
      return { ...NOTHING, made: receipt.made.slice(0, 1) };
    }
    return NOTHING;
  },
};
