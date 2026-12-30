// What needs the person, in the rail's words: each request a task waits on, led by the decision
// itself, then what answering it changes, then the task it came from. Only the request's own
// words and what the engine says it would do: nothing is guessed.

import {
  approvalHeadline,
  connectedTool,
  fileName,
  ownersLines,
  placeAsk,
  toolUse,
  webAsk,
  type ApprovalCard,
  type TaskAsking,
  type TaskServiceWait,
} from "@clawtrate/core";
import { questionStart } from "@clawtrate/engine/question-words";
import { BOTS_COMPUTER } from "../bots-computer.ts";
import { macBlockedWords, macBlockOf } from "../cards/mac-blocked-words.ts";
import { macControlTitle } from "../cards/mac-control-words.ts";
import { stopAskingTitle } from "../cards/stop-asking-words.ts";
import { SERVICE_NAMES } from "../connections/service-words.ts";
import { atStart } from "../format.ts";

export const NEEDS_YOU = "Needs you";
/** A row whose request was answered or closed, here or on another device. */
export const NO_LONGER_WAITING = "No longer waiting";

/** A row of the list: the request, its task, and its bot's name. */
export type NeedsYouRow = {
  asking: TaskAsking;
  /** Set when it waits from Slack or Discord (#4187), and not on a run of the task. */
  service?: TaskServiceWait;
  botId: string;
  botName: string;
  taskKey: string;
  /** The task's name as the rail lists it (`railTaskTitles`). */
  taskTitle: string;
};

/** That computer after the bot's own name, where "the bot" would read as another one. */
const itsOwn = (on: string): string => (on === BOTS_COMPUTER ? "the computer it runs on" : on);

/** The setting that says whether a bot uses its engine's Mac without asking. */
const USES_MAC = "uses-mac";

/** Whether the engine's words are about the Mac a bot works on: its request to use it, or that setting. */
export const aboutItsMac = (of: { action?: { computer?: string }; setting?: string }): boolean =>
  of.action?.computer === "consent" || of.setting === USES_MAC;

/**
 * The engine's words about a bot's Mac (`aboutItsMac`), as this device reads them. The engine writes
 * "this Mac", after any name: on a device that isn't the owner's, that is the computer the bots live
 * on, `on` (`allowedOn`).
 */
export const macAsk = (words: string, on: string | undefined): string =>
  on === undefined ? words : words.replace(/this Mac(?!.*this Mac)/su, () => itsOwn(on));

/** What a card for a bot's Mac was allowed for, once answered. `allow-once` there lasts for the task. */
export function macAllowedLine(
  card: Pick<ApprovalCard, "action" | "allowedDecisions" | "decision">,
  bot: string,
  machine: string,
): string {
  const use = card.action?.macLevel === "view" ? "see" : "use";
  const forTask = card.decision === "allow-once" && card.allowedDecisions.includes("allow-always");
  const long =
    card.decision === "allow-always" ? "in every task" : forTask ? "for this task" : "for this run";
  return `${atStart(bot)} was allowed in Clawtrate to ${use} ${machine} ${long}.`;
}

/**
 * What a yes to a bot's Mac lets it do there: see the screen, and on View and control click and type
 * too. `on` is that Mac on a device that isn't the owner's, as for `macAsk`.
 */
export function macScope(level: "view" | undefined, on: string | undefined): string {
  const screen =
    on === BOTS_COMPUTER ? `the screen of ${itsOwn(on)}` : `${on ?? "this Mac"}’s screen`;
  return level === "view" ? `see ${screen}` : `see ${screen}, click and type`;
}

/** A macOS permission Clawtrate waits for on the bot's Mac: setup there, not a yes to the bot. */
const isMacSetup = ({ action }: TaskAsking): boolean =>
  action?.computer === "accessibility" || action?.computer === "recording";

/** What allowing an approval does, from what the engine says it asks to do. */
function allowing(asking: TaskAsking, bot: string, on: string | undefined, scope: boolean): string {
  const action = asking.action;
  if (asking.stopAsking) return `Allowing gives ${bot} more access.`;
  if (action === undefined) return `${bot} waits until you allow or decline it.`;
  if (action.macBlocked !== undefined) return `${bot} waits until someone checks again.`;
  if (scope && action.computer === "consent")
    return `Allowing lets ${bot} ${macScope(action.macLevel, on)}.`;
  if (action.computer !== undefined || action.macControl !== undefined) {
    const does = action.macControl ? "control" : action.macLevel === "view" ? "see" : "use";
    return `Allowing lets ${bot} ${does} ${on === undefined ? "this computer" : itsOwn(on)}.`;
  }
  switch (action.kind) {
    case "command":
      return action.command
        ? `Allowing runs ${oneLine(action.command)}.`
        : `Allowing lets ${bot} run a command.`;
    case "file_change": {
      const paths = action.paths ?? [];
      if (paths.length === 1) return `Allowing changes ${fileName(paths[0]!)}.`;
      if (paths.length > 1) return `Allowing changes ${paths.length} files.`;
      return `Allowing lets ${bot} change files.`;
    }
    case "tool": {
      const connected = connectedTool(action);
      if (connected) return `Allowing lets ${bot} use ${connected.words}.`;
      const site = webAsk(action, asking.prompt)?.site;
      if (site) return `Allowing lets ${bot} open ${site}.`;
      return action.tool
        ? `Allowing lets ${bot} ${toolUse(action.tool).once}.`
        : `Allowing lets ${bot} use a tool.`;
    }
    case "access":
      return `Allowing gives ${bot} more access.`;
  }
}

