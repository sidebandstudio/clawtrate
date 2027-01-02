// What each card says, decided from the engine's state alone. These functions
// take the engine's records (`ApprovalCard`, `QuestionCard`, `BotMessageCard`,
// `T3CodeCard`) and return words and flags; the components only draw them.
// Nothing here infers more than a record establishes (conversation.md
// sections 10 to 13).

import type {
  ApprovalCard,
  ApprovalDecision,
  Bot,
  BotMessageCard,
  ClawtrateState,
  ConnectionState,
  InterSessionMessage,
  QuestionCard,
  QuestionItem,
  ReadScope,
  Run,
  RunState,
  StartedTaskState,
  StepRaw,
  T3CodeCard,
  Task,
  Transcript,
  TranscriptItem,
} from "@clawtrate/core";
import {
  ALWAYS_ANY_SITE,
  approvalHeadline,
  CLOCK_HOURS,
  connectedTool,
  callFromStep,
  cleanLine,
  commandStart,
  commandTitle,
  cutText,
  firstUnseen,
  lineOf,
  MAX_PLUGIN_DETAIL_CHARS,
  MAX_TITLE_CHARS,
  ownersLines,
  nameInWords,
  pastFolder,
  placeAsk,
  shownExactly,
  startedTaskOf,
  takesAnswer,
  waitsForAnother,
  WEB_ASK_CHARS,
  webAsk,
} from "@clawtrate/core";
import { askedByRule } from "../bots/rule-words.ts";
import { allowedOn, engineMachine, machineName } from "../format.ts";
import { THREAD_STATE_WORDS } from "../thread-links.ts";
import { firstWords } from "./first-words.ts";
import { HANDED_WORDS } from "./handed-words.ts";
import { macControlOutcome, macControlWords } from "./mac-control-words.ts";
import { mailShown, mailWords, mayDecline, maySend } from "./mail-words.ts";
import { titleWords } from "./question-draft.ts";
import { stopAskingOutcome, stopAskingWords } from "./stop-asking-words.ts";
import type { RawContent } from "./raw.ts";
import { timeOf, tookOf } from "./raw-format.ts";
import type { StepRawState } from "./raw-reads.ts";

// Names ---------------------------------------------------------------------------

/** A bot's name by id, or the id itself when the gateway listed no such bot. */
export function nameOf(bots: Bot[], id: string | null, fallback: string): string {
  if (!id) return fallback;
  return bots.find((bot) => bot.id === id)?.name ?? id;
}

/** The bot id in a session key, `agent:<id>:…`. */
export function agentOfKey(key: string | null): string | null {
  return key ? (/^agent:([^:]+):/.exec(key)?.[1] ?? null) : null;
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  });
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// Approvals -------------------------------------------------------------------------

export type Row = {
  label: string;
  value: string;
  mono?: boolean;
  /** Separate values that must keep their boundaries, such as a command's arguments. */
  list?: string[];
};

/**
 * A routine's standing grant, as the request's `scope` names it, with the
 * gateway's default lifetime (`expiresInDays`, whole days from 1 to 3650)
 * when it sets one; absent, the grant lasts until it is revoked.
 */
function standingGrant(
  card: ApprovalCard,
): { routine: string | null; defaultDays: number | null } | null {
  const scope = record(card.scope);
  if (scope?.kind !== "standing-grant") return null;
  const automation = record(scope.automation);
  const days = scope.expiresInDays;
  return {
    routine:
      str(automation?.name) ??
      str(automation?.cronJobName) ??
      str(automation?.jobName) ??
      str(scope.automation),
    defaultDays:
      typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 3650 ? days : null,
  };
}

/** Where an exec command runs, in the words the request gives. */
function machineOf(card: ApprovalCard): string | null {
  const exec = card.exec;
  if (!exec) return null;
  if (exec.nodeId) return exec.nodeId;
  if (exec.host === "gateway") return "the gateway's machine";
  if (exec.host === "node") return null;
  return exec.host;
}

/** The warnings the request carries: its analysis's warning lines, as sent. */
export function approvalWarnings(card: ApprovalCard): string[] {
  const analysis = record(card.exec?.commandAnalysis);
  const lines = Array.isArray(analysis?.warningLines) ? analysis.warningLines : [];
  return lines.filter((line): line is string => typeof line === "string" && line.trim() !== "");
}

export type ApprovalView = {
  /** "Otto wants to run a command", or what the command deletes, moves or writes over. */
  title: string;
  /** What a settled request asked for, in one line, where that isn't its call (`approvalLine`). */
  line: string | null;
  /** One sentence: what will happen, the machine in bold. */
  summary: {
    lead: string;
    /** A compact form of the command: its first line, shortened; the whole is in the full request. */
    code: string | null;
    /** The command in full, for a tooltip, when `code` shows less of it. */
    codeFull: string | null;
    middle: string;
    machine: string | null;
  };
  /**
   * The address or the search a web request is for, the folder of the one place a waiting request
   * reads or searches, or the start of a command that waits for an answer, under the title; Details
   * has all of a long one.
   */
  asked: { text: string; address: boolean; command?: true } | null;
  /** Who is asking, when it is not the task's own bot. */
  askerLine: string | null;
  /**
   * Why the agent says it asks, when it gave a reason; or what a yes to one of the engine's own
   * cards does, a line for each thing it says.
   */
  reason: string | null;
  /** Whose account of the call the reason is, where it is the bot's: "Otto's explanation". */
  reasonLabel: string | null;
  /** That the person put this tool on the bot's Ask first list, when that is why it asks. */
  ruleLine: string | null;
  /** What allowing it ends, or that it ended meanwhile, where the engine says so. */
  ends: string | null;
  warnings: string[];
  /** The exact text decided on, and its label. */
  exact: { label: string; text: string } | null;
  /** What a yes to one of the engine's own cards sends, whole, shown above its buttons. */
  message: string | null;
  /** The command's arguments, one by one, when the request gives them. */
  argv: string[] | null;
  rows: Row[];
  /** Decisions the request offers, in the card's order. */
  once: boolean;
  always: boolean;
  /** The words for `always` where the title names one site, file or folder: it allows every one. */
  alwaysAny: string | null;
  readScope?: ReadScope;
  /**
   * The form: the request's own fields and what the gateway keeps, in words.
   * `defaultDays` is the lifetime the gateway gives the grant unless told otherwise.
   */
  form: { rows: Row[]; sentence: string; days: boolean; defaultDays: number | null };
  /** Whether the thing decided on is a command, for the outcome sentences. */
  noun: "command" | "action";
  /**
   * An engine approval of the agent's call, or a card of the engine's own: plain words first, the
   * call behind Details, and "Always allow" the engine's own, with no form.
   */
  engine: boolean;
  /** One of the engine's own cards to its owner, whose words say all of it: it has no Details. */
  saysAll: boolean;
  /**
   * The bot asks for a setting of its own, its Ask before changes off or control of its Mac:
   * `notHere` where only another person may.
   */
  ownSetting?: { notHere: string };
};

/** Only the desktop offers this choice. The shared card still has one use and Deny. */
function offeredRead(card: ApprovalCard): ReadScope | undefined {
  const action = card.action;
  if (
    action?.kind !== "tool" ||
    action.tool !== "Read" ||
    !action.place ||
    action.place.search ||
    action.exact ||
    card.ruleAsked ||
    !card.allowedDecisions.includes("allow-once")
  )
    return undefined;
  const scope = action.readScope;
  return scope === "once" ? undefined : scope;
}

