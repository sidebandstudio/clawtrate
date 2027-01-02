// The words of deleting a bot (docs/parity.md F-050, F-276, F-464): whether
// Delete is offered, what goes and what stays before anything is removed, and
// what the gateway's answer establishes afterwards. A result says only what
// the answer or the bot list read after it said; a partial cleanup is never
// worded as done.

import {
  canRemoveFolder,
  partialCleanup,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BotEnds,
  type BotRestoreOutcome,
  type BotRoutinesNow,
  type ClawtrateBridge,
  type ConfirmTarget,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import {
  appsGoLine,
  appsStayLine,
  botGoesLine,
  FOLDER_LINE,
  leadLine,
  onlyCopyLine,
  saidElsewhereLine,
  TASKS_LINE,
  TASKS_STAY,
} from "@clawtrate/engine/delete-words";
import { atStart } from "../format.ts";
import { dueWords } from "../routines/words.ts";
import { couldnt } from "../task-menu.ts";

export { appsGoLine, leadLine };

/**
 * Reads where only the newest counts: each call starts one and returns whether it is still the
 * newest, so an answer or a failure of a read a later one superseded is dropped.
 */
export function newestOnly(): () => () => boolean {
  let latest = 0;
  return () => {
    const mine = (latest += 1);
    return () => mine === latest;
  };
}

/** Whether this connection may delete the bot, and if not, why. */
export type DeleteOffer = "main" | "offline" | "needs-admin" | "ready";

export function deleteOffer(
  bot: { isDefault: boolean },
  connection: Pick<ConnectionState, "status" | "canManage">,
): DeleteOffer {
  if (bot.isDefault) return "main";
  if (connection.status !== "connected") return "offline";
  if (!connection.canManage) return "needs-admin";
  return "ready";
}

export const mainBotLine = (name: string) => `${name} is your Main Bot, so it can't be deleted.`;

/** "Also used by Marlow", "Also used by Marlow and Pip", "Also used by Marlow, Pip and 2 more". */
export function sharedLine(
  read: Pick<BotDeleteRead, "sharedWith" | "sharedOmitted">,
): string | null {
  const names = read.sharedWith;
  if (names.length === 0) return read.sharedOmitted > 0 ? "Also used by other bots" : null;
  if (read.sharedOmitted > 0)
    return `Also used by ${names.join(", ")} and ${read.sharedOmitted} more`;
  if (names.length === 1) return `Also used by ${names[0]}`;
  return `Also used by ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export const FOLDER_OPTION = "Also remove this bot's workspace folder";
export const TRASH_LINE =
  "Folders go to the Trash on the gateway's machine. The gateway removes a folder only if no other bot uses it.";

/**
 * Whether the folder box is shown, and why it is disabled. A bot with no creation record has no
 * box: the gateway could be holding another bot under its id by the time the delete lands. On the
 * engine the box has no line: the folder is always the bot's own, and where it goes is said after.
 */
export function folderOption(
  name: string,
  read: Pick<BotDeleteRead, "folder" | "createdAt" | "sharedWith" | "sharedOmitted">,
  /** On the engine, the machine the bot lives on. */
  on?: string,
): { shown: boolean; enabled: boolean; line: string | null } {
  if (read.createdAt === null)
    return {
      shown: false,
      enabled: false,
      line: `The gateway keeps no creation record for ${name}, so Clawtrate asks the gateway to keep its files and workspace folder. You can remove them on the gateway itself.`,
    };
  if (read.folder === "shared") return { shown: true, enabled: false, line: sharedLine(read)! };
  if (read.folder === "unknown")
    return {
      shown: true,
      enabled: false,
      line: "The gateway doesn't say which folders its bots use, so Clawtrate can't offer to remove this one.",
    };
  return {
    shown: true,
    enabled: canRemoveFolder(read),
    line: on === undefined ? TRASH_LINE : null,
  };
}

/** The label over the field the person types in to confirm, naming what to type and why. */
export function confirmLabel(target: ConfirmTarget): string {
  switch (target.by) {
    case "name":
      return `To confirm, type the bot's name: ${target.text}`;
    case "unnamed":
      return `This bot has no name. To confirm, type its id: ${target.text}`;
    case "untypable":
      return `This bot's name can't be typed here. To confirm, type its id: ${target.text}`;
  }
}

