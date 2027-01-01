// The words of a bot's own lines on the engine (one it made, its own rename) and when each of their
// parts shows, for any screen: plain text and rules, no React and no DOM, so the phone takes them
// too. The sentences themselves are `engineLineWords`'s; the desktop's lines are `MadeLine` and
// `OwnRenameLine`.
import {
  ENGINE_UNCONFIRMED,
  refusedUndoUnfinished,
  refusedUndoUnknown,
  type Bot,
  type BotBinding,
  type ClawtrateState,
  type ConnectionState,
  type EngineLine,
  type GatewayAccount,
  type LimitLowered,
  type TranscriptItem,
} from "@clawtrate/core";

export const OPEN = "Open";
export const UNDO = "Undo";
/** The rename line's Undo, before the name it puts back. */
export const UNDO_BACK_TO = "Undo: back to ";
/** A refused Undo's words, before the engine's reason. */
export const UNDO_REFUSED = "Undo didn't go through:";

/** The rename line's Undo, whole: "Undo: back to ‹from›". */
export const undoBackWords = (from: string) => `${UNDO_BACK_TO}${from}`;
/** A refused Undo, whole: "Undo didn't go through: ‹reason›". */
export const undoRefusedWords = (reason: string, whole = false) =>
  whole ? reason : `${UNDO_REFUSED} ${reason}`;

/** Whether this connection may change bots: Undo is offered only where it can work. */
export const canChangeBots = (connection: Pick<ConnectionState, "status" | "canManage">): boolean =>
  connection.status === "connected" && connection.canManage;

/**
 * What this view's Undo of a line came to: running (`refused` null), or refused in these words;
 * `again` when pressing it again may work: once what is in its way is deleted
 * (`refusedUndoBlocked`), or as it is (`refusedUndoUnfinished`); `whole` when the words stand by
 * themselves (`refusedUndoUnknown`); and `at`, when that answer came.
 */
export type LineUndo = { refused: string | null; again?: boolean; whole?: boolean; at?: number };

type Made = Extract<EngineLine, { kind: "bot-made" }>;
type Renamed = Extract<EngineLine, { kind: "bot-renamed" }>;

/**
 * What the made line shows. `pressed` is this view's Undo of this line (its `makeId`'s), or null;
 * `bots` the bot list; `canChange` `canChangeBots`. Undo goes while it runs (`removing`); the
 * record's `undone` says the bot was removed, on every device. A refusal is said after the line,
 * and Undo goes; a removal that failed keeps it. Once settled, neither the job nor a button shows.
 */
export function madeLineShows(
  line: Made,
  pressed: LineUndo | null,
  bots: readonly Pick<Bot, "id">[],
  canChange: boolean,
) {
  const removing = !line.undone && pressed !== null && pressed.refused === null;
  const refused = line.undone ? null : (pressed?.refused ?? null);
  const settled = line.undone || removing;
  const listed = bots.some((bot) => bot.id === line.botId);
  return {
    removing,
    refused,
    /** The job it was given, in grey under the line, with "…" when it was cut; a copy got none. */
    job: !settled && line.copyOf === undefined,
    open: !settled && listed,
    undo: !settled && refused === null && canChange,
  };
}

/** The made line's job as it shows: its words, then "…" when they were cut. */
export const madeJobWords = (line: Made) => `${line.job}${line.jobCut ? "…" : ""}`;

/**
 * What the rename line shows. `pressed` is this view's Undo of this line (its `renameId`'s), or
 * null; `bots` the bot list, whose bot's latest rename must be this line's; `canChange`
 * `canChangeBots`.
 */
export function renameLineShows(
  line: Renamed,
  pressed: LineUndo | null,
  bots: readonly Pick<Bot, "id" | "renameId">[],
  canChange: boolean,
) {
  const undoing = !line.undone && pressed !== null && pressed.refused === null;
  const refused = line.undone ? null : (pressed?.refused ?? null);
  const latest = bots.find((bot) => bot.id === line.botId)?.renameId === line.renameId;
  return {
    undoing,
    refused,
    undo: canChange && latest && !line.undone && !undoing && refused === null,
  };
}

type Undoable =
  | Extract<
      EngineLine,
      {
        kind:
          | "skill-learned"
          | "runs-on-changed"
          | "bot-setting-changed"
          | "run-setting-changed"
          | "mac-view-only";
      }
    >
  | LimitLowered
  /** A bot's change to one of the person's settings (`TranscriptItem.settingChange`). */
  | { kind: "setting"; undone: boolean };

/**
 * What a learned skill's row, a bot's move to another model, its change to its own settings, effort,
 * fast mode or one of its limits, or its change to one of the person's settings shows. `pressed` is
 * this view's Undo of this line (its `changeId`'s), or
 * null; `canChange` `canChangeBots`. Undo goes while it runs and once the record says it is undone;
 * a refusal is said after the row, and Undo goes, unless pressing it `again` may work. A skill's
 * row whose line has `noUndo` offers none.
 */
export function skillLineShows(line: Undoable, pressed: LineUndo | null, canChange: boolean) {
  const undoing = !line.undone && pressed !== null && pressed.refused === null;
  const refused = line.undone ? null : (pressed?.refused ?? null);
  const none = line.kind === "skill-learned" && line.noUndo === true;
  const offered = !none && (refused === null || pressed?.again === true);
  return { undoing, refused, undo: canChange && !line.undone && !undoing && offered };
}