function readButton(scope: ReadScope): string {
  const name = nameInWords(scope.path.slice(scope.path.lastIndexOf("/") + 1));
  return scope.kind === "read_folder"
    ? `Always allow in “${name}”`
    : `Always allow reading ${name}`;
}

export function approvalView(
  card: ApprovalCard,
  bots: Bot[],
  taskBot: Bot | undefined,
  /** On the engine, the machine the request is for. */
  on?: string,
): ApprovalView {
  const own = taskBot?.name ?? "The bot";
  const asker = nameOf(bots, card.agentId, own);
  const asking = card.relation === "helper" ? `A helper of ${own}` : asker;
  const asks =
    card.stopAsking !== undefined
      ? stopAskingWords(asker)
      : card.action?.macControl !== undefined
        ? macControlWords(asker, on)
        : null;
  // The engine's own question: the question on its first line, then what a yes allows.
  const [question, ...allows] = ownersLines(card, card.plugin?.title ?? "");
  // A plugin's request names its action in the plugin's own words, shown as sent in the summary;
  // an engine request whose call the engine recorded, in the shared plain words.
  const headline =
    card.action && card.plugin && !asks
      ? approvalHeadline(card.action, card.plugin.title ?? "")
      : null;
  const web = headline && webAsk(card.action, card.plugin?.title ?? "");
  const place = headline && placeAsk(card.action);
  const original = headline && connectedTool(card.action)?.original;
  const readScope = offeredRead(card);
  const wants = place ? place.words : headline?.words;
  // A command still to be allowed: what would not show is written as its code, here and in Details.
  const command =
    headline && card.status === "pending" && card.action?.kind === "command" && card.action.command
      ? shownExactly(card.action.command)
      : null;
  // What it does to files is read from the command: the bot's words may leave some of it out. They
  // are its title only where it reads the bot's own files and does nothing else.
  const does =
    headline && card.action?.kind === "command"
      ? commandTitle(card.action.command ?? "", card.action)
      : null;
  const reasonLabel = card.action?.botReason ? `${possessive(asker)} explanation` : null;
  const title = asks
    ? asks.title
    : question
      ? question
      : does
        ? does.asks
        : wants
          ? `${asking} wants to ${wants[0]!.toLowerCase()}${wants.slice(1)}`
          : card.kind === "plugin"
            ? `${asking} asks for approval`
            : `${asking} wants to ${what(card)}`;
  const askerLine =
    card.relation === "helper"
      ? `Asked by a helper ${own} started for this task.`
      : card.relation === "messaged"
        ? `${asker} is working on a message from ${own}.`
        : null;
  const machine = machineOf(card);
  const grant = standingGrant(card);
  let summary: ApprovalView["summary"];
  let exact: ApprovalView["exact"] = null;
  let message: string | null = null;
  const argv = card.exec?.commandArgv?.length ? card.exec.commandArgv : null;
  const rows: Row[] = [];
  if (card.exec) {
    // The command as the request gives it; its arguments are never joined into a stand-in for it.
    const command = card.exec.command;
    const shown = command ?? argv?.[0] ?? null;
    const code = shown ? compact(shown) : null;
    summary = {
      lead: "Run ",
      code,
      codeFull: shown && code !== shown ? shown : null,
      middle: machine ? " on " : "",
      machine,
    };
    if (command) exact = { label: "Command", text: command };
    if (argv) rows.push({ label: "Arguments", value: argv.join(" "), list: argv });
    if (machine) rows.push({ label: "Runs on", value: machine });
    if (card.exec.cwd) rows.push({ label: "Folder", value: card.exec.cwd, mono: true });
    if (card.agentId) rows.push({ label: "Asked by", value: asker });
    if (card.exec.warningText) rows.push({ label: "Warning", value: card.exec.warningText });
  } else if (headline) {
    const starts = card.action!.kind === "command" ? pastFolder(headline.call) : headline.call;
    const code = web ? web.short(SUMMARY_COMMAND_CHARS) : compact(starts);
    summary = {
      lead: "",
      code,
      codeFull: code === headline.call ? null : headline.call,
      middle: "",
      machine: null,
    };
    const label = { command: "Command", file_change: "Files", tool: "Request", access: "Request" };
    exact = { label: label[card.action!.kind], text: command ?? headline.call };
    // Said whole where the call's own words don't: a search, or a file a link leads to.
    if (place && !place.said)
      rows.push({ label: place.search ? "Searches in" : "File", value: place.whole, mono: true });
    // The card shows its first lines over the command.
    if (command && card.action?.reason)
      rows.push({ label: reasonLabel ?? "Reason", value: card.action.reason });
    if (card.agentId) rows.push({ label: "Asked by", value: asker });
  } else if (asks || question) {
    summary = {
      lead: asks?.settled ?? question!,
      code: null,
      codeFull: null,
      middle: "",
      machine: null,
    };
    if (!asks && card.plugin?.detail) {
      message = shownExactly(card.plugin.detail);
      rows.push(...hiddenRow(card.plugin.detail));
    }
  } else if (card.plugin) {
    summary = {
      lead:
        [card.plugin.title, card.plugin.description].filter(Boolean).join(". ") ||
        "A plugin asks for approval.",
      code: null,
      codeFull: null,
      middle: "",
      machine: null,
    };
    // Exactly as it will be sent, what would not show written as its code, and said to be.
    if (card.plugin.detail) exact = { label: "Detail", text: shownExactly(card.plugin.detail) };
    rows.push(...detailRows(card.plugin.detail ?? "", card.plugin.detailCut));
    if (card.plugin.pluginId) rows.push({ label: "Plugin", value: card.plugin.pluginId });
    if (card.plugin.toolName) rows.push({ label: "Tool", value: card.plugin.toolName, mono: true });
    if (card.plugin.severity) rows.push({ label: "Severity", value: card.plugin.severity });
    if (card.agentId) rows.push({ label: "Asked by", value: asker });
  } else {
    const change = card.systemAgent;
    summary = {
      lead:
        change?.description ??
        change?.title ??
        (on === undefined
          ? "A change to the gateway asks for approval."
          : `A change to ${on} needs your OK.`),
      code: null,
      codeFull: null,
      middle: "",
      machine: null,
    };
    if (change?.command) exact = { label: "Change", text: change.command };
    if (card.agentId) rows.push({ label: "Asked by", value: asker });
  }

  const formRows: Row[] = [];
  if (card.exec) {
    if (card.exec.command)
      formRows.push({ label: "Command", value: card.exec.command, mono: true });
    if (argv) formRows.push({ label: "Arguments", value: argv.join(" "), list: argv, mono: true });
    if (card.exec.cwd) formRows.push({ label: "Folder", value: card.exec.cwd, mono: true });
    if (machine) formRows.push({ label: "Runs on", value: machine });
  }
  if (card.agentId) formRows.push({ label: "Bot", value: asker });
  if (grant) {
    formRows.push({
      label: "For",
      value: grant.routine ? `The routine ${grant.routine}` : "The routine that asked",
    });
  }
  const sentence = grant
    ? `${grant.routine ? `The routine ${grant.routine}` : "The routine"} may run this command without asking.`
    : card.kind === "exec"
      ? `The gateway will add this to ${machine ? `${possessive(machine)} allowlist` : "the host's allowlist"}, so ${asker} is not asked again for commands it matches. The gateway decides what that covers; it can be wider than this exact command.`
      : remembers(on);

  return {
    title,
    line: does
      ? does.unclear
        ? `${does.says}: ${summary.code}`
        : does.says
      : // A file by its name, as on the card that waited: its whole path is in Details.
        headline && card.action?.paths?.length
        ? headline.words
        : null,
    summary,
    asked: command
      ? { text: commandStart(command), address: false, command: true }
      : place && card.status === "pending"
        ? {
            text: readScope ? shownExactly(readScope.path) : place.folder(WEB_ASK_CHARS),
            address: false,
          }
        : original
          ? { text: original, address: false }
          : web && { text: web.short(WEB_ASK_CHARS), address: web.site !== null },
    askerLine,
    reason: asks
      ? asks.line
      : question
        ? allows.join("\n") || null
        : (headline && !does?.botSays && card.action?.reason) || null,
    reasonLabel,
    ruleLine: card.ruleAsked ? askedByRule(asker) : null,
    ends: accountsLine(card, own),
    warnings: approvalWarnings(card),
    exact,
    message,
    argv,
    rows,
    once: card.allowedDecisions.includes("allow-once"),
    ...(readScope && { readScope }),
    always: !!readScope || card.allowedDecisions.includes("allow-always"),
    alwaysAny: readScope
      ? readButton(readScope)
      : place
        ? place.always
        : web?.site
          ? ALWAYS_ANY_SITE
          : null,
    // A lifetime only where the gateway mints a dated grant, and never for a plugin request.
    form: {
      rows: formRows,
      sentence,
      days: grant !== null && card.kind !== "plugin",
      defaultDays: card.kind === "plugin" ? null : (grant?.defaultDays ?? null),
    },
    noun: card.kind === "exec" ? "command" : "action",
    engine: headline !== null || asks !== null || !!question,
    saysAll: !!question,
    ...(asks && { ownSetting: { notHere: asks.notHere } }),
  };
}