/** Whether the app offers Undo after this delete: on the engine, with the bot's folder kept. */
export const undoable = (
  read: Pick<BotDeleteRead, "restorable">,
  removeFolder: boolean,
  on?: string,
): boolean => on !== undefined && !removeFolder && read.restorable === true;

/**
 * Under the title: whether the delete can be undone. For one whose move here hasn't ended
 * (`arriving`), first that this may be all there is of it.
 */
export const undoLine = (name: string, undo: boolean | "while-gone", arriving = false): string => {
  const line = undo
    ? `You can undo this ${undo === true ? "for a few seconds" : "right"} after you delete ${name}.`
    : `Deleting ${arriving ? "it" : name} can't be undone.`;
  return arriving ? `${onlyCopyLine(name)} ${line}` : line;
};

/** Said by the Delete button in place of `finalLine` when the app offers Undo. */
export const finalUndoLine = (name: string): string =>
  `Once Undo is gone, the app can't bring ${name} and its tasks back.`;

/** The same on an engine that lists deleted bots in Settings. */
export const putBackLaterLine = (name: string): string =>
  `After that, you can still put ${name} back in Settings.`;

/**
 * What the delete ends for good, Undo or not: the engine keeps none of it for a removed bot. Its
 * access and its link only for a bot that has one, and "any" when that isn't known.
 */
const endsLine = ({ accounts, links }: BotEnds = { accounts: null, links: null }): string => {
  const named = (has: boolean | null, what: string) =>
    has === false ? [] : [`${has === null ? "any" : "its"} ${what}`];
  const its = [
    ...named(accounts, "access to your accounts"),
    ...named(links, "Slack or Discord link"),
  ];
  if (its.length === 0) return "Work queued or in progress; Undo doesn't bring it back";
  const line = `${its.join(", ")}, and work queued or in progress; Undo doesn't bring these back`;
  return line[0]!.toUpperCase() + line.slice(1);
};

/** Who waits for the bot's answer, and that a delete leaves it without one, Undo or not (#6680). */
export function waitingLine(
  name: string,
  { bot, by, team }: NonNullable<BotDeleteRead["waiting"]>[number],
): string {
  const chat = team === null ? `A chat with ${bot}` : `A chat of the team ${team}`;
  const inTeam = by === "bot" && team !== null ? ` in the team ${team}` : "";
  return `${by === "bot" ? bot : chat} is waiting for ${name}'s answer${inTeam}, and won't get it.`;
}

/** Over the routines a delete stops, each with when it is due (#6708). */
export const ROUTINES_STOP = "Routines that will stop";
/** Under them where one is a routine of a team. */
export const TEAM_ROUTINES_PAUSE = "Team routines pause until you check the team.";
export const routineStopLine = (routine: BotRoutinesNow["on"][number], now: number): string => {
  const due = dueWords(routine, now);
  const name =
    routine.lead === undefined ? routine.name : `${routine.lead}’s team routine ${routine.name}`;
  return due === null ? name : `${name}, due ${due}`;
};

/**
 * What Undo does for them: the engine plans each from when the bot is back, and makes up no run. A
 * one-time routine whose only time went by meanwhile has nothing left to plan.
 */
export const routinesUndoLine = ({ on, paused }: BotRoutinesNow): string =>
  [
    on.some((each) => each.lead !== undefined)
      ? "Undo puts routines back on schedule and skips missed runs. Team routines resume only if the original team and chat are unchanged."
      : `Undo puts ${on.length === 1 ? "it" : "them"} back on schedule and skips any run due before that.`,
    on.some((each) => each.schedule.kind === "at") &&
      "A one-time routine whose time has passed by then stays off.",
    paused > 0 && "Paused routines stay paused.",
  ]
    .filter(Boolean)
    .join(" ");

/** Said once Undo has the bot back with a routine to run, as the engine planned it; else null. */
export function backWords(back: string, routines: BotRoutinesNow, now: number): string | null {
  const [next] = routines.on;
  const due = next === undefined ? null : dueWords(next, now);
  if (next === undefined || due === null) return null;
  return next.lead === undefined
    ? `${back}. Its next routine is ${next.name}, due ${due}.`
    : `${back}. ${next.lead}’s team routine ${next.name} is due ${due}.`;
}

/** The notice after a delete, with Undo, and what Undo came to. */
export const UNDO_DELETE = {
  deleted: (name: string) => `${name} was deleted`,
  /** Announced: the sidebar shows it. */
  back: (name: string) => `${name} is back`,
  /** Another bot took its name meanwhile. */
  backAs: (name: string, now: string) => `${name} is back as ${now}`,
  failed: (name: string) => `bring ${name} back`,
} as const;