export function settingChangeShows(
  change: NonNullable<TranscriptItem["settingChange"]>,
  pressed: LineUndo | null,
  connection: ConnectionState,
) {
  // A setting of one device's app is undone by that device's person, whatever else they may change.
  const may =
    change.yours === undefined
      ? canChangeBots(connection) &&
        (connection.ownersAlone !== true || change.setting === "own-skill")
      : change.yours && connection.status === "connected";
  return skillLineShows(
    { kind: "setting", undone: change.undone },
    pressed,
    may && !change.replaced,
  );
}

export function settingUndoRefusal(error: unknown): LineUndo {
  if (error instanceof Error && error.name === "OutcomeUnknownError")
    return { refused: ENGINE_UNCONFIRMED, whole: true, again: true };
  return {
    refused: error instanceof Error ? error.message : String(error),
    whole: refusedUndoUnknown(error),
    again: refusedUndoUnfinished(error),
  };
}

/**
 * Whether Undo of a bot's change to how hard it thinks would be refused as things are: the level it
 * sets isn't one the bot's model offers now. `bindings` are the bots' own; one that doesn't say its
 * levels says nothing against it.
 */
export function levelGone(
  line: Extract<EngineLine, { kind: "run-setting-changed" }>,
  bindings: readonly Pick<BotBinding, "botId" | "levels">[],
): boolean {
  const levels = bindings.find((each) => each.botId === line.botId)?.levels;
  return line.back !== undefined && levels !== undefined && !levels.includes(line.back);
}

/**
 * What a bot's added subscription's line shows. `pressed` is this view's Undo of this line, or
 * null; `account` the subscription as Settings last read it, undefined when it isn't in the list;
 * `listed` whether that list was read; `bots` how many bots are on it; `canChange`
 * `canChangeBots`; `canSignIn` whether the engine can start its agent's sign-in. Undo goes once the
 * list says it is signed in, a bot is on it or it was removed, as the engine then refuses it; and
 * as a learned skill's does. Sign in shows while the list has it, not signed in, where this
 * connection may sign it in, and goes while Undo runs.
 */
export function addedLineShows(
  line: Extract<EngineLine, { kind: "subscription-added" }>,
  pressed: LineUndo | null,
  account: Pick<GatewayAccount, "ownSignIn" | "homeChanged"> | undefined,
  listed: boolean,
  bots: number,
  canChange: boolean,
  canSignIn: boolean,
) {
  const undoing = !line.undone && pressed !== null && pressed.refused === null;
  const refused = line.undone ? null : (pressed?.refused ?? null);
  const signedIn = account?.ownSignIn === "ready" || account?.ownSignIn === "needs-plan";
  const inUse = listed && (account === undefined || signedIn || bots > 0);
  return {
    undoing,
    refused,
    undo: canChange && !line.undone && !inUse && !undoing && refused === null,
    signIn:
      canChange &&
      canSignIn &&
      !line.undone &&
      !undoing &&
      account?.ownSignIn !== undefined &&
      !signedIn &&
      account.ownSignIn !== "not-found" &&
      !account.homeChanged,
  };
}

type Routine = Extract<EngineLine, { kind: "routine-changed" }>;

/**
 * What a bot's routine line shows. `pressed` is this view's Undo of this line, or null; `now` the
 * time, as a removed routine can be put back only until the line's `until`; `canChange`
 * `canChangeBots`. Undo goes while it runs and once the record says it is undone; a refusal is said
 * after the line, and Undo goes, but for one that says what to delete first (`again`): Undo stays
 * beside it, to press once that is done, and both go at the line's `until`, when deleting it no
 * longer helps.
 */
export function routineLineShows(
  line: Routine,
  pressed: LineUndo | null,
  now: number,
  canChange: boolean,
  latest: boolean,
) {
  const undoing = !line.undone && pressed !== null && pressed.refused === null;
  // An answer may come after the clock last moved.
  const kept = line.until === undefined || Math.max(now, pressed?.at ?? 0) < line.until;
  const blocked = pressed?.again === true;
  const refused = line.undone || (blocked && !kept) ? null : (pressed?.refused ?? null);
  const again = refused === null || blocked;
  return {
    undoing,
    refused,
    undo: canChange && latest && kept && !line.undone && !undoing && again,
  };
}

/**
 * Whether `line` is the last line of a change to its routine in the conversation that shows it:
 * a later change, or the Undo of one, supersedes it, so its Undo would do nothing.
 */
export function lastRoutineLine(
  transcripts: Readonly<Record<string, { items: readonly { engineLine?: EngineLine }[] }>>,
  line: Routine,
): boolean {
  for (const { items } of Object.values(transcripts)) {
    const at = items.findIndex(
      (item) =>
        item.engineLine?.kind === "routine-changed" && item.engineLine.messageId === line.messageId,
    );
    if (at === -1) continue;
    return !items
      .slice(at + 1)
      .some(
        (item) =>
          item.engineLine?.kind === "routine-changed" &&
          item.engineLine.checkInId === line.checkInId,
      );
  }
  return true;
}

/**
 * Whether Routines has a newer change of the line's routine: one made outside this chat leaves no
 * line here. Only what was read on this connection can tell.
 */
export function routineChangedSince(
  { routines: { status, listedOn, routines }, connection }: ClawtrateState,
  line: Routine,
): boolean {
  const change = routines.find((each) => each.id === line.checkInId)?.change;
  return (
    status === "loaded" &&
    listedOn === connection.hello &&
    change !== undefined &&
    line.changeId !== undefined &&
    change !== line.changeId
  );
}