export function detailRows(text: string, cut = false): Row[] {
  const rows = hiddenRow(text);
  if (text && cut) {
    const most = MAX_PLUGIN_DETAIL_CHARS.toLocaleString("en-US");
    rows.push({ label: "Cut", value: `Only its first ${most} characters are shown.` });
  }
  return rows;
}

/** Says that text shown by `shownExactly` holds characters written as their codes; none when it holds none. */
function hiddenRow(text: string): Row[] {
  const unseen = firstUnseen(text);
  if (unseen === undefined) return [];
  return [
    {
      label: "Hidden",
      value: `This has characters that don't show, or that change the order of the text. Each is written here as its code, such as ${unseen}. They're sent as they are.`,
    },
  ];
}

function what(card: ApprovalCard): string {
  return card.kind === "exec" ? "run a command" : "change the gateway";
}

/** "media-box's"; the gateway's own machine keeps "the gateway's" list. */
/** What a saved decision on a request that isn't a command is said to do. */
const remembers = (on?: string) =>
  on === undefined
    ? "The gateway will remember this decision for requests it treats as the same."
    : "Clawtrate remembers this for the same kind of request.";

function possessive(name: string): string {
  return name === "the gateway's machine" ? "the gateway's" : `${name}'s`;
}

/** On a card the person's connected accounts were closed under. */
const ACCOUNTS_CLOSED = "This chat can't use your accounts any more.";

/** What a yes to the card does to the person's connected accounts, or that they closed meanwhile. */
export function accountsLine(
  { accountsClosed, action }: Pick<ApprovalCard, "accountsClosed" | "action">,
  bot: string,
): string | null {
  if (accountsClosed) return ACCOUNTS_CLOSED;
  return action?.closesAccounts
    ? `If you allow this, ${bot} can't use your accounts in this chat any more.`
    : null;
}

/** Characters of a command the summary shows; the full request holds the rest. */
export const SUMMARY_COMMAND_CHARS = 72;

/** The first line of a command, shortened to the summary's length, marked when anything is left out. */
function compact(text: string): string {
  const lines = text.split("\n");
  const first = lines[0] ?? "";
  const cut = first.length > SUMMARY_COMMAND_CHARS;
  return cut || lines.length > 1 ? `${first.slice(0, SUMMARY_COMMAND_CHARS).trimEnd()}…` : first;
}

/** The decision buttons' words: "Allow" when there is no reusable rule to offer. */
export function allowLabel(view: Pick<ApprovalView, "always">): string {
  return view.always ? "Allow once" : "Allow";
}

/**
 * Who can allow a card the engine takes no yes for from this device (`you.answer`): the owner of a
 * card for the owner alone (`byOwner`, `ownerOnly`), the one person who can now, or else anyone whose
 * role may: for the use of the bots' computer any Owner, never a Manager. `machine` is where the
 * owner's own app is.
 */
export function whoAllows(
  {
    canAnswer = [],
    byOwner,
    ownerOnly,
    action,
  }: Pick<ApprovalCard, "canAnswer" | "byOwner" | "ownerOnly" | "action">,
  machine: string,
): string {
  const owners = byOwner === true || ownerOnly === true;
  const [who] = owners || canAnswer.length === 1 ? canAnswer : [];
  if (who && !who.you) return `Only ${who.name ?? "the owner"} can allow this.`;
  if (!owners)
    return action?.computer !== undefined ||
      action?.installClawtrate === true ||
      action?.macControl !== undefined
      ? "Only an Owner can allow this."
      : action?.macBlocked !== undefined
        ? "Only an Owner can check again."
        : "Only a Manager or the owner can allow this.";
  // A device the owner marked still can't allow this one: only their own app can.
  if (!byOwner) return `This can only be allowed in Clawtrate on ${machine}.`;
  return `Only the owner can allow this. If that's you, use Clawtrate on ${machine}, or mark this device as yours there.`;
}

/** "Expires in 28 minutes; the command is not run if it does." */
export function expiryLine(card: ApprovalCard, now: number): string | null {
  if (card.expiresAt === null || card.status !== "pending") return null;
  const minutes = Math.max(1, Math.round((card.expiresAt - now) / 60_000));
  const noun = card.kind === "exec" ? "the command is" : "the action is";
  const span =
    minutes >= 120
      ? `${Math.round(minutes / 60)} hours`
      : minutes === 1
        ? "1 minute"
        : `${minutes} minutes`;
  return `Expires in ${span}; ${noun} not run if it does.`;
}

export type ResolvedView = {
  tag: string;
  tone: "accent" | null;
  sentence: string;
  /** What was saved, in the form's words. */
  saved: string | null;
  /** The line when another decision won. */
  winner: string | null;
};

/**
 * A settled approval: what the gateway reported and no more. Allowing is not
 * proof that a command ran; an outcome this client only inferred, or one the
 * gateway gave without saying how, is not stated as more.
 */
