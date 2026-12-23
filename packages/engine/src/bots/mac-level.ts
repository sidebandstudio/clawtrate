// What a bot may do on the Mac its engine runs on (#4657): View and control, or View only, which
// looks at the screen and nothing else. It is apart from the yes a bot has to use that Mac. A yes
// covers what its card asked for: one given for looking (`can_use_mac` 2) is gone once the level
// goes up, and one given for control (1) stays through View only, for Undo. Going to View and
// control clears every yes, so the next use of the Mac asks.
import type { Decider, NewEvent, Projector, StateView, Turn } from "../types.ts";
import type { MacLevel } from "../wire/frames.ts";
import { SETTING_CHANGED_SINCE, SETTING_NOTHING_TO_UNDO } from "./own-settings.ts";
import { goesOn, personWroteTurn } from "./stop-asking.ts";

/** The option of a bot's card that gives it control; `decline` is its other. */
export const GIVE_CONTROL = "give_control";
const DECLINE = "decline";

/** Every word of the engine's for this: the card's, the line's and what the bot is told. */
export const MAC_LEVEL_WORDS = {
  /** The whole card in one text: an app from before it shows this with the two options. */
  prompt: (name: string) =>
    `Let ${name} control this Mac? ${name} could click and type on it, not only look. It asks ` +
    "before it uses this Mac again.",
  allow: "Allow",
  deny: "Don't allow",
  line: (name: string) => `${name} changed itself to View only in Computer use.`,
  cantHere: "This bot can't use this Mac.",
  onlyThePerson:
    "You can't ask for this here. Only the person can choose View and control for you, in " +
    "Settings, under Computer use. Tell them where it is. Nothing was changed.",
  onlyTheOwner:
    "Only the owner can change what you may do on this Mac, and this run has words in it that " +
    "aren't known to be theirs. They can change it in Settings › Computer use. Nothing was " +
    "changed.",
  given:
    "The person chose View and control for you. Your next use of the Mac asks them once more " +
    "before it starts.",
  kept:
    "The person kept you on View only. Nothing was changed. Don't ask again in this task until " +
    "they write to you here again.",
  saidNo:
    "The person already said no to this. Don't ask again in this task until they write to you " +
    "here again. Nothing was changed.",
  waiting: "A card asking for this is already waiting for the person. Nothing was changed.",
  changed: "Your level was changed somewhere else while the card was waiting, so the card closed.",
  stopped: "This run was stopped or ended before the person answered. Nothing was changed.",
  notAnswered: "This call ended before the person answered. Nothing was changed.",
} as const;

/** The same words where the engine's own computer is a PC (`ownComputer`). */
const PC_LEVEL_WORDS = {
  ...MAC_LEVEL_WORDS,
  prompt: (name: string) =>
    `Let ${name} control this PC? ${name} could click and type on it, not only look. It asks ` +
    "before it uses this PC again.",
  cantHere: "This bot can't use this PC.",
  onlyTheOwner:
    "Only the owner can change what you may do on this PC, and this run has words in it that " +
    "aren't known to be theirs. They can change it in Settings › Computer use. Nothing was " +
    "changed.",
  given:
    "The person chose View and control for you. Your next use of the PC asks them once more " +
    "before it starts.",
} as const;

/** The engine's words for its own computer: a PC's on Windows (`ownComputer`), else a Mac's. */
export const macLevelWords = (own?: "windows") =>
  own === "windows" ? PC_LEVEL_WORDS : MAC_LEVEL_WORDS;

/** A refusal the record gave, which names a Mac, as the engine on `own` says it. */
export const macLevelRefusal = (why: string, own?: "windows"): string =>
  why === MAC_LEVEL_WORDS.cantHere ? macLevelWords(own).cantHere : why;

export const macLevelOf = (bot: { macViewOnly: boolean }): MacLevel =>
  bot.macViewOnly ? "view" : "control";

/** The bot, when it is ready and works on this engine's own Mac. */
function onThisMac(state: StateView, botId: unknown) {
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  return bot?.status === "ready" && bot.worksOn === null ? bot : undefined;
}

/** The bot at `level`, with its open card for more closed, as that asks about the level before. */
function levelTo(
  state: StateView,
  botId: string,
  level: MacLevel,
  more: { changeId?: string; keep?: true } = {},
): NewEvent[] {
  const card = state.macControlCard(botId);
  const closed: NewEvent[] = card
    ? [
        {
          kind: "request.changed",
          taskId: card.taskId,
          payload: {
            turnId: card.turnId,
            requestId: card.id,
            kind: card.kind,
            prompt: card.prompt,
            options: card.options,
            status: "dismissed",
            action: card.action,
          },
        },
      ]
    : [];
  return [{ kind: "computer.level.changed", payload: { botId, level, ...more } }, ...closed];
}

/** Why the turn's bot can't put its card for control up now; undefined when it can. */
export function macControlRefusal(state: StateView, turn: Turn): string | undefined {
  if (!goesOn(state, turn)) return MAC_LEVEL_WORDS.stopped;
  const bot = onThisMac(state, state.task(turn.taskId)!.botId);
  if (bot === undefined) return MAC_LEVEL_WORDS.cantHere;
  if (!bot.macViewOnly) return MAC_LEVEL_WORDS.changed;
  if (!personWroteTurn(state, turn)) return MAC_LEVEL_WORDS.onlyThePerson;
  if (state.macControlCard(bot.id) !== undefined) return MAC_LEVEL_WORDS.waiting;
  if (state.macControlRefused(turn.taskId)) return MAC_LEVEL_WORDS.saidNo;
  return undefined;
}