export async function restoreDeletedBot(
  invoke: ClawtrateBridge["invoke"],
  { botId, name, stamp, later }: { botId: string; name: string; stamp: GatewayStamp; later?: true },
  restored: () => void,
) {
  const outcome = await invoke({ type: "restoreBot", botId, stamp, ...(later && { later }) }).catch(
    (failure: unknown): BotRestoreOutcome => ({
      kind: "refused",
      message: failure instanceof Error ? failure.message : String(failure),
      again: true,
    }),
  );
  if (outcome.kind === "refused")
    return { ...outcome, text: couldnt(UNDO_DELETE.failed(name), outcome.message) };

  restored();
  // Only the engine knows when the routines run next, now that it has planned them again.
  const now = await invoke({ type: "readBotDelete", botId }).catch(() => null);
  const back =
    outcome.name === undefined ? UNDO_DELETE.back(name) : UNDO_DELETE.backAs(name, outcome.name);
  const next = now?.routines && backWords(back, now.routines, Date.now());
  return {
    kind: "restored" as const,
    next: next ?? (outcome.name === undefined ? null : `${back}.`),
  };
}

/**
 * Said by the Delete button: what doesn't come back, true to the choice as it is. The lead under
 * the title already says it can't be undone, so this line doesn't say it again. The gateway moves
 * folders it removes to its Trash; the bot and its tasks don't return.
 */
export const finalLine = (name: string, removeFolder: boolean, on?: string): string =>
  // On the engine nothing goes to a Trash: the line says only what doesn't come back.
  removeFolder && on === undefined
    ? `${name} and its tasks won't come back; folders the gateway removes go to the Trash on its machine.`
    : `${name} and its tasks won't come back.`;

/**
 * On the engine, under what doesn't come back and in the dialog's grey, not red: what happens to the
 * bot's work when it is deleted (F-050). Said ahead of time only: the dialog counts no work and
 * says nothing of what runs now.
 */
export const STOPS_WORK =
  "Clawtrate will cancel this bot's queued work and ask it to stop any work in progress. Other bots can keep working.";

/** The heading over what Clawtrate asks the gateway to keep: asked, never promised. */
export const KEEPS_HEADING = "Clawtrate asks the gateway to keep";
/** The headings over what goes and what stays: on the engine, the machine named. */
export const removesHeading = (on?: string) =>
  on === undefined ? "The gateway removes" : `${atStart(on)} removes`;
export const keepsHeading = (on?: string) =>
  on === undefined ? KEEPS_HEADING : `Clawtrate asks ${on} to keep`;

/** The folder box's label: on the engine, the one folder the list names. */
export const folderLabel = (on?: string) =>
  on === undefined ? FOLDER_OPTION : "Also remove this bot's folder";