export function resolvedView(
  card: ApprovalCard,
  bots: Bot[],
  taskBot: Bot | undefined,
  run:
    | (Pick<Run, "state" | "stopRequestedAt" | "restarted" | "recovery"> &
        Partial<Pick<Run, "error">>)
    | undefined,
  /** On the engine, the machine the request was for. */
  on?: string,
): ResolvedView {
  const name = nameOf(bots, card.agentId, taskBot?.name ?? "The bot");
  const not = card.kind === "exec" ? "command was not run" : "action was not done";
  const can = card.kind === "exec" ? "The command can run now." : "It can go ahead now.";
  const notRun = card.kind === "exec" ? "The command was not run." : "Nothing was done.";
  const winner =
    card.error && /already been settled/.test(card.error)
      ? `${card.resolvedBy ? `Decided by ${card.resolvedBy}${card.resolvedAt ? ` at ${clock(card.resolvedAt)}` : ""}. ` : ""}Your decision was not applied.`
      : null;
  if (card.stopAsking !== undefined) {
    const restarted = card.reason === "engine-restarted" || run?.restarted === true;
    const outcome = stopAskingOutcome(card, name, restarted);
    const tone = card.status === "allowed" ? "accent" : null;
    return { ...outcome, tone, saved: null, winner: null };
  }
  if (card.action?.macControl !== undefined) {
    const outcome = macControlOutcome(card, name, on);
    const tone = outcome.tag === "Allowed" ? "accent" : null;
    return { ...outcome, tone, saved: null, winner: null };
  }
  // Of this request alone: the same draft may have been asked for, and saved, in another.
  if (card.draft !== undefined && card.accessEnded && card.status === "closed") {
    return {
      tag: "Not saved",
      tone: null,
      sentence: `${name}'s access to save drafts on ${card.draft.from} ended before this was answered. This request saved nothing.`,
      saved: null,
      winner: null,
    };
  }
  const grant = standingGrant(card);
  const machine = machineOf(card);
  switch (card.status) {
    case "allowed":
      if (card.decision === "allow-always") {
        return {
          tag: "Always allowed",
          tone: "accent",
          sentence: `Allowed, and saved. ${can}`,
          saved: grant
            ? `${grant.routine ? `The routine ${grant.routine}` : "The routine"} may run this command without asking.`
            : card.kind === "exec"
              ? `Added to ${machine ? possessive(machine) : "the host's"} allowlist. The gateway decides what it covers. Seeing that list needs admin access.`
              : on === undefined
                ? remembers()
                : // It may have been taken back since: what the answer was, never that it holds.
                  "This answer also covered later requests of the same kind.",
          winner,
        };
      }
      // A yes the engine asked its owner for itself, or to a setting's change, isn't asked again: it
      // settled the question.
      if (card.decision === "allow-once" && !card.byOwner && card.setting === undefined) {
        return {
          tag: "Allowed once",
          tone: "accent",
          sentence: `Allowed once. ${can} ${name} will ask again next time.`,
          saved: null,
          winner,
        };
      }
      return { tag: "Allowed", tone: "accent", sentence: `Allowed. ${can}`, saved: null, winner };
    case "denied": {
      if (card.t3Code !== undefined) {
        const none = card.t3Code === "start" ? "Nothing was started." : "Nothing was sent.";
        const sentence = `Not allowed. ${none}`;
        return { tag: "Not allowed", tone: null, sentence, saved: null, winner };
      }
      // "Not now" was the answer to a card that offered it, and not a no for good.
      const label = card.declineLabel ?? "Denied";
      const denied = label === "Don't allow" ? "Not allowed" : label;
      return { tag: denied, tone: null, sentence: `${denied}. ${notRun}`, saved: null, winner };
    }
    case "expired": {
      const at = card.resolvedAt ?? card.expiresAt;
      return {
        tag: "Expired",
        tone: null,
        sentence: `Expired${at ? ` at ${clock(at)}` : ""} without an answer. ${notRun}`,
        saved: null,
        winner: null,
      };
    }
    case "cancelled":
      return {
        tag: "Cancelled",
        tone: null,
        sentence:
          run?.stopRequestedAt !== null && run?.stopRequestedAt !== undefined
            ? `You stopped the run before answering. ${notRun}`
            : `The gateway cancelled this request before it was answered. ${notRun}`,
        saved: null,
        winner: null,
      };
    case "closed":
    case "pending": {
      // On the engine, an approval the restart closed (`engine-restarted`): it authorizes nothing.
      // A run an engine from before restart summaries stopped says it of each it left.
      if (card.reason === "engine-restarted" || (run?.restarted && run.recovery === undefined)) {
        return {
          tag: "Closed",
          tone: null,
          sentence: "Closed when the engine restarted.",
          saved: null,
          winner: null,
        };
      }
      // Closed: the gateway settled it without saying how (`outcomeUnknown`, a
      // settlement that allows nothing), or a reload no longer listed it
      // (`inferred`, which says nothing about how it ended).
      const ended = run && isEnded(run.state);
      const failed = run?.state === "failed";
      // On the engine, one nobody answered before its run ended: what it asked for never ran.
      const never = ended && card.reason === "run-ended";
      // Its computer went first: how the run itself went isn't known, so it isn't said to have failed.
      if (never && failed && run.error?.kind === "machine-away") {
        return {
          tag: "Closed: disconnected",
          tone: null,
          sentence:
            "The computer disconnected before this was answered, so the request wasn't done.",
          saved: null,
          winner,
        };
      }
      if (never || (card.outcomeUnknown && !card.inferred)) {
        return {
          tag: ended ? (failed ? "Closed: the run failed" : "Closed: the run ended") : "Closed",
          tone: null,
          sentence: ended
            ? `The run ${failed ? "failed" : "ended"} before this was answered. The ${never ? "request was not done" : not}.`
            : `The gateway closed this request without allowing it. ${notRun}`,
          saved: null,
          winner,
        };
      }
      return {
        tag: ended ? (failed ? "Closed: the run failed" : "Closed: the run ended") : "Closed",
        tone: null,
        sentence: ended
          ? `${name}'s run has ended and this request is closed. ${on === undefined ? "The gateway did not say how it was settled." : "How it was settled wasn't recorded."}`
          : on === undefined
            ? "This request was settled while this app was not watching. The gateway did not say how."
            : "This request was settled while this app was not watching. How it was settled wasn't recorded.",
        saved: null,
        winner,
      };
    }
  }
}

function isEnded(state: RunState): boolean {
  return (
    state === "completed" || state === "failed" || state === "stopped" || state === "cancelled"
  );
}

/** The one-line summary on a folded resolved card. */
export function approvalLine(card: ApprovalCard, view: ApprovalView): string {
  if (view.line) return view.line;
  if (view.summary.code) {
    return `${view.summary.lead}${view.summary.code}${view.summary.machine ? ` on ${view.summary.machine}` : ""}`;
  }
  return view.summary.lead;
}

export type DecisionPhase =
  /** Nothing sent, or the last attempt never left this client. */
  | "choose"
  | "sending"
  /** The gateway answered with an error; whether the request is open is said only once read back. */
  | "refused"
  /** No answer came: only deny, and "Check again", until the request is read back. */
  | "unknown";

export function decisionPhase(card: ApprovalCard): DecisionPhase {
  if (card.submitting) return "sending";
  if (card.decisionError === "unknown") return "unknown";
  if (card.decisionError === "refused") return "refused";
  return "choose";
}

/**
 * Which decisions may be sent now. Deny always; nothing else while the outcome is unknown or the text
 * was cut. On the engine "Always allow" changes what the bot does from now on, so the engine takes it
 * only from a connection that may manage bots.
 */
export function sendableDecisions(
  card: ApprovalCard,
  wholeTextRead: boolean,
  connection: Pick<ConnectionState, "engine" | "canManage">,
  // Only a client that actually shows this grant can offer it. The phone passes none.
  displayed?: ReadScope,
): Set<ApprovalDecision> {
  const out = new Set<ApprovalDecision>(["deny"]);
  if (card.status !== "pending" || card.decisionError === "unknown") return out;
  if (card.decisionCut && !wholeTextRead) return out;
  const offered = offeredRead(card);
  if (
    connection.engine &&
    connection.canManage &&
    offered &&
    displayed?.kind === offered.kind &&
    displayed.path === offered.path
  )
    out.add("allow-always");
  const always = connection.engine !== true || connection.canManage;
  for (const each of card.allowedDecisions) if (each !== "allow-always" || always) out.add(each);
  return out;
}