/** The card's request, for `turn.request`. */
export const macControlRequest = (
  turnId: string,
  requestId: string,
  name: string,
  own?: "windows",
) => ({
  turnId,
  requestId,
  kind: "approval",
  action: { kind: "access", macControl: "asked" },
  prompt: macLevelWords(own).prompt(name),
  options: [
    { id: GIVE_CONTROL, label: MAC_LEVEL_WORDS.allow },
    { id: DECLINE, label: MAC_LEVEL_WORDS.deny },
  ],
  status: "open",
});

const NONE = { events: [], effects: [] };

export const MAC_LEVEL_DECIDERS: Record<string, Decider> = {
  /** The person's choice in Settings. The level it has already changes nothing. */
  "computer.level"(state, { payload }) {
    const bot = onThisMac(state, payload.botId);
    const { level } = payload;
    if (bot === undefined || (level !== "view" && level !== "control"))
      return { refused: MAC_LEVEL_WORDS.cantHere };
    if (macLevelOf(bot) === level) return NONE;
    return { events: levelTo(state, bot.id, level), effects: [] };
  },

  /** The bot's own change to View only, said in a line in its task. The line's message names it. */
  "computer.level.own"(state, { payload }, newId) {
    const bot = onThisMac(state, payload.botId);
    const task = typeof payload.taskId === "string" ? state.task(payload.taskId) : undefined;
    if (bot === undefined || task?.botId !== bot.id) return { refused: MAC_LEVEL_WORDS.cantHere };
    if (bot.macViewOnly) return NONE;
    const changeId = newId();
    const said: NewEvent = {
      kind: "message.sent",
      taskId: task.id,
      payload: {
        messageId: changeId,
        role: "system",
        text: MAC_LEVEL_WORDS.line(bot.name),
        status: "whole",
        ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
        line: { kind: "mac-view-only", botId: bot.id, changeId, undone: false },
      },
    };
    return { events: [...levelTo(state, bot.id, "view", { changeId }), said], effects: [] };
  },

  /**
   * The person's Undo of the bot's own change, while no newer change of the level stands: control
   * again, with the yes that was given for it and still stands. One given for looking since is gone.
   */
  "computer.level.undo"(state, { payload }) {
    const bot = onThisMac(state, payload.botId);
    if (bot === undefined) return { refused: MAC_LEVEL_WORDS.cantHere };
    const { changeId } = payload;
    const message = typeof changeId === "string" ? state.message(changeId) : undefined;
    const line = message?.line;
    if (line?.kind !== "mac-view-only" || line.botId !== bot.id || line.undone)
      return { refused: SETTING_NOTHING_TO_UNDO };
    if (!bot.macViewOnly || bot.macLevelChange !== changeId)
      return { refused: SETTING_CHANGED_SINCE };
    const undone: NewEvent = {
      kind: "computer.level.undone",
      taskId: message!.taskId,
      payload: { changeId },
    };
    return { events: [...levelTo(state, bot.id, "control", { keep: true }), undone], effects: [] };
  },

  /**
   * The bot's call, once the person answered its card for control: the level goes up with the card
   * marked so, in one commit. Anything that no longer holds closes the card with nothing changed.
   */
  "computer.level.given"(state, { payload }) {
    const { turnId, requestId } = payload;
    if (typeof turnId !== "string" || typeof requestId !== "string") return NONE;
    const request = state.request(turnId, requestId);
    if (request?.status !== "answered" || request.action?.macControl !== "asked") return NONE;
    if ((request.answer as { optionId?: unknown } | null)?.optionId !== GIVE_CONTROL) return NONE;
    const { taskId, action } = request;
    const bot = onThisMac(state, state.task(taskId)?.botId);
    if (!goesOn(state, state.turn(turnId)) || !bot?.macViewOnly)
      return {
        events: [{ kind: "request.closed", taskId, payload: { turnId, requestId } }],
        effects: [],
      };
    const given: NewEvent = {
      kind: "request.changed",
      taskId,
      payload: {
        turnId,
        requestId,
        status: "answered",
        action: { ...action, macControl: "given" },
      },
    };
    return { events: [...levelTo(state, bot.id, "control"), given], effects: [] };
  },
};

export const MAC_LEVEL_PROJECTORS: Record<string, Projector> = {
  "computer.level.changed"(db, { payload }) {
    const { level, keep, changeId } = payload;
    const botId = String(payload.botId);
    if (level === "view") {
      db.prepare("UPDATE bots SET mac_view_only = 1, mac_level_change = ? WHERE id = ?").run(
        typeof changeId === "string" ? changeId : null,
        botId,
      );
      return;
    }
    const stays = keep === true ? 1 : 0;
    db.prepare(
      `UPDATE bots SET mac_view_only = 0, mac_level_change = NULL,
         can_use_mac = (? AND can_use_mac = 1) WHERE id = ?`,
    ).run(stays, botId);
    db.prepare("UPDATE tasks SET can_use_mac = (? AND can_use_mac = 1) WHERE bot_id = ?").run(
      stays,
      botId,
    );
  },
  "computer.level.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.changeId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};