/** What the gateway removes and what it is asked to keep, for the box as it is. */
export function deleteLines(
  name: string,
  read: Pick<
    BotDeleteRead,
    | "workspace"
    | "folder"
    | "createdAt"
    | "sharedWith"
    | "sharedOmitted"
    | "ends"
    | "apps"
    | "unsavedApps"
  >,
  removeFolder: boolean,
  /** On the engine, the machine the bot lives on. */
  on?: string,
  /** The app offers Undo after this delete (`undoable`). */
  undo = false,
  /** Another computer it works on, by its name: its folder there is never touched. */
  works?: string,
  /** The Mac dialog names saved apps above the lists. The sheet keeps them in the lists. */
  savedAppsAt: "list" | "lead" = "list",
): { goes: string[]; stays: string[]; savedApps?: string } {
  const said = saidElsewhereLine(name);
  const folder = removeFolder && canRemoveFolder(read);
  const shared = read.folder === "shared" ? sharedLine(read) : null;
  // The engine keeps no channel routes and no approvals saved for a command; a bot's folder is
  // its own. Only the purge deletes its tasks and routines: `bot.remove` alone hides them and
  // pauses its routines (packages/engine/src/bots/record.ts, "bot.purged").
  if (on !== undefined) {
    const bot = botGoesLine(name);
    const apps = read.apps && !read.apps.stay ? [appsGoLine(read.apps)] : [];
    const saved = read.apps?.stay ? appsStayLine(read.apps.count, read.apps.names) : undefined;
    const kept = saved && savedAppsAt === "list" ? [saved] : [];
    let savedApps = savedAppsAt === "lead" ? saved : undefined;
    if (read.unsavedApps) {
      const what = read.unsavedApps === 1 ? "1 unsaved app" : `${read.unsavedApps} unsaved apps`;
      const loss = folder
        ? `${what} and all entries in ${read.unsavedApps === 1 ? "it" : "them"} will be deleted.`
        : `${what} and ${read.unsavedApps === 1 ? "its" : "their"} entries will be hidden.`;
      const reminder = "Saved apps stay in Apps.";
      if (savedAppsAt === "lead" && !read.apps) savedApps = reminder;
      apps.push(savedAppsAt === "list" && !saved ? `${loss} ${reminder}` : loss);
    }
    const there = works === undefined ? [] : [`Its working files on ${works}`];
    return {
      ...(savedApps && { savedApps }),
      goes: folder
        ? [bot, TASKS_LINE, "Its routines", ...apps, FOLDER_LINE]
        : [bot, ...apps, ...(undo ? [endsLine(read.ends)] : [])],
      stays: folder
        ? [...kept, ...there, said]
        : [
            ...kept,
            undo ? TASKS_STAY : `${TASKS_STAY}; the app can't bring them back`,
            shared ? `${FOLDER_LINE}. ${shared}.` : FOLDER_LINE,
            ...there,
            said,
          ],
    };
  }
  const goes = [
    botGoesLine(name),
    "Its tasks",
    "Its routines and channel routes",
    "Approvals saved for its commands",
  ];
  const stays: string[] = [];
  // The gateway decides at the delete, by folders this list may not show: never promised.
  if (folder)
    goes.push(
      `Its workspace folder, with its files and memory, if no other bot uses it: ${read.workspace}`,
      "Its own folder, which may hold its sign-ins, and its tasks' transcripts, if no other bot uses them",
    );
  else {
    stays.push(
      shared
        ? `Its workspace folder, with its files and memory. ${shared}.`
        : "Its workspace folder, with its files and memory",
      "Its own folder and its tasks' transcripts",
    );
  }
  stays.push(said);
  return { goes, stays };
}

export type ResultLine = { text: string; tone?: "danger" | "warn" };

/** Said when the list no longer shows the bot but no answer said the gateway deleted it. */
const folderUnknown = (name: string, on?: string): ResultLine => ({
  text:
    on === undefined
      ? `What became of ${name}'s folder is the gateway's to say.`
      : `Clawtrate doesn't know what became of ${name}'s folder.`,
});
const unlistedTitle = (name: string, on?: string) =>
  `${name} is no longer listed on ${on ?? "this gateway"}`;
/** Before why the list couldn't be read again, after Check again. */
export const listUnread = (on?: string): string =>
  `Couldn't read ${on === undefined ? "the gateway's bot list" : `the bot list on ${on}`}`;
/** After a partial clean-up: nothing is sent again, so what is left is the gateway's. */
export const LEFT_LINE = "What is left has to be handled on the gateway's machine.";
const leftLine = (on?: string) =>
  on === undefined ? LEFT_LINE : `What is left has to be handled on ${on}.`;

export type ResultView = {
  title: string;
  tone: "danger" | "warn" | null;
  lines: ResultLine[];
  /** Read the bot list again; it sends nothing. */
  check: boolean;
  /** Offer Finish removing: the gateway's cleanup is unfinished, and it hasn't been asked again. */
  finish?: boolean;
  /** The gateway's own message, behind the "i": the home folder already shortened. */
  detail?: string;
};

/** Said while the gateway's cleanup is unfinished and Finish removing may still end it. */
export const FINISH_LINE = "Finish removing asks the gateway to try once more.";
/** After Finish removing failed the same way: only a start of OpenClaw finishes it. */
export const restartLine = (name: string) =>
  `OpenClaw has to restart to finish removing ${name}. Restart OpenClaw on the gateway's machine; it finishes removing ${name} as it starts.`;
/** What is left after the gateway removed the bot from its settings and refused the rest. */
export const conversationsLine = (name: string) =>
  `The gateway couldn't finish removing ${name}'s stored conversations.`;

/**
 * What the list read after the delete says. It establishes only whether a bot has this id, so a
 * listed one is named as the gateway names it now, which may be another bot.
 */