// Questions -------------------------------------------------------------------------

export const LETTERS: readonly string[] = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

/** An answered row: the chosen option's letter, or none for a typed answer. */
export type AnsweredRow = { letter: string | null; text: string };

/** The rows an answered question shows: options matched by their label or value, typed text as typed. */
export function answeredRows(item: QuestionItem, answers: string[] | undefined): AnsweredRow[] {
  return (answers ?? []).map((answer) => {
    const index = item.options.findIndex(
      (option) => option.label === answer || (option.value !== null && option.value === answer),
    );
    const option = index === -1 ? undefined : item.options[index];
    return option
      ? { letter: LETTERS[index] ?? null, text: option.label }
      : { letter: null, text: answer };
  });
}

/** Whether a card that asked for one of the person's accounts, drawn as a question, closed with them. */
export const closedWithAccounts = (card: Pick<QuestionCard, "raw" | "status">): boolean =>
  card.status === "closed" &&
  (card.raw as { accountsClosed?: unknown } | null | undefined)?.accountsClosed === true;

/** What a settled question says under each title. */
export function questionNote(card: QuestionCard, run: Pick<Run, "state"> | undefined): string {
  switch (card.status) {
    case "dismissed":
      return "Dismissed";
    case "expired":
      return "Expired without an answer";
    case "cancelled":
      return "Cancelled: you stopped the run";
    case "closed":
      if (closedWithAccounts(card)) return ACCOUNTS_CLOSED;
      return run?.state === "failed" ? "Closed: the run failed" : "Closed: the run ended";
    default:
      return "";
  }
}

/** The card's accessible name. */
export function questionName(card: QuestionCard, botName: string): string {
  const first = card.questions[0];
  return `${botName} asks: ${(first && titleWords(card, first)) || "a question"}`;
}

// Messaged cards --------------------------------------------------------------------

/** The states the Messaged card shows, by their keys in the design. */
export type MessagedKey =
  | "call-started"
  | "approval"
  | "sent"
  | "working"
  | "recipient-waiting"
  | "no-reply"
  | "finished"
  | "replied"
  | "recipient-stopped"
  | "recipient-failed"
  | "failed"
  | "blocked"
  | "not-sent"
  | "refused"
  | "unknown"
  | "sending"
  | "delivery-unknown";

/** [mark, word, tone] for each state. */
export const MESSAGED_STATES: Record<
  MessagedKey,
  [string, string, "accent" | "warn" | "danger" | null]
> = {
  "call-started": ["sending", "Call started", null],
  approval: ["waiting", "Waiting for approval", "warn"],
  sent: ["check", "Sent", null],
  working: ["working", "Working", "accent"],
  "recipient-waiting": ["waiting", "Recipient waiting", "warn"],
  "no-reply": ["queued", "No reply yet", null],
  finished: ["check", "Finished", null],
  replied: ["check", "Replied", "accent"],
  "recipient-stopped": ["stopped", "Recipient stopped", null],
  "recipient-failed": ["failed", "Recipient failed", "danger"],
  failed: ["failed", "Failed", "danger"],
  blocked: ["failed", "Blocked by policy", "danger"],
  "not-sent": ["stopped", "Not sent", null],
  refused: ["failed", "Not sent", "danger"],
  unknown: ["queued", "Unknown", null],
  sending: ["sending", "Sending", null],
  "delivery-unknown": ["queued", "Delivery unknown", null],
};

/**
 * States in which an event established that the message went: the call
 * returned and its result says the recipient took it, or that it went before
 * an error. Only these call the outgoing row "sent"; in every other state the
 * bot only asked to send it (the time is when the call began).
 */
const DELIVERED: ReadonlySet<MessagedKey> = new Set([
  "sent",
  "working",
  "recipient-waiting",
  "no-reply",
  "finished",
  "replied",
  "recipient-stopped",
  "recipient-failed",
]);

/** The verb of the outgoing row on a Messaged card. */
export function sentVerb(key: MessagedKey): string {
  return DELIVERED.has(key) ? "sent" : "asked to send";
}

/** States that the connection's loss turns into "Last seen …": they stand for work under way. */
export const LIVE_STATES: ReadonlySet<MessagedKey> = new Set([
  "call-started",
  "working",
  "sending",
]);

/**
 * The one line a message to another bot folds to: its verb, whether the exchange is in flight
 * (a working recipient and a sweep), and the state word it shows. While the call has only started,
 * the verb says so ("Messaging") and no word claims more; once the connection is lost nothing
 * moves and live states read "Last seen …". A message the engine sent to no bot says so in its verb
 * alone. `name` is the word for the line's accessible name.
 */
export function botLine(
  key: MessagedKey,
  lost: boolean,
  /** A follow-up to a task the bot started: the line names the task. */
  followUp: boolean,
): { verb: string; live: boolean; word: string | null; name: string } {
  const [, word] = MESSAGED_STATES[key];
  const name = lost && LIVE_STATES.has(key) ? `Last seen ${word.toLowerCase()}` : word;
  const started = key === "call-started";
  if (key === "refused") return { verb: "Couldn't message", live: false, word: null, name };
  return {
    verb: started ? (followUp ? "Sending to" : "Messaging") : followUp ? "Sent to" : "Messaged",
    live: LIVE_STATES.has(key) && !lost,
    word: started && !lost ? null : name,
    name,
  };
}

function approvalOf(id: string | null, approvals: ApprovalCard[]): ApprovalCard | undefined {
  return id ? approvals.find((each) => each.id === id) : undefined;
}

/** The design's state for a "Messaged <bot>" card, from the engine's. */
export function botMessageKey(card: BotMessageCard): MessagedKey {
  switch (card.state) {
    case "started":
      return "call-started";
    case "waiting-for-approval":
      return "approval";
    case "sent":
      // A timeout that says the message was sent before the error: it went, and no reply came in time.
      return card.resultStatus === "timeout" ? "no-reply" : "sent";
    case "working":
      return "working";
    case "recipient-waiting":
      return "recipient-waiting";
    case "no-reply-yet":
      // A send that didn't wait has no reply in the call; Finished once the recipient run completed.
      return (card.engine || card.resultStatus === "accepted") &&
        card.recipientRunState === "completed"
        ? "finished"
        : "no-reply";
    case "recipient-outcome-unknown":
      return "no-reply";
    case "replied":
      return "replied";
    case "recipient-stopped":
      return "recipient-stopped";
    case "failed":
      // The send was accepted and the recipient's own run then failed: the failure is the recipient's.
      return card.recipientRunState === "failed" &&
        (card.engine || (card.resultStatus !== null && card.resultStatus !== "error"))
        ? "recipient-failed"
        : "failed";
    case "blocked-by-policy":
      return "blocked";
    case "not-sent":
      return card.engine ? "refused" : "not-sent";
    case "unknown":
      return "unknown";
  }
}

/** The design's state for a "Messaged T3 Code" card, from the engine's. */
export const T3_KEYS: Record<T3CodeCard["state"], MessagedKey> = {
  sending: "sending",
  sent: "sent",
  queued: "sent",
  answered: "sent",
  working: "working",
  waiting: "recipient-waiting",
  finished: "finished",
  failed: "recipient-failed",
  stopped: "recipient-stopped",
  expired: "sent",
  "not-sent": "refused",
  unknown: "delivery-unknown",
};

