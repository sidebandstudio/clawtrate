// The engine's own update, asked for by a bot from its chat (`tools/update-clawtrate.ts`, #3873).
// It goes by the same call a person's Update engine sends (`update-calls.ts`): `engine.update` once
// no bot is at work, or at once with `now`. A line in the bot's task says it, and the restart that
// ends this engine leaves that line in the record with nothing said after it. The next start, once
// it may run work and so is the engine the update ended on (`activation.ts`), says how it went.
//
// The line is a setting's line (`Message.change`) with no Undo: it names itself as what replaced
// it, so every app that knows such a line offers none. While it does, how the update ended is still
// owed; what says it, a line of its own at the task's end, takes that place.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EngineRecord } from "./record.ts";
import { runOf, settingNotTheOwner } from "./setting-changes.ts";
import type { TurnClock } from "./turns/runner.ts";
import { ownersTurn } from "./turns/speaker.ts";
import type { Command, Decider, NewEvent, StateView } from "./types.ts";
import { UPDATE_KEY, type EngineUpdates, type UpdateOutcome } from "./update-calls.ts";
import {
  UPDATE_REASONS,
  updateBusy,
  updateDiskFull,
  updateNoRoom,
  updateUnfinished,
} from "./update-words.ts";
import { compareVersions } from "./version.ts";
import type { SettingChange } from "./wire/frames.ts";

/** How often a start looks whether the update that was under way has ended. */
export const UPDATE_LOOK_MS = 5_000;

/** Where a person finds it, as the refusal of anyone but the owner names it. */
export const UPDATE_PLACE = "Settings › Updates";

/** " on mini-2", or nothing where the engine wasn't told its computer's name. */
const at = (computer: string | undefined) => (computer === undefined ? "" : ` on ${computer}`);

/**
 * Why an update wasn't made, by the word `clawtrate-engine update` refuses with; the ones that name
 * the engine say Clawtrate, as the iPhone's update sheet does. `inApp`: the desktop app runs this
 * engine, and updates it. `program`: the engine's, as a person types it. `missing`: with `no-room`, the bytes more that have to be free.
 */
function why(
  reason: string,
  computer: string | undefined,
  {
    missing,
    inApp = false,
    program = "clawtrate-engine",
  }: { missing?: number | undefined; inApp?: boolean; program?: string | undefined } = {},
): string {
  const on = computer === undefined ? "there" : `on ${computer}`;
  if (Object.hasOwn(UPDATE_REASONS, reason))
    return UPDATE_REASONS[reason as keyof typeof UPDATE_REASONS];
  switch (reason) {
    case "no-file":
      return "There's no Clawtrate release for this kind of computer yet.";
    case "not-newer":
      return `The newest release is older than Clawtrate ${on}.`;
    case "busy":
      return updateBusy(on);
    case "no-room":
      return updateNoRoom("there", missing);
    case "disk-full":
      return updateDiskFull("there");
    // The engine asked runs: it is an earlier update that is neither finished nor undone.
    case "not-running":
      return updateUnfinished("there");
    case "root":
      return `Clawtrate runs as an administrator account ${on}, so it can't update itself.`;
    case "not-supported":
      return (
        `${computer ?? "That computer"} can't update Clawtrate from the app, so run ` +
        `${program} update there.`
      );
    case "not-packaged":
      return inApp
        ? `The Clawtrate app${at(computer)} updates it. Update the app there.`
        : "It wasn't installed from a release, so update it the way it was installed.";
    case "failed":
      return `A file of Clawtrate's ${on} couldn't be changed.`;
    default:
      return "Something went wrong with the update there. Try again in a minute.";
  }
}

export const UPDATE_WORDS = {
  /** The line. `waits`: other bots are at work, and it waits for them. */
  said: (bot: string, computer: string | undefined, to: string, waits: boolean) =>
    (waits
      ? `${bot} set Clawtrate${at(computer)} to update to ${to} once the bots finish.`
      : `${bot} is updating Clawtrate${at(computer)} to ${to}.`) + " It restarts by itself.",
  card: (computer: string | undefined, to: string, now: boolean) =>
    now
      ? `Update Clawtrate${at(computer)} to ${to} now? It restarts by itself, which stops every ` +
        "bot at work there."
      : `Update Clawtrate${at(computer)} to ${to} once the bots finish? It restarts by itself.`,
  updated: (computer: string | undefined, version: string) =>
    `Clawtrate${at(computer)} is on ${version} now.`,
  /** Installed, where no service restarts this engine. */
  atNextStart: (computer: string | undefined, to: string) =>
    `Clawtrate ${to} is installed${at(computer)}. It runs the next time Clawtrate starts there.`,
  newest: (computer: string | undefined, version: string) =>
    `Clawtrate${at(computer)} is on ${version}, the newest version.`,
  notUpdated: (computer: string | undefined, to: string, version: string, because = "") =>
    `The update to ${to} didn't go through.${because === "" ? "" : ` ${because}`} ` +
    `Clawtrate${at(computer)} is still on ${version}.`,
  /** Its program ended before it was done; the next update finishes it. */
  cutOff: (computer: string | undefined) =>
    `The update of Clawtrate${at(computer)} was cut off. Ask again to finish it.`,
  /** The new version didn't start, and the update put `version` back. */
  wentBack: (computer: string | undefined, to: string, version: string) =>
    `Clawtrate ${to} didn't start${at(computer)}, so it went back to ${version}.`,
  /** `stopped`: with the run that asked for it. */
  calledOff: (computer: string | undefined, version: string, stopped: boolean) =>
    `The update was called off${stopped ? " when the run was stopped" : ""}. ` +
    `Clawtrate${at(computer)} is still on ${version}.`,
} as const;