const listedLine = (
  name: string,
  outcome: { listed: boolean | null; listedAs?: string },
  on?: string,
): ResultLine => {
  const who = on === undefined ? "The gateway" : atStart(on);
  return outcome.listed === false
    ? {
        text:
          on === undefined
            ? `The gateway no longer lists ${name}.`
            : `${name} is no longer listed on ${on}.`,
      }
    : outcome.listed === true
      ? {
          // Named only as the gateway names it: never given the deleted bot's name.
          text:
            outcome.listedAs === undefined
              ? `${who} still lists a bot under the same id.`
              : `${who} still lists a bot under the same id: ${outcome.listedAs}.`,
          tone: "warn",
        }
      : {
          text:
            on === undefined
              ? "Clawtrate couldn't read the gateway's bot list to check."
              : `Clawtrate couldn't read the bot list on ${on} to check.`,
          tone: "warn",
        };
};

/**
 * How the dialog shows a delete's outcome, from the answer and the list read after it alone.
 * "Deleted" is said only on the gateway's `ok` answer for the bot; a list that lacks it says it
 * is no longer listed, never more.
 */
export function resultView(
  name: string,
  outcome: BotDeleteOutcome,
  /** On the engine, the machine the bot lived on. */
  on?: string,
): ResultView | null {
  const who = on === undefined ? "The gateway" : atStart(on);
  if (outcome.kind === "changed" || outcome.kind === "not-sent" || outcome.kind === "unread")
    return null;
  if (outcome.kind === "finished")
    return {
      title: `${name} was deleted`,
      tone: null,
      lines: [
        {
          text: outcome.nothingLeft
            ? `Nothing of ${name} was left on the gateway to remove.`
            : `The gateway removed what was left of ${name}.`,
        },
      ],
      check: false,
    };
  const gone = outcome.listed === false;
  const listed = listedLine(name, outcome, on);
  switch (outcome.kind) {
    // The gateway took the bot out of its settings and couldn't finish the rest (#1648): the
    // outcome first, then what is left, then what can still end it. Its own words go behind the "i".
    case "unfinished": {
      const lines: ResultLine[] = [];
      if (outcome.conversations) lines.push({ text: conversationsLine(name), tone: "warn" });
      for (const each of outcome.failed)
        lines.push({
          text: `Couldn't move to the Trash: ${each.path}. ${each.reason}`,
          tone: "warn",
        });
      if (outcome.failedOmitted > 0)
        lines.push({
          text: `${outcome.failedOmitted} more ${outcome.failedOmitted === 1 ? "path" : "paths"} couldn't be moved.`,
          tone: "warn",
        });
      // Gone from the list is what the title says; anything else is said.
      if (!gone) lines.push(listed);
      const finish = !outcome.again && outcome.listed !== true;
      if (finish) lines.push({ text: FINISH_LINE });
      else if (outcome.again) lines.push({ text: restartLine(name), tone: "warn" });
      return {
        title: `${name} was deleted`,
        tone: "warn",
        lines,
        check: outcome.listed === null,
        finish,
        detail: outcome.detail,
      };
    }
    // Whatever failed once the request left: the list, read again, says whether it is listed.
    case "unconfirmed":
      return {
        title: gone ? unlistedTitle(name, on) : `${who} didn't confirm the delete`,
        tone: "warn",
        lines: [
          { text: `${who} didn't confirm the delete: ${outcome.message}`, tone: "warn" },
          listed,
          ...(gone ? [folderUnknown(name, on)] : []),
        ],
        check: true,
      };
    case "answered": {
      const partial = partialCleanup(outcome);
      // On the engine, a bot deleted for good says where its folder went, and nothing more.
      if (on !== undefined && outcome.deleteFiles && !partial && outcome.listed === false)
        return outcome.folder === "deleted"
          ? { title: `${name} is deleted, with its folder`, tone: null, lines: [], check: false }
          : {
              title: `${name} is deleted`,
              tone: null,
              lines:
                outcome.folder === "trash"
                  ? [{ text: `Its folder is in the Trash on ${on}.` }]
                  : [],
              check: false,
            };
      const lines: ResultLine[] = [listed];
      // Asked to keep them, the gateway can still finish an earlier delete's choice: said first.
      const trashed =
        outcome.removed.filter((each) => each.method === "trash").length + outcome.removedOmitted;
      if (!outcome.deleteFiles && trashed > 0)
        lines.unshift({
          text: `Clawtrate asked the gateway to keep ${name}'s folders, but it moved ${trashed === 1 ? "one" : trashed} to the Trash on its machine. ${trashed === 1 ? "It is" : "They are"} in the Trash there, not gone.`,
          tone: "danger",
        });
      if (outcome.purgeFailed)
        lines.push({
          text: `${who} couldn't clear its task records.`,
          tone: "danger",
        });
      for (const each of outcome.failed)
        lines.push({
          text: `Couldn't move to the Trash: ${each.path}. ${each.reason}`,
          tone: "danger",
        });
      if (outcome.failedOmitted > 0)
        lines.push({
          text: `${outcome.failedOmitted} more ${outcome.failedOmitted === 1 ? "path" : "paths"} couldn't be moved.`,
          tone: "danger",
        });
      for (const each of outcome.removed)
        lines.push({
          text:
            each.method === "trash"
              ? `Moved to the Trash: ${each.path}`
              : `Already gone: ${each.path}`,
        });
      // Paths counted but not shown (past those named, or too long to show whole) are moves and
      // finds all the same.
      const shown = outcome.removed.length > 0;
      if (outcome.removedOmitted > 0)
        lines.push({
          text: shown
            ? `And ${outcome.removedOmitted} more the gateway moved to the Trash.`
            : `The gateway moved ${outcome.removedOmitted === 1 ? "one path" : `${outcome.removedOmitted} paths`} to the Trash, not shown here.`,
        });
      if (outcome.missingOmitted > 0)
        lines.push({
          text: shown
            ? `And ${outcome.missingOmitted} more already gone.`
            : `${outcome.missingOmitted === 1 ? "One path was" : `${outcome.missingOmitted} paths were`} already gone, not shown here.`,
        });
      if (outcome.removedBindings > 0)
        lines.push({
          text: `Channel routes removed: ${outcome.removedBindings}.`,
        });
      if (!outcome.deleteFiles) {
        if (trashed === 0)
          lines.push({ text: `Clawtrate asked ${on ?? "the gateway"} to keep its folders.` });
      } else if (
        !partial &&
        outcome.removed.length + outcome.removedOmitted + outcome.missingOmitted === 0
      )
        lines.push({ text: `${who} didn't report moving any folder.` });
      if (partial) lines.push({ text: leftLine(on), tone: "danger" });
      return {
        title: partial ? `${name} was deleted, but some of it is left` : `${name} was deleted`,
        tone: partial ? "danger" : outcome.listed === true ? "warn" : null,
        lines,
        // The answer stands; a list that couldn't be read can be read again.
        check: outcome.listed === null,
      };
    }
  }
}