/** Its state word: a thread that waits for the person, failed or was stopped has a bot's task's. */
export const t3Word = ({ state }: T3CodeCard): string =>
  state === "waiting" || state === "failed" || state === "stopped"
    ? STARTED_STATES[state][1]
    : MESSAGED_STATES[T3_KEYS[state]][1];

function senderStopped(run: Pick<Run, "state"> | undefined): boolean {
  return run?.state === "stopped" || run?.state === "stopping" || run?.state === "cancelled";
}

/** Why a card is Not sent, from the approval it waited on. */
function notSentLine(
  approval: ApprovalCard | undefined,
  sender: string,
  run: Pick<Run, "state"> | undefined,
): string {
  if (approval?.status === "denied") return "You denied the approval. Nothing was sent.";
  if (approval?.status === "expired") return "The approval expired. Nothing was sent.";
  if (senderStopped(run))
    return `${sender} was stopped before the call was made. Nothing was sent.`;
  return `${sender} moved on before making this call. Nothing was sent.`;
}

/**
 * The engine's refusal of a bot that isn't allowed to message another, whole. It speaks to the bot,
 * and nothing else in the record marks this reason, so it is known by its sentence. The name in it
 * is the bot's at the time, which may have changed since.
 */
export const messagingRefused = (card: BotMessageCard) =>
  !!card.error && /^You can't message .+\.$/u.test(card.error);

/**
 * What the open card says came back from the recipient, for every state but Working, and Replied when
 * the card holds the reply.
 */
export function botMessageNote(
  key: MessagedKey,
  card: BotMessageCard,
  /** `task`: the title of the task the message went to, when the card names one. */
  names: { sender: string; recipient: string; task?: string | null },
  approvals: ApprovalCard[],
  run: Pick<Run, "state"> | undefined,
): string {
  const { sender: s, recipient: r } = names;
  switch (key) {
    case "approval":
      return "This message waits for your approval. Nothing has been sent.";
    case "call-started":
      return card.engine
        ? `No answer from ${r} yet.`
        : `${s} began this call. Nothing yet shows that it was made.`;
    case "sent":
      // A gateway's send that went always carries its status; the engine's carries none, and no
      // reply tied to it, so it claims none.
      return card.resultStatus === null
        ? conversationLine(r, card.unavailable)
        : `${r} received it. No reply yet.`;
    case "replied":
      return card.engine ? conversationLine(r, card.unavailable) : "";
    case "recipient-waiting":
      return `${r} is waiting on its user in its own task: it asked a question, or it needs an approval.`;
    case "no-reply":
      // On the engine, a call that failed gave up on the reply; one ended with its run did not.
      if (card.engine)
        return card.error === null
          ? `No answer from ${r} yet.`
          : "The message was sent, and no reply came in time.";
      return `${card.resultStatus === "timeout" ? "The message was sent, and no reply came in time." : `${r}'s run finished without a reply.`} A reply that names this message appears here; any other arrives as a message from ${r}.`;
    case "finished":
      // The engine's record says that it finished with nothing said, as of a person's own message.
      if (card.engine) return HANDED_WORDS.noReply(r);
      return card.recipientRunHasAnswer
        ? `Finished. The answer is in ${names.task ?? `${r}'s task`}.`
        : "Finished.";
    case "recipient-stopped":
      return `${r}'s run for this message was stopped before it replied.`;
    case "recipient-failed":
      return `${r}'s run for this message failed.`;
    case "failed":
      return "The call failed.";
    case "blocked":
      return `A messaging rule stopped this${card.error ? `: ${card.error}` : ""}. Nothing was sent.`;
    case "not-sent":
      return notSentLine(approvalOf(card.approvalId, approvals), s, run);
    case "refused":
      if (messagingRefused(card)) return `${r} didn't allow messages from ${s}.`;
      return card.error || "The call failed.";
    case "unknown":
      return senderStopped(run)
        ? `${s} was stopped before the call returned. The gateway cannot say whether ${r} received it.`
        : `The call ended without a result that says whether ${r} received it.`;
    default:
      return "";
  }
}

/** What the open T3 Code card says became of it: the engine's word, or the record's reason. */
/**
 * What was sent, for its card: the step's start of a long one until its call is read (`raw`), then
 * whole. An agent may name calls alike in two runs, so only a text with this very start is its own.
 */
export function t3Sent({ call, textCut }: T3CodeCard, raw?: StepRaw | null): SentText {
  if (textCut !== true) return { text: call.sent, cut: false };
  const whole = record(raw?.call)?.sent;
  return typeof whole === "string" && whole.startsWith(call.sent)
    ? { text: whole, cut: false }
    : { text: call.sent, cut: true };
}
type SentText = { text: string; cut: boolean };

export function t3Note({ call, state }: T3CodeCard, bot: string): string {
  switch (state) {
    case "sending":
      return "T3 Code hasn't answered yet.";
    case "sent":
      return call.tool === "start"
        ? "T3 Code started a new thread with it."
        : "T3 Code got it and started on it in that thread.";
    case "queued":
      return "T3 Code got it. It starts once the thread finishes what it's doing.";
    case "answered":
      return "T3 Code took it as the answer it was waiting for.";
    case "working":
      return `T3 Code is working on it. ${bot} hears when it's done.`;
    case "waiting":
      return "That thread is waiting for your answer in T3 Code.";
    case "finished":
      return "That thread is done.";
    case "failed":
      return "T3 Code got it, and its run in that thread failed.";
    case "stopped":
      return "T3 Code got it, and its run in that thread was stopped.";
    case "expired":
      return "Clawtrate stopped checking on this after a day. See how it went in T3 Code.";
    case "not-sent":
      return call.reason ?? "Nothing was sent.";
    case "unknown":
      // The engine's reason says all of it; a call cut off has none.
      return call.reason ?? "It isn't known whether T3 Code got this.";
  }
}

/** The person's own folder at the start of a path, as macOS, Linux and Windows have it. */
const HOME = /^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/u;

/**
 * Where a call to T3 Code went, as chips. T3 Code names a project by an id of its own, which says
 * nothing to a person: only a project named by its folder is shown, from the person's home on.
 */
export function t3Chips({ call }: T3CodeCard): Row[] {
  const path = /^(?:\/|~\/|[A-Za-z]:\\)/u.test(call.project);
  const thread = call.tool === "start" ? "New" : call.title;
  return [
    ...(thread ? [{ label: "Thread", value: thread }] : []),
    ...(path ? [{ label: "Project", value: call.project.replace(HOME, "~") }] : []),
    ...(call.computer ? [{ label: "Computer", value: call.computer }] : []),
  ];
}

/** Who a "Messaged <bot>" card names, from the recipient the call or its result gave. */
export function recipientName(
  card: BotMessageCard,
  bots: Bot[],
): { id: string | null; name: string } {
  const id = card.recipient.agentId;
  if (card.unavailable && !bots.some((bot) => bot.id === id))
    return { id: null, name: "another bot" };
  if (id) return { id, name: nameOf(bots, id, id) };
  return { id: null, name: card.recipient.label ?? "another bot" };
}

/**
 * A "Started a task" card's state: its mark, its word and its tone. A listed task's state reads
 * as its row in the task list says it (F-587).
 */
export const STARTED_STATES: Record<
  StartedTaskState,
  [string, string, "accent" | "warn" | "danger" | null]