/**
 * How an update a bot was asked for ended. `restarted`: the engine started since, on `version`;
 * `sentBack`: the version the update had switched to, which didn't start.
 */
export type UpdateEnded =
  | UpdateOutcome
  | { result: "restarted"; sentBack?: string }
  | { result: "called-off"; stopped: boolean };

function endedWords(
  ended: UpdateEnded,
  computer: string | undefined,
  { from, to }: { from: string; to: string },
  version: string,
  program: string | undefined,
): string {
  const W = UPDATE_WORDS;
  if (ended.result === "restarted") {
    if (compareVersions(version, from) > 0) return W.updated(computer, version);
    return ended.sentBack === undefined
      ? W.notUpdated(computer, to, version)
      : W.wentBack(computer, ended.sentBack, version);
  }
  if (ended.result === "called-off") return W.calledOff(computer, version, ended.stopped);
  if (ended.result === "updated") return W.atNextStart(computer, ended.to);
  if (ended.result === "failed" && ended.reason === "cut-off") return W.cutOff(computer);
  if (ended.result === "failed")
    return W.notUpdated(computer, to, version, why(ended.reason, computer, { ...ended, program }));
  return W.newest(computer, version);
}

/** What the record holds of an update asked for whose end nothing said yet. */
export interface AskedUpdateView {
  updatesOwed(): { messageId: string; taskId: string; from: string; to: string }[];
}

export function askedUpdateView(db: DatabaseSync): AskedUpdateView {
  return {
    updatesOwed: () =>
      db
        .prepare(
          `SELECT id, task_id, change_json FROM messages
           WHERE change_json IS NOT NULL AND json_extract(change_json, '$.setting') = ?
             AND json_extract(change_json, '$.replacedBy') = json_extract(change_json, '$.changeId')`,
        )
        .all(UPDATE_KEY)
        .map((row) => {
          const { from, to } = JSON.parse(String(row.change_json)) as SettingChange;
          return {
            messageId: String(row.id),
            taskId: String(row.task_id),
            from: String(from),
            to: String(to),
          };
        }),
  };
}

const text = ({ payload }: Command, name: string): string | undefined =>
  typeof payload[name] === "string" ? payload[name] : undefined;