/**
 * Whether closing the result means the bot is gone, so the app lands on the Main Bot: only on the
 * gateway's own answer, never on a list that merely lacks the bot.
 */
export const deletedOnClose = (outcome: BotDeleteOutcome): boolean =>
  ((outcome.kind === "answered" || outcome.kind === "unfinished") && outcome.listed === false) ||
  outcome.kind === "finished";

/** Why nothing was sent, said over the dialog read again. */
export function changedLine(name: string, outcome: BotDeleteOutcome, on?: string): string | null {
  if (outcome.kind !== "changed") return null;
  const at = on ?? "the gateway";
  switch (outcome.reason) {
    case "gone":
      return on === undefined
        ? `${name} is no longer listed on the gateway. Nothing was sent.`
        : `${name} is no longer on ${on}. Nothing was sent.`;
    case "main":
      return `${mainBotLine(name)} Nothing was sent.`;
    case "replaced":
      return `The bot you reviewed has changed on ${at}. Nothing was sent. Check what goes, then delete again.`;
    case "moved":
      return `${name}'s workspace folder has changed on the gateway. Nothing was sent, and the folder box is cleared. Check what goes, then delete again.`;
    case "shared":
      return `${sharedLine(outcome.read) ?? "Another bot now uses this folder"}, so Clawtrate won't ask to remove its workspace folder. Nothing was sent. Check what goes, then delete again.`;
    case "apps":
      return `${name}'s apps have changed since you looked. Nothing was deleted. Check what goes, then delete again.`;
    case "changed":
      return `${name} has changed on ${at} since you looked. Nothing was sent. Check what goes, then delete again.`;
    case "messages":
      return "This bot has new messages.";
    case "files":
      return `Clawtrate can't remove ${name}'s folder now. Nothing was sent. Check what goes, then delete again.`;
  }
}