> = {
  starting: ["sending", "Starting", null],
  started: ["check", "Started", null],
  idle: ["check", "Started", null],
  queued: ["queued", "Queued", null],
  working: ["working", "Working", "accent"],
  waiting: ["waiting", "Waiting for you", "warn"],
  blocked: ["blocked", "Blocked", "warn"],
  done: ["done", "Done", null],
  "done-with-failures": ["failed", "Done with failures", "danger"],
  failed: ["failed", "Failed", "danger"],
  stopped: ["stopped", "Stopped", null],
  "couldnt-start": ["failed", "Couldn't start", "danger"],
  unknown: ["queued", "Unknown", null],
};

/**
 * The task a bot's message went to, when it is a task this conversation started (F-587): only by
 * the key the send's own result names, and only a task the list holds as started from here. Its
 * title cleaned as the "Started a task" card cleans it; null when that leaves nothing.
 */
export function sentToTask(
  card: BotMessageCard,
  listed: Record<string, Task[]>,
  taskKey: string,
): Task | null {
  const key = card.recipient.source === "result" ? card.recipient.sessionKey : null;
  const task = startedTaskOf(listed, key, taskKey);
  const title = task ? cleanLine(task.title, MAX_TITLE_CHARS) : "";
  return task && title ? { ...task, title } : null;
}

/**
 * What an opened Messaged card says when the engine gave it neither the message nor a reply: the
 * conversation is in the recipient's task, which "Open in <bot>" opens.
 */
export function conversationLine(recipient: string, unavailable?: BotMessageCard["unavailable"]) {
  if (unavailable === "unlisted") return NOT_LISTED_LINE;
  return unavailable
    ? THREAD_STATE_WORDS[unavailable]
    : `The conversation is in ${recipient}'s task.`;
}

/**
 * The first line of a message, for the folded card: its words without its Markdown's marks, or the
 * line as it was written when the message has none, as one that is only a picture or a table.
 */
export function firstLineOf(text: string | null): string {
  if (!text) return "";
  return firstWords(text) || (text.split("\n").find((line) => line.trim()) ?? "").trim();
}

/** A request's first line is read out up to about this long. */
const SPOKEN_CHARS = 160;

/** The accessible name of a line: what it did, the request's first line as a sentence, the state. */
export function spokenLine(did: string, first: string, state: string): string {
  if (!first) return `${did}. ${state}.`;
  const kept = cutText(first, SPOKEN_CHARS);
  const said = kept === first ? first : `${kept.replace(/\s+\S*$/u, "") || kept}…`;
  return `${did}: ${said}${/[.!?…。！？]["'”’)\]]*$/u.test(said) ? "" : "."} ${state}.`;
}

/** A bot for an avatar: the listed one, or one drawn from its id. */
export function botFor(bots: Bot[], id: string | null, name: string): Bot {
  return (
    bots.find((bot) => bot.id === id) ?? {
      id: id ?? name,
      name,
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault: false,
    }
  );
}

/** A Messaged card's time of day, "3:04 PM"; nothing for a time the gateway did not report. */
export function clockOf(at: number | null): string {
  return at === null
    ? ""
    : new Date(at).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        ...CLOCK_HOURS,
      });
}