const line = (state: StateView, taskId: string, messageId: string, words: string): NewEvent => ({
  kind: "message.sent",
  taskId,
  payload: {
    messageId,
    role: "system",
    text: words,
    status: "whole",
    ordinal: (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1,
  },
});

/** Each line whose end is owed, in `task` alone with one given: `by` says it. */
const settled = (state: StateView, by: string, task?: string): NewEvent[] =>
  state
    .updatesOwed()
    .filter(({ taskId }) => task === undefined || taskId === task)
    .map(({ messageId, taskId }) => ({
      kind: "setting.replaced",
      taskId,
      payload: { messageId, by },
    }));

/** Both the engine's own; no client sends one. */
export const ASKED_UPDATE_DECIDERS: Record<string, Decider> = {
  /**
   * The bot `botId` was asked, in its run `turnId`, to update the engine from `from` to `to`: its
   * line, in the place of one asked for before in this task; one in another task is told the end
   * too. The original owner's words alone ask for it.
   */
  "engine.update.asked.bot"(state, command, newId) {
    const run = runOf(state, command.payload);
    if ("refused" in run) return run;
    const { bot, task, turn } = run;
    if (!ownersTurn(state, turn.id)) return { refused: settingNotTheOwner(UPDATE_PLACE) };
    const [from, to] = [text(command, "from"), text(command, "to")];
    if (from === undefined || to === undefined) return { refused: "That is not a version." };
    const words = UPDATE_WORDS.said(
      bot.name,
      text(command, "computer"),
      to,
      command.payload.waits === true,
    );
    const change: SettingChange = {
      changeId: command.id,
      setting: UPDATE_KEY,
      botId: bot.id,
      from,
      to,
      undone: false,
      replacedBy: command.id,
    };
    const said = line(state, task.id, newId(), words);
    return {
      events: [
        ...settled(state, command.id, task.id),
        { ...said, payload: { ...said.payload, change } },
      ],
      effects: [],
    };
  },
  /** How the update asked for ended, said in each task that is owed it; `version`: the engine's now. */
  "engine.update.said"(state, command, newId) {
    const ended = command.payload.ended as UpdateEnded;
    const [computer, version] = [text(command, "computer"), text(command, "version")!];
    return {
      events: [
        ...settled(state, command.id),
        ...state
          .updatesOwed()
          .map((owed) =>
            line(
              state,
              owed.taskId,
              newId(),
              endedWords(ended, computer, owed, version, text(command, "program")),
            ),
          ),
      ],
      effects: [],
    };
  },
};

/** What the tools use of it. */
export interface AskedUpdates {
  /** Whether the feed offers a newer engine, as the app's own check asks it. */
  check(): Promise<UpdateOutcome>;
  /** Why that check, or an update, failed. */
  why(failed: Extract<UpdateOutcome, { result: "failed" }>): string;
  /**
   * An update asked for that waits for the bots, or one whose program was started: `left` when the
   * engine before this start began it, and its program still runs; else none.
   */
  standing(): "waiting" | "begun" | "left" | undefined;
  /**
   * Sees the update through that the run `turnId` asked for and its line says: at once with `now`,
   * which stops the runs going on, else once no bot is at work, that run included. A Stop of that
   * run before it has begun calls it off.
   */
  begin(turnId: string, now: boolean): void;
  /** Calls off one that waits, and says so in its task; false when none does. */
  callOff(): boolean;
}

export function askedUpdates(options: {
  record: EngineRecord;
  updates: Pick<EngineUpdates, "callers">;
  version: string;
  computer: () => string | undefined;
  /** This engine's program as a person types it here (`typedProgram`); else its name alone. */
  program?: string;
  /** Whether the desktop app runs this engine, and so updates it. */
  inApp: boolean;
  /** Whether an update's program runs, whichever start began it (`updateRuns`). */
  runs(): boolean;
  clock: Pick<TurnClock, "now" | "after">;
}): AskedUpdates & {
  /**
   * At a start that runs work: says how an update went that the engine before this one began. Its
   * program outlives that engine, so on the version it was on, only once no such program runs.
   * `sentBack` is the version it had switched to, when that didn't start (`sentBackFrom`).
   */
  sayRestarted(sentBack: string | undefined): void;
  close(): void;
} {
  const { record, updates, version, computer, program, inApp, runs, clock } = options;
  const { signal } = new AbortController();
  const call = async (kind: string, payload: { now?: true }): Promise<UpdateOutcome> => {
    const answer = await updates.callers[kind]!(payload, signal);
    return "value" in answer
      ? (answer.value as UpdateOutcome)
      : { result: "failed", reason: "unexpected" };
  };
  let asked: { turnId: string; now: boolean; begun: boolean } | undefined;
  let looking = false;
  let closed = false;
  let unwatch = (): void => {};
  /** Looks again whether the program the engine before this start began still runs; none, no wait. */
  let stopLooking: (() => void) | undefined;

  const owed = () => record.view((state) => state.updatesOwed().length > 0);
  const forget = () => {
    asked = undefined;
    unwatch();
    unwatch = () => {};
  };
  const say = (ended: UpdateEnded): void => {
    forget();
    if (closed || !owed()) return;
    record.commit({
      id: `engine-update-said:${randomUUID()}`,
      kind: "engine.update.said",
      payload: {
        ...{ ended, version },
        ...(computer() !== undefined && { computer: computer() }),
        ...(program !== undefined && { program }),
      },
      at: clock.now(),
    });
  };
  const look = (): void => {
    looking = false;
    const mine = asked;
    if (closed || mine === undefined || mine.begun) return;
    if (!mine.now) {
      // Its line went with its task: nobody is told of it any more, so it isn't made.
      if (!owed()) return forget();
      if (record.view((state) => state.turn(mine.turnId)?.stopRequested === true))
        return say({ result: "called-off", stopped: true });
      if (record.turnsRunning()) return;
    }
    mine.begun = true;
    void call("engine.update", mine.now ? { now: true } : {}).then((outcome) => {
      // One asked to go now meanwhile joined this one, and says its end.
      if (asked !== mine) return;
      if (outcome.result === "failed" && outcome.reason === "turns-running") {
        mine.begun = false;
        return look();
      }
      say(outcome);
    });
  };
  return {
    check: () => call("engine.update.check", {}),
    why: ({ reason, missing }) => why(reason, computer(), { missing, inApp, program }),
    standing() {
      if (stopLooking !== undefined) return "left";
      return asked === undefined ? undefined : asked.begun ? "begun" : "waiting";
    },
    begin(turnId, now) {
      forget();
      asked = { turnId, now, begun: false };
      // Never from inside the commit that ended a run.
      unwatch = record.subscribe(() => {
        if (looking) return;
        looking = true;
        queueMicrotask(look);
      });
      look();
    },
    callOff() {
      if (asked === undefined || asked.begun) return false;
      say({ result: "called-off", stopped: false });
      return true;
    },
    sayRestarted(sentBack) {
      const still = record.view((state) =>
        state.updatesOwed().some(({ from }) => compareVersions(version, from) <= 0),
      );
      stopLooking =
        !closed && still && runs()
          ? clock.after(UPDATE_LOOK_MS, () => this.sayRestarted(sentBack))
          : undefined;
      if (stopLooking === undefined)
        say({ result: "restarted", ...(sentBack !== undefined && { sentBack }) });
    },
    close() {
      closed = true;
      stopLooking?.();
      forget();
    },
  };
}