/** Characters of an address or a search in a row, and in one that no longer waits. */
export const ROW_CHARS = 100;
const SETTLED_ROW_CHARS = 40;

/**
 * What it asks, in words: a question's own (an engine from before `inWords` sends its Markdown), what
 * a command changes or only reads, the file a change names, or an approval's call without the agent
 * program's name for its tool.
 */
function asksWords({ kind, prompt, inWords, action, title }: TaskAsking, settled: boolean): string {
  if (title) return title;
  if (kind === "question") return inWords ? prompt : questionStart(prompt);
  const web = webAsk(action, prompt);
  if (web) return web.short(settled ? SETTLED_ROW_CHARS : ROW_CHARS);
  if (action?.kind === "file_change") return approvalHeadline(action, prompt).words;
  return action?.kind === "tool" ? approvalHeadline(action, prompt).call : prompt;
}

/** What a yes does to what waits from Slack or Discord. */
const serviceChange = ({ place, service, stands }: TaskServiceWait, bot: string): string =>
  stands === "post"
    ? `Posting lets everyone ${place === null ? "there" : `in ${place}`} see it.`
    : `It got here late from ${SERVICE_NAMES[service]}, so ${bot} hasn't started.`;

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * A waiting request to read one file or search one folder, for the desktop's row alone (`place`): it
 * leads with that place, and says where it is in place of the usual words. The iPhone's row and card
 * don't name the place yet, so its row keeps to the usual words, as its card does.
 */
function placeOf(
  { action }: TaskAsking,
  bot: string,
  label: (asks: string, does: string) => string,
): { place?: { whole: true; decision: string; change: string; label: string } } {
  const place = placeAsk(action);
  if (place === null) return {};
  const change = `In ${place.folder(ROW_CHARS)}. Allowing lets ${bot} ${place.does}.`;
  const decision = place.words;
  return { place: { whole: true, decision, change, label: label(decision, change) } };
}

/**
 * A row's words: its kind, the decision, what answering changes, and where it came from. `on`, on a
 * device that isn't the owner's: the computer the bots live on, where what only the owner may
 * allow is allowed (`allowedOn`). `scope` says what a yes to a bot's Mac lets it do there, as the
 * desktop's card does (`macScope`); the iPhone's card doesn't, so its list keeps the shorter words.
 */
export function needsYouWords(row: NeedsYouRow, settled = false, on?: string, scope = false) {
  const { asking, botName } = row;
  const setup = isMacSetup(asking);
  const kind = setup ? "Mac setup" : asking.kind === "approval" ? "Approval" : "Question";
  // The engine's own question: the question, then what a yes allows.
  const [question, ...allows] = ownersLines(asking, asking.prompt);
  const block = macBlockOf(asking.action);
  const prompt = block
    ? macBlockedWords(block, botName, on === undefined ? "this Mac" : itsOwn(on), on === undefined)
        .title
    : asking.stopAsking
      ? stopAskingTitle(botName)
      : asking.action?.macControl
        ? macControlTitle(botName, on === undefined ? undefined : itsOwn(on))
        : oneLine(question ?? asksWords(asking, settled));
  const asked = aboutItsMac(asking) ? macAsk(prompt, on) : prompt;
  const decision = asked || (asking.kind === "approval" ? "Allow this?" : "");
  const change = row.service
    ? serviceChange(row.service, botName)
    : asking.kind !== "approval"
      ? `Your answer lets ${botName} go on.`
      : setup
        ? `macOS has to allow this on ${on === undefined ? "this Mac" : itsOwn(on)} before ${botName} can go on.`
        : asking.ownerOnly && on !== undefined
          ? `${botName} waits until you allow it on ${on}.`
          : allows.length > 0
            ? oneLine(allows.join(" "))
            : allowing(asking, botName, on, scope);
  const from = `${botName} · ${row.taskTitle}`;
  const label = (asks: string, does: string) =>
    `${kind}: ${asks} ${does} From ${from}. Opens the task to answer.`;
  return {
    kind: settled ? NO_LONGER_WAITING : kind,
    ...(!settled && placeOf(asking, botName, label)),
    // Show the whole site, connected tool or workspace the reply goes to.
    ...((connectedTool(asking.action) ||
      webAsk(asking.action, asking.prompt) ||
      (row.service?.workspace && !settled)) && {
      whole: true,
    }),
    decision,
    change: settled ? null : change,
    from,
    label: settled
      ? `${NO_LONGER_WAITING}: ${decision} From ${from}. Opens the task.`
      : label(decision, change),
  };
}

/** The footer of a long list: how many more there are, or that it folds back. */
export const moreLine = (hidden: number, open: boolean): string =>
  open ? "Show fewer" : `Show ${hidden} more`;