function rawArgs(raw: StepRaw | null): unknown {
  const call = raw?.call as Record<string, unknown> | null | undefined;
  const value = call?.args ?? call?.arguments ?? call?.input;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

function rawResult(raw: StepRaw | null): unknown {
  const result = raw?.result as Record<string, unknown> | null | undefined;
  if (!result) return undefined;
  return result.result ?? result;
}

/** Raw for a call card: the call's tool, arguments and result as the gateway sent them or the engine recorded them. */
export function callRaw(
  read: StepRawState,
  step: { toolName: string | null; startedAt: number | null; endedAt: number | null },
  ids: Array<{ label: string; value: string | null }>,
  error: string | null,
  running: boolean,
  truncated: boolean,
  /** The message the call sent, to the letter, where its arguments may not have it. */
  message: string | null = null,
): RawContent {
  if (read.state !== "available") return read.content;
  const raw = read.raw;
  // The engine's record names its own tool (`call.tool`) and keeps no input; a gateway's names none.
  const own = (raw?.call as Record<string, unknown> | null | undefined)?.tool;
  const engine = typeof own === "string" ? own : null;
  const args = rawArgs(raw);
  return {
    state: "loaded",
    ...(read.cut ? { notes: [read.cut] } : {}),
    tool: engine ?? step.toolName,
    ...(engine === null
      ? args === undefined && message !== null
        ? {}
        : { args: args ?? null }
      : { missing: [{ label: "Arguments", text: "Arguments weren't kept." }] }),
    result: rawResult(raw),
    error,
    ...(message === null ? {} : { events: [["Message", message]] }),
    running,
    truncated: truncated || read.cut !== undefined,
    timing: [
      { label: "Started", value: timeOf(step.startedAt) },
      { label: "Ended", value: timeOf(running ? null : step.endedAt) },
      { label: "Took", value: running ? "not reported" : tookOf(step.startedAt, step.endedAt) },
    ],
    ids: ids.flatMap((id) => (id.value ? [{ label: id.label, value: id.value }] : [])),
  };
}

/**
 * The identifiers a "Messaged <bot>" card's Raw names. On the engine (`engine`: its step carries
 * `messaged`) the recipient is the task the call started; on the gateway it is a session.
 */
export function botMessageIds(
  card: BotMessageCard,
  engine = false,
): Array<{ label: string; value: string | null }> {
  return [
    { label: "Tool call", value: card.toolCallId },
    { label: "Run", value: card.runId },
    { label: engine ? "Recipient task" : "Recipient session", value: card.recipient.sessionKey },
    { label: "Recipient run", value: card.recipientRunId },
    { label: "Approval", value: card.approvalId },
  ];
}

/** The recipient's live phrase, where this viewer holds its task: its running step's title. */
export function recipientPhrase(
  transcripts: Record<string, { runs: Run[] }>,
  sessionKey: string | null,
  runId: string | null,
): string | null {
  if (!sessionKey || !runId) return null;
  const run = transcripts[sessionKey]?.runs.find((each) => each.id === runId);
  if (!run) return null;
  const step = [...run.steps].reverse().find((each) => each.status === "running");
  return step?.title ?? "Thinking";
}

/** A bot's task as the list here holds it: absent once it is gone, or where this person may not use it. */
export const listedTask = (
  state: Pick<ClawtrateState, "tasksByBot">,
  botId: string,
  key: string,
): Task | undefined => state.tasksByBot[botId]?.find((task) => task.key === key);

/**
 * The recipient's task "Open in <bot>" goes to: only the one the send's result named, of a bot
 * known by its id. A session key is never built from a label.
 */
export function recipientTask(card: BotMessageCard): { botId: string; key: string } | null {
  const id = card.recipient.agentId;
  if (card.unavailable) return null;
  return card.recipient.source === "result" && card.recipient.sessionKey !== null && id !== null
    ? { botId: id, key: card.recipient.sessionKey }
    : null;
}

/**
 * Whether the run an engine's Messaged card's message went to waits on the person now, as the
 * recipient's row in the list says: what else that task asks, from a run of its own, is not this
 * message's. Where a later message joined the same run, only the later card has it.
 */
export function waitsHere(
  card: BotMessageCard,
  theirs: Task | undefined,
  transcript: Pick<Transcript, "runs"> | undefined,
): boolean {
  const runId = card.recipientRunId;
  if (!card.engine || runId === null || theirs?.waitingFor === undefined) return false;
  // A request's id begins with its run's (`cardId` in the engine client).
  const open = theirs.openRequests ?? [theirs.asking?.requestId ?? ""];
  if (!open.some((id) => id.startsWith(`${runId}:`))) return false;
  const last = transcript?.runs
    .flatMap((run) => run.steps)
    .findLast((step) => step.messaged?.turnId === runId);
  return last === undefined || last.id === card.stepId;
}

export const needsApproval = (bot: string) => `${bot} needs your approval.`;

/**
 * An approval answered only in its own task: what became of an email, also one Gmail didn't confirm,
 * shows only there, and access to a Mac is allowed "for this task", which here would name another.
 */
export const answeredThere = (card: ApprovalCard): boolean =>
  card.action?.mail !== undefined ||
  card.action?.computer !== undefined ||
  card.action?.macBlocked !== undefined;

/**
 * What such an approval says here: an email someone else has to send says who can, as its card does,
 * and that this person can still decline it there when they may.
 */
export function thereLine(card: ApprovalCard, bot: Bot, connection: ConnectionState): string {
  const mail = card.action?.mail;
  const machine = engineMachine(connection);
  if (!mail)
    return takesAnswer(card)
      ? needsApproval(bot.name)
      : whoAllows(card, allowedOn(connection) ?? machineName(connection));
  if (maySend(connection.scopes, card)) return needsApproval(bot.name);
  const shown = mailShown(card, mail);
  const { line } = mailWords(shown, mail, bot.name, false, machine, card);
  return shown === "waiting" && mayDecline(card, false, connection.canApprove)
    ? `${line} You can still choose Don't send in ${bot.name}.`
    : line;
}

/** What a card says of a task the list here doesn't hold, which it can't open. */
export const NOT_LISTED_LINE =
  "This task is not in the task list here, so it can't be opened from this card.";

// "Message from <bot>" ------------------------------------------------------------------

/** What the received row says in the place of "Message from <bot>" for a routine's message. */
export const ROUTINE = "Routine";

/**
 * A routine's message on the engine (`sender` `check-in`), as the received row reads a message:
 * its own words, from no other session or bot.
 */
export function routineMessage(item: TranscriptItem): InterSessionMessage {
  return {
    itemId: item.id,
    text: item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n"),
    sourceSessionKey: null,
    sourceTool: null,
    senderLabel: null,
    senderAgentId: null,
    timestamp: item.timestamp,
  };
}

/** The receiving card's states: the recipient's own run. */
export type ReceivedState =
  | "queued"
  | "working"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped"
  | "unknown";

/** [mark, word, tone] for each receiving state. */
export const RECEIVED_STATES: Record<
  ReceivedState,
  [string, string, "accent" | "warn" | "danger" | null]
> = {
  queued: ["queued", "Queued", null],
  working: ["working", "Working", "accent"],
  waiting: ["waiting", "Waiting for you", "warn"],
  completed: ["check", "Completed", null],
  failed: ["failed", "Failed", "danger"],
  stopped: ["stopped", "Stopped", null],
  unknown: ["queued", "Unknown", null],
};

/**
 * The line a message from another bot folds to: the state word (live work reads "Last seen" while
 * the connection is lost) and whether this run is in flight, waiting its turn or working. It moves
 * only while in flight and connected.
 */
export function receivedLine(
  state: ReceivedState,
  lost: boolean,
): { word: string; inFlight: boolean; live: boolean } {
  const [, word] = RECEIVED_STATES[state];
  const inFlight = state === "queued" || state === "working";
  return {
    word: lost && state === "working" ? "Last seen working" : word,
    inFlight,
    live: inFlight && !lost,
  };
}

export function receivedState(run: Run | undefined): ReceivedState {
  if (!run) return "unknown";
  if (
    !run.outcomeKnown &&
    (run.state === "completed" ||
      run.state === "failed" ||
      run.state === "stopped" ||
      run.state === "cancelled")
  ) {
    return "unknown";
  }
  switch (run.state) {
    // Behind a turn still running: its own has not started.
    case "queued":
      return "queued";
    case "running":
    case "stopping":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
    case "cancelled":
      return "stopped";
  }
}

/** Who sent a message from another session: the bot its sender names, or its session's. */
export function senderOf(
  message: InterSessionMessage,
  bots: Bot[],
): { id: string | null; name: string } {
  const id = message.senderAgentId ?? agentOfKey(message.sourceSessionKey);
  return { id, name: nameOf(bots, id, message.senderLabel ?? "another bot") };
}

/** The request a waiting receiving card's run waits on, approval or question, if it is listed. */
export function receivedPending(
  state: ReceivedState,
  run: Run | undefined,
  approvals: ApprovalCard[],
  questions: QuestionCard[],
): { id: string; kind: "approval" | "question" } | null {
  if (state !== "waiting") return null;
  const pending = [...approvals, ...questions].find(
    (card) => card.runId === run?.id && card.status === "pending",
  );
  return pending ? { id: pending.id, kind: "kind" in pending ? "approval" : "question" } : null;
}

/** What the open receiving card says of its run, in every state but Queued and Working. */
export function receivedNote(
  state: ReceivedState,
  /** The recipient's own name. */
  me: string,
  pending: "approval" | "question" | null,
  run: Pick<Run, "error"> | undefined,
  /** Whom the run waits for (`runWaits`). */
  waits?: string,
): string {
  switch (state) {
    case "waiting": {
      const another = waitsForAnother(me, waits);
      if (another !== undefined) return `${another}.`;
      return pending === "approval"
        ? `${me} needs your approval below.`
        : `${me} asked you a question below.`;
    }
    case "completed":
      return "This run has finished.";
    case "failed":
      return `This run failed${run?.error?.message ? `: ${run.error.message}` : "."}`;
    case "stopped":
      return "This run was stopped before it replied.";
    default:
      return "How this run ended is not known.";
  }
}

/** What the open card says of a brief routine's run that posted none, with why the last try was refused. */
export function noBriefNote(run: Run): string {
  const refused = run.steps.findLast(
    (step) => step.engineTool === "publish_brief" && step.status === "failed",
  );
  const why = refused && lineOf(callFromStep(refused, run)).detail;
  return `This run finished without posting a brief.${why ? ` ${why}` : ""}`;
}

/**
 * Raw for a message from another session. The engine keeps the message's text
 * and where it came from, not the history row itself, so Raw says so and shows
 * the identifiers it does keep, and the `text` to the letter where it is given; it invents no record.
 */
export function incomingRaw(
  message: InterSessionMessage,
  run: Run | undefined,
  text: string | null = null,
): RawContent {
  return {
    state: "loaded",
    notes: [
      "This app does not keep the history row this message came from: only its text and the identifiers below.",
    ],
    ...(text === null ? {} : { events: [["Message", text]] }),
    ids: [
      { label: "Message", value: message.itemId },
      ...(message.sourceSessionKey
        ? [{ label: "Sender session", value: message.sourceSessionKey }]
        : []),
      ...(message.sourceTool ? [{ label: "Sent with", value: message.sourceTool }] : []),
      ...(run ? [{ label: "Run", value: run.id }] : []),
    ],
  };
}

/**
 * Whether a card may send this command on this connection. Deciding on an
 * approval needs approval access, answering a question needs question
 * access; checked where the command is sent, whatever control asked for it.
 */
export function mayDispatch(
  command: { type: string },
  connection: { canApprove: boolean; canAnswer: boolean },
): boolean {
  switch (command.type) {
    case "resolveApproval":
      return connection.canApprove;
    case "answerQuestion":
    case "dismissQuestion":
      return connection.canAnswer;
    default:
      return true;
  }
}
