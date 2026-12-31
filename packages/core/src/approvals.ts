// Approvals: exec, plugin and the generic kind (capability map row 8, schema
// `ApprovalSnapshot`, `ExecApprovalResolveParams`, `ApprovalResolveParams`).
// An approval that names its tool call is that step's own waiting status; one
// that names no step is its own card. Everything here needs `operator.approvals`.

import { digestKey, digestOf, enforce } from "./bounds.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import {
  findRun,
  withRecords,
  isOpenStep,
  isTerminal,
  type Run,
  type RunState,
  type Step,
  type TaskActivity,
} from "./runs.ts";
export { withRecords } from "./runs.ts";
import { APPROVAL, MAX_SENT_DECISIONS } from "./state-bounds.ts";
import type { AllowedAction, MessageFile, ReadScope } from "./types.ts";
import { cutEnd, cutMiddle, shortAddress, webAddress } from "./web-address.ts";

export type ApprovalKind = "exec" | "plugin" | "system-agent";
/**
 * `allow-run` is offered on the engine's card for its Mac alone, beside `allow-once`, which there
 * lasts for the task.
 */
export type ApprovalDecision = "allow-run" | "allow-once" | "allow-always" | "deny";
export type ApprovalStatus =
  | "pending"
  | "allowed"
  | "denied"
  | "expired"
  /** Cancelled by the gateway, for example because the run was aborted or the gateway restarted. */
  | "cancelled"
  /** No longer listed by the gateway after a reload; this client did not see how it ended. */
  | "closed";

/** What an exec approval will run, exactly as the gateway described it. */
export type ExecApprovalDetail = {
  command: string | null;
  commandArgv: string[] | null;
  cwd: string | null;
  host: string | null;
  nodeId: string | null;
  security: string | null;
  ask: string | null;
  resolvedPath: string | null;
  warningText: string | null;
  /** `commandAnalysis` as sent; its shape is not documented in the map. */
  commandAnalysis: unknown;
  /**
   * Where it runs. A command on a node is governed by that node's rules, not
   * the gateway's, and a saved rule there does not bypass an "always ask" host.
   */
  runsOn: "gateway" | "node";
  /** A node's run plan (`systemRunPlan`), as sent. */
  systemRunPlan: unknown;
};

export type PluginApprovalDetail = {
  title: string | null;
  description: string | null;
  detail: string | null;
  /** The engine kept only the first part of the detail: the call's text is longer. */
  detailCut?: true;
  /** On the engine, the files a yes would send, by name and size. */
  files?: MessageFile[];
  /** A schedule approval: this chat or a new task each run. */
  routineTarget?: "one-task" | "new-task";
  /**
   * On the engine, the card is for a message to another bot. `chat`: how much of the conversation it
   * is sent from goes with it, `part` when not all of it does; none of it without.
   */
  toBot?: { chat?: { messages: number; part?: true } };
  severity: string | null;
  pluginId: string | null;
  toolName: string | null;
};

export type SystemAgentApprovalDetail = {
  title: string | null;
  description: string | null;
  /** The change described as a command, as the request sends it. */
  command: string | null;
  proposalHash: string | null;
};

/** Who settled an approval, as a terminal `ApprovalSnapshot` names it. No display label is invented. */
export type ApprovalResolver = {
  kind: "device" | "channel" | "runtime" | "system";
  id: string | null;
};

/**
 * An email a bot asks to send, exactly as it would go, and what became of it, as the engine
 * recorded both (`send_gmail`). "Sent" is the engine's word only once Gmail confirmed it.
 */
export type ApprovalMail = {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  /** Names this exact email: Send carries it, and the engine sends nothing else. */
  digest: string;
  state:
    | "waiting"
    | "sending"
    | "sent"
    | "not-sent"
    | "unconfirmed"
    | "voided"
    | "declined"
    | "refused";
  sentAt?: number;
  /**
   * The files that go with it, in order, each by its whole name and its size. One with an id opens
   * as a file a bot handed over does: while the email waits or goes, and once it was sent or may
   * have been. Once it ended any other way the engine keeps no copy, and each is its name and size.
   */
  files?: MessageFile[];
  /** With `refused`: its account needs to sign in again. */
  signInEnded?: true;
};

/** A draft a bot asks to save in Gmail, exactly as it would be saved (`save_gmail_draft`). */
export type ApprovalDraft = {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
};

/** What an engine approval asks to do, as the engine recorded it from the agent's call. */
export type ApprovalAction = {
  readScope?: ReadScope | "once";
  externalDisk?: true;
  computer?: "consent" | "accessibility" | "recording";
  /** With `consent`: the bot may only look at the Mac, and so may what is allowed here. */
  macLevel?: "view";
  /**
   * A bot that may only look at its Mac asks to control it. `given` once the engine's record says
   * it may: an answer alone doesn't.
   */
  macControl?: "asked" | "given";
  /** Why the bot couldn't start using its Mac. Its `allow-once` looks once more and allows nothing. */
  macBlocked?:
    | "locked"
    | "display"
    | "absent"
    | "old"
    | "copies"
    | "outside"
    | "unopened"
    | "unknown";
  mail?: ApprovalMail;
  installClawtrate?: true;
  macAccess?: "checking" | "granted";
  reinstallFor?: string;
  kind: "command" | "file_change" | "tool" | "access";
  command?: string;
  paths?: string[];
  tool?: string;
  /** The server when the agent supplies it separately from the tool. */
  server?: string;
  /** Why it asks: the agent's own words (`botReason`), or the engine's. */
  reason?: string;
  /** The reason is the bot's own account of the call, which may not be all that the call does. */
  botReason?: true;
  /** The bot's folder, which its command starts in: its path where the command names it, else ".". */
  folder?: string;
  /**
   * The one file a tool reads, or with `search` the one folder or file it searches: its name, and
   * the folder it is in. `asGiven` when the path in the request's own words is that place's own.
   * None where the engine doesn't say.
   */
  place?: { name: string; folder: string; search?: true; asGiven?: true };
  /** It can be answered with "Always allow": the engine keeps this one exact action for the bot. */
  exact?: true;
  /** Answered with "Always allow" on another computer than the engine's own: that one's id. */
  on?: string;
  /** Allowed, it closes the person's connected accounts, which the bot could use, for its chat. */
  closesAccounts?: true;
};

/** A tool by its own name, as a person reads it: "Skill", "mail's send", "mail". */
export function toolWords(tool: string): string {
  if (!tool.startsWith("mcp__")) return tool;
  const rest = tool.slice("mcp__".length);
  const at = rest.indexOf("__");
  if (at === -1) return rest;
  return `${rest.slice(0, at)}'s ${rest.slice(at + 2).replaceAll("_", " ")}`;
}

/** The built-in tools a person knows by what they do, not by the agent program's name for them. */
const KNOWN_TOOLS: Readonly<Record<string, ToolUse>> = {
  WebSearch: { once: "search the web", always: "search the web", does: "searches the web" },
  WebFetch: { once: "open a web page", always: "open web pages", does: "opens web pages" },
  Agent: { once: "start a helper", always: "start helpers", does: "starts helpers" },
  // The same tool, by the name it had before.
  Task: { once: "start a helper", always: "start helpers", does: "starts helpers" },
};
type ToolUse = { once: string; always: string; does: string };

/**
 * What using a tool is, in plain words: one use of it ("open a web page"), every use ("open web
 * pages"), and what a bot does with it ("opens web pages"). Any other is "use Skill".
 */
export function toolUse(tool: string): ToolUse {
  const use = `use ${toolWords(tool)}`;
  return Object.hasOwn(KNOWN_TOOLS, tool)
    ? KNOWN_TOOLS[tool]!
    : { once: use, always: use, does: `uses ${toolWords(tool)}` };
}

/** With its first letter a capital, to start a line. */
const started = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/** The action as the bot's list keeps it once it is allowed for good, or null when it can't be. */
export function allowedActionOf(action: ApprovalAction | undefined): AllowedAction | null {
  const scope = action?.readScope;
  if (action?.kind === "tool" && action.tool === "Read" && scope && scope !== "once")
    return { ...scope, ...(action.on !== undefined && { on: action.on }) };
  if (action?.exact !== true || action.tool?.startsWith("mcp__")) return null;
  const [path] = action.paths ?? [];
  const on = action.on !== undefined && { on: action.on };
  if (action.kind === "command" && action.command)
    return { kind: "command", command: action.command, ...on };
  if (action.kind === "file_change" && action.paths?.length === 1 && path)
    return { kind: "file_change", path, ...on };
  if (action.kind === "tool" && action.tool) return { kind: "tool", tool: action.tool, ...on };
  return null;
}

/**
 * A character that would not show, or would change how the text around it reads: a control, format
 * or ignorable character, a direction mark or override among them, a line or paragraph separator,
 * or the blank braille pattern. A line break and a tab are not among them, nor are the signs
 * Arabic, Syriac and Kaithi put around a number, which are format characters that show.
 */
const HIDDEN =
  "(?![\\n\\t\\u0600-\\u0605\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u{110bd}\\u{110cd}])" +
  "[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]";
/** The flags of England, Scotland and Wales: a black flag, then its place in tag characters. */
const FLAG =
  "\\u{1f3f4}\\u{e0067}\\u{e0062}(?:\\u{e0065}\\u{e006e}\\u{e0067}|" +
  "\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}";
/** An emoji, in its color form or a skin tone, joined to the emoji after it. */
const JOINED_EMOJI =
  "\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?\\u200d(?=\\p{Extended_Pictographic})";
/**
 * A character and the selector that picks its form: text or emoji for one that has both, and a
 * written form in Mongolian, Han, Myanmar, Phags-pa and Manichaean.
 */
const SELECTED =
  "\\p{Emoji}[\\ufe0e\\ufe0f]|\\p{Script=Mongolian}[\\u180b-\\u180d\\u180f]|" +
  "\\p{Script=Han}[\\ufe00-\\ufe02\\u{e0100}-\\u{e01ef}]|" +
  "[\\p{Script=Myanmar}\\p{Script=Phags_Pa}\\p{Script=Manichaean}]\\ufe00";
/** The scripts whose letters take a different form joined to, or kept apart from, the next. */
const JOINING_SCRIPTS = [
  ...["Arabic", "Syriac", "Mandaic", "Nko", "Mongolian", "Phags_Pa", "Adlam", "Hanifi_Rohingya"],
  ...["Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada"],
  ...["Malayalam", "Sinhala", "Khmer", "Myanmar", "Balinese", "Javanese", "Chakma"],
];
/** A letter of one of those scripts, or a mark on it, and one joiner. */
const JOINED_LETTER = `(?=[\\p{L}\\p{M}])[${JOINING_SCRIPTS.map(
  (script) => `\\p{Script_Extensions=${script}}`,
).join("")}][\\u200c\\u200d]`;

/**
 * What stays as it is, in the first group, or else one hidden character: a Windows line end, one of
 * the flags, and a selector or a joiner right after a character that takes it stay.
 */
const SHOWN_OR_HIDDEN = new RegExp(
  `(\\r\\n|${FLAG}|(?!${HIDDEN})(?:${JOINED_EMOJI}|${SELECTED}|${JOINED_LETTER}))|${HIDDEN}`,
  "gu",
);

/**
 * Text from a bot exactly as it will be sent, with each character that would not show written as
 * its code in its place, such as "[U+202E]": nothing in it hides, or reorders, the rest.
 */
export function shownExactly(text: string): string {
  return text.replace(SHOWN_OR_HIDDEN, (found, shown?: string) => shown ?? codeOf(found));
}

/**
 * A file's or a skill's name as a sentence says it: what would not show as its code, and in quotes
 * where it begins or ends with a space, so that no two names read the same.
 */
export function nameInWords(name: string): string {
  const shown = shownExactly(name);
  return /^\s|\s$/u.test(shown) ? `\u201c${shown}\u201d` : shown;
}

/** The code `shownExactly` writes for the first character in `text` that would not show; none. */
export function firstUnseen(text: string): string | undefined {
  for (const [found, shown] of text.matchAll(SHOWN_OR_HIDDEN)) {
    if (shown === undefined) return codeOf(found);
  }
  return undefined;
}

const codeOf = (char: string): string =>
  `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;

/**
 * The lines of the engine's own card, to its owner or for one of its settings: what is asked, then
 * what a yes does. None for any other request, and for one that says it in one line.
 */
export function ownersLines(
  { ownerOnly, byOwner, setting }: { ownerOnly?: true; byOwner?: true; setting?: string },
  prompt: string,
): string[] {
  const lines = prompt.split("\n");
  return byOwner || ((ownerOnly || setting !== undefined) && lines.length > 1) ? lines : [];
}

/** The last part of a path: "notes.md". */
export const fileName = (path: string): string => path.split(/[\\/]/u).pop() || path;

/**
 * A request's own words without the agent program's name for its tool, where the plain words say
 * what the tool does: "https://example.com", not "WebFetch: https://example.com". Any other
 * request's stay as they are.
 */
function askedOf(tool: string | undefined, prompt: string): string {
  if (tool === undefined || !Object.hasOwn(KNOWN_TOOLS, tool)) return prompt;
  if (prompt === tool) return started(toolUse(tool).once);
  return prompt.startsWith(`${tool}: `) ? prompt.slice(tool.length + 2) : prompt;
}

/** What a request to open a web page, or to search the web, is for: it stands on the card's face. */
export type WebAsk = {
  /** The site the address leads to, its port with it; none for a search or what can't be read as one. */
  site: string | null;
  /** The whole address, or the search's words, with what would not show as its code. */
  whole: string;
  /** The same on one line, a long one with its middle cut: never in a site's name. */
  short(max: number): string;
};

/** Characters of an address or a search on the card's face; Details has all of it. */
export const WEB_ASK_CHARS = 160;

/** The words for "Always allow" where the title names one site: it allows every one. */
export const ALWAYS_ANY_SITE = "Always allow any site";

/** Connected tools on approval cards. Codex supplies two names. Claude Code supplies one
 * identifier, so only read it as two names when there is just one possible boundary. */
export function connectedTool(action: ApprovalAction | undefined) {
  if (action?.kind !== "tool" || !action.tool) return null;
  // Quote unusual names and show spaces, non-ASCII characters and literal opening brackets
  // as codes, so even a typed "[U+0430]" differs from the letter it describes.
  const plain = (name: string) => /^[a-zA-Z0-9_.-]+$/u.test(name);
  const spelling = (name: string) =>
    plain(name) ? name : JSON.stringify(name).replace(/[^!-~]|\[/gu, codeOf);
  let { server, tool } = action;
  if (server === undefined) {
    if (!tool.startsWith("mcp__")) return null;
    const rest = tool.slice(5);
    const at = rest.indexOf("__");
    if (at < 0) return null;
    if (at === 0 || at !== rest.lastIndexOf("__") || at + 2 === rest.length)
      return { words: shownExactly(tool), original: plain(tool) ? undefined : spelling(tool) };
    server = rest.slice(0, at);
    tool = rest.slice(at + 2);
  }
  const readable = /^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)+$/u.test(tool)
    ? tool.replaceAll("_", " ")
    : tool;
  const words = `${nameInWords(server)}: ${nameInWords(readable)}`;
  const original =
    readable === tool && plain(server) && plain(tool)
      ? undefined
      : action.server === undefined
        ? spelling(action.tool)
        : `${spelling(server)}: ${spelling(tool)}`;
  return { words, original };
}

/** What a web request asks for, or null for any other request and for one in other words. */
export function webAsk(action: ApprovalAction | undefined, prompt: string): WebAsk | null {
  if (action?.kind !== "tool" || action.server !== undefined) return null;
  const { tool } = action;
  if ((tool !== "WebFetch" && tool !== "WebSearch") || !prompt.startsWith(`${tool}: `)) return null;
  const asked = askedOf(tool, prompt);
  const address = tool === "WebFetch" ? webAddress(asked) : null;
  if (address === null) {
    const whole = shownExactly(asked);
    return { site: null, whole, short: (max) => cutMiddle(oneLine(whole), max) };
  }
  const shown = { ...address, after: shownExactly(address.after) };
  return {
    site: address.site,
    whole: `${shown.before}${shown.site}${shown.after}`,
    short: (max) => shortAddress({ ...shown, after: oneLine(shown.after) }, max),
  };
}

/** Lines of a command on the face of a card that waits; Details has all of it. */
export const COMMAND_ASK_LINES = 3;
/** The most characters of a command there: more than its lines hold at any width. */
const COMMAND_ASK_CHARS = 480;

/**
 * The start of a command for the card's face, from its first line that isn't blank: its own lines as
 * they are, and "…" where it is cut. `shown` is the text Details shows.
 */
export function commandStart(shown: string): string {
  const lines = shown.trim().split(/\r?\n/u);
  const start = lines.slice(0, COMMAND_ASK_LINES).join("\n");
  const cut = cutEnd(start, COMMAND_ASK_CHARS);
  return cut === start && lines.length > COMMAND_ASK_LINES ? `${start}…` : cut;
}

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * An engine approval in plain words, and the call itself under them: the command, the files one a
 * line, or, where the action holds neither, the request's own words (`prompt`). A request to open a
 * web page names the site it leads to.
 */
export function approvalHeadline(
  action: ApprovalAction,
  prompt: string,
): { words: string; call: string } {
  switch (action.kind) {
    case "command":
      return { words: "Run a command", call: action.command ?? prompt };
    case "file_change": {
      const paths = action.paths ?? [];
      const words =
        paths.length === 0
          ? "Change files"
          : paths.length === 1
            ? `Change ${fileName(paths[0]!)}`
            : `Change ${paths.length} files`;
      return { words, call: paths.length === 0 ? prompt : paths.join("\n") };
    }
    case "tool": {
      const connected = connectedTool(action);
      if (connected) {
        const { words, original } = connected;
        return {
          words: `Use ${words}`,
          call: original && original !== prompt ? `${prompt}\n${original}` : prompt,
        };
      }
      const web = webAsk(action, prompt);
      if (web?.site) return { words: `Open ${web.site}`, call: web.whole };
      return {
        words: action.tool ? started(toolUse(action.tool).once) : "Use a tool",
        call: web?.whole ?? askedOf(action.tool, prompt),
      };
    }
    case "access":
      return action.mail
        ? { words: "Send an email", call: prompt }
        : { words: "Get more access", call: prompt };
  }
}

export type ApprovalCard = {
  id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  decision: ApprovalDecision | null;
  /** The gateway's terminal reason (`user`, `timeout`, `no-route`, `run-aborted`, …), or this client's. */
  reason: string | null;
  sessionKey: string | null;
  agentId: string | null;
  runId: string | null;
  toolCallId: string | null;
  /** The step this approval belongs to, once that step is known. Null for a card of its own. */
  stepId: string | null;
  /** Still pending although its run has ended: it outlived the run, and allowing it may still act. */
  runEnded: boolean;
  createdAt: number | null;
  expiresAt: number | null;
  resolvedAt: number | null;
  /** The human-readable label the legacy resolved event carries (`resolvedBy`), as sent. */
  resolvedBy: string | null;
  /** The typed resolver of a terminal `ApprovalSnapshot` (`resolver.kind`, `resolver.id`). */
  resolver: ApprovalResolver | null;
  /**
   * The terminal status is this client's inference, not the gateway's word:
   * the expiry time passed, or a reload no longer listed it. A later outcome
   * from the gateway replaces it.
   */
  inferred: boolean;
  /**
   * The gateway said the approval is settled but not how: a legacy exec or
   * plugin resolution reads `deny` whether a reviewer denied it or the gateway
   * cancelled it when its run was stopped. It shows as `closed` until the
   * approval's own snapshot (`approval.get`) says how it ended.
   */
  outcomeUnknown: boolean;
  /**
   * For a system-agent change that was allowed: whether the gateway then
   * applied it (`applicationStatus`, `applied` or `not-applied`), kept apart
   * from the permission outcome.
   */
  applicationStatus: string | null;
  /**
   * The decisions the request offers, and nothing it did not: a standing allow
   * appears only when offered. Always contains `deny`.
   */
  allowedDecisions: ApprovalDecision[];
  /** Decisions the request says are not available (`unavailableDecisions`), as sent. */
  unavailableDecisions: ApprovalDecision[];
  /**
   * The task whose run started the one that asked, when the asking session is a
   * helper or a bot messaged by another (`spawnedBy` on its events).
   */
  parentSessionKey: string | null;
  /**
   * How the asking session relates to the task showing the approval: a helper
   * it spawned (`spawnedBy`), or a bot one of its `sessions_send` calls
   * messaged (the result named the recipient's run or session). Null when the
   * approval is the task's own.
   */
  relation: "helper" | "messaged" | null;
  exec: ExecApprovalDetail | null;
  plugin: PluginApprovalDetail | null;
  /** On the engine, what the approval asks to do, when its agent's call showed it. */
  action?: ApprovalAction;
  /** On the engine, the draft a yes saves, when that is what is asked. It has no `action`. */
  draft?: ApprovalDraft;
  /** With `draft`: the bot's access to save it ended first, which closed this unanswered. */
  accessEnded?: true;
  /** On the engine, only a connection that holds `owner` may allow it; any other may only decline. */
  ownerOnly?: true;
  /** On the engine, the person's connected accounts were closed for its chat while it was open. */
  accountsClosed?: true;
  /**
   * On the engine, only its owner may allow it, by their own app or a device they marked as theirs;
   * `you` says whether this connection may.
   */
  byOwner?: true;
  /**
   * On the engine, for an email from an account that isn't this person's, once it no longer waits:
   * what became of it. The email itself is sent only to its person (`action.mail`).
   */
  mailState?: "sending" | "sent" | "not-sent" | "unconfirmed";
  /** On the engine, it was asked because the bot asks about this tool before each use. */
  ruleAsked?: true;
  /** On the engine, the bot asks to change this setting of Clawtrate's own, in the engine's words. */
  setting?: string;
  /** On a card for the owner or for a setting, what its no is called: "Not now", "Don't allow". */
  declineLabel?: string;
  /** On the card of a message to T3 Code: whether a yes sends it or starts a thread with it. */
  t3Code?: "send" | "start";
  /**
   * On the engine, the bot asks to turn its own Ask before changes off: only a connection that may
   * change bots may allow it. `changed` once a change to that setting made elsewhere closed it.
   */
  stopAsking?: "asked" | "changed";
  /**
   * On the engine, whether it takes a yes and a no from this connection, on an open email and an
   * open card for the owner alone always, and on another request with a team. None from an engine
   * that doesn't say. `team` where several people use the engine, so it may wait for someone else.
   */
  you?: { answer: boolean; decline: boolean; team?: true };
  /**
   * With `you.answer` false, who can say yes, the owner first (`you`, when this device is theirs).
   * None when the engine can't say whether that is the person here.
   */
  canAnswer?: { name?: string; owner?: true; you?: true }[];
  systemAgent: SystemAgentApprovalDetail | null;
  /** The approval's `scope` (message send, payment, external post, standing grant), as sent. */
  scope: unknown;
  /**
   * A digest of the whole text the reviewer decides on (exec: command, argv
   * and directory; plugin: title, description and detail; system-agent:
   * title, description and command), taken before anything was cut to its
   * bound. When any of that text was cut (`cut`), the card can only be
   * denied until the full text has been read (`readApprovalText`) and the
   * allow names this digest.
   */
  decisionDigest: string;
  /**
   * What the reviewer is asked to allow was cut to its bound when this card
   * was admitted. Set once, at admission, apart from the diagnostic `cut`
   * list (whose entries later cuts can displace); nothing clears it. While it
   * is set only deny is accepted, unless the viewer deciding has read the
   * whole text (`readApprovalText`) and names its digest.
   */
  decisionCut: boolean;
  /** Paths of fields cut to their bound, for diagnosis; never the safety fact. */
  cut?: string[];
  /** A resolution from this client is on its way, or the last one failed. */
  submitting: boolean;
  /** The latest decision on its way while `submitting`; a Deny may still follow an allow. */
  submittingDecision: ApprovalDecision | null;
  /**
   * The number of the latest attempt for this approval. Every decision sent
   * and every read-back sent takes the next number; a response settles only
   * the attempt it belongs to.
   */
  attempt: number;
  /** Decisions on their way, by attempt: at most an allow and a Deny that followed it. */
  inFlight: DecisionAttempt[];
  /**
   * The attempt number current when the latest unknown outcome was
   * established. Only a read-back numbered above it, answered before any newer
   * attempt began, can clear it. Null when no outcome is unknown.
   */
  unknownAt: number | null;
  /** A Deny is among the decisions whose outcome is unknown: no Deny is sent again until read back. */
  unknownDeny: boolean;
  /** The attempt number of the latest read-back still on its way, or null. */
  readingAt: number | null;
  /** The decisions this client sent, newest last, as sent. */
  sent: SentRequest[];
  /** The records the gateway sent that settled it, by source; empty while pending or when none arrived. */
  settledBy: SettlingRecord[];
  error: string | null;
  /**
   * What the last failed resolution from this client establishes. `refused`:
   * the gateway answered with an error, so it did not apply that decision;
   * it does not say the request is still open. `unknown`: no answer came
   * after the decision was sent, so it may or may not have been applied, and
   * no allow is accepted until the request's state has been read back
   * (`checkApproval`). Null when nothing failed, or nothing was sent.
   */
  decisionError: "refused" | "unknown" | null;
  /** A read-back after a refused decision found the request still pending. */
  stillOpen: boolean;
  /** The record as received. */
  raw: unknown;
};

/**
 * Whether this connection can see approvals at all. Read-only connections
 * cannot: that is not "none". `partial` means some kinds' lists loaded and
 * others failed (`approvalSources` says which); an incomplete list is not "no
 * approvals".
 */
/** One decision this client sent for an approval, and the attempt number it carries. */
export type DecisionAttempt = { attempt: number; decision: ApprovalDecision };

/**
 * A record the gateway sent that settled a request, as it sent it, and where
 * it came from: the event's name, or the method whose reply it is.
 */
export type SettlingRecord = { via: string; record: unknown };
/** A request this client sent to settle a request: its method and its parameters, as sent. */
export type SentRequest = { method: string; params: unknown };

export type ApprovalAccess = "unavailable" | "loading" | "ready" | "partial" | "error";
export type ApprovalSourceAccess = "unavailable" | "loading" | "ready" | "error";

const DECISIONS: readonly ApprovalDecision[] = ["allow-once", "allow-always", "deny"];

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function decision(value: unknown): ApprovalDecision | null {
  return DECISIONS.includes(value as ApprovalDecision) ? (value as ApprovalDecision) : null;
}

function decisionList(value: unknown): ApprovalDecision[] {
  return (Array.isArray(value) ? value : [])
    .map(decision)
    .filter((d): d is ApprovalDecision => d !== null);
}

/**
 * What the gateway offers by default when a request lists no decisions, per
 * kind. Exec requests always list theirs; without one, allow once is the safe
 * reading. A plugin request without a list gets the plugin default of allow
 * once, allow always and deny (`resolvePluginApprovalRequestAllowedDecisions`
 * in OpenClaw 2026.10.6). System-agent changes offer allow once and deny.
 */
const DEFAULT_DECISIONS: Record<ApprovalKind, readonly ApprovalDecision[]> = {
  exec: ["allow-once"],
  plugin: ["allow-once", "allow-always", "deny"],
  "system-agent": ["allow-once", "deny"],
};

/**
 * The offered decisions, in a fixed order: the listed ones; without a list,
 * the kind's default less anything marked unavailable. Deny is always possible.
 */
function decisions(
  kind: ApprovalKind,
  allowed: unknown,
  unavailable: unknown = undefined,
): ApprovalDecision[] {
  const listed = decisionList(allowed);
  const offered = new Set<ApprovalDecision>(
    Array.isArray(allowed) && listed.length > 0 ? listed : DEFAULT_DECISIONS[kind],
  );
  for (const each of decisionList(unavailable)) if (each !== "deny") offered.delete(each);
  offered.add("deny");
  return DECISIONS.filter((each) => offered.has(each));
}

function blank(id: string, kind: ApprovalKind, raw: unknown): ApprovalCard {
  return {
    id,
    kind,
    status: "pending",
    decision: null,
    reason: null,
    sessionKey: null,
    agentId: null,
    runId: null,
    toolCallId: null,
    stepId: null,
    runEnded: false,
    createdAt: null,
    expiresAt: null,
    resolvedAt: null,
    resolvedBy: null,
    resolver: null,
    inferred: false,
    outcomeUnknown: false,
    applicationStatus: null,
    allowedDecisions: decisions(kind, undefined),
    unavailableDecisions: [],
    parentSessionKey: null,
    relation: null,
    exec: null,
    plugin: null,
    systemAgent: null,
    scope: null,
    decisionDigest: "",
    decisionCut: false,
    submitting: false,
    submittingDecision: null,
    attempt: 0,
    inFlight: [],
    unknownAt: null,
    unknownDeny: false,
    readingAt: null,
    sent: [],
    settledBy: [],
    error: null,
    decisionError: null,
    stillOpen: false,
    raw,
  };
}

/**
 * An `exec.approval.requested` payload or an `exec.approval.list` item:
 * `{id, request{command, cwd, host, nodeId, security, ask, agentId, sessionKey,
 * runId, toolCallId, allowedDecisions, commandAnalysis, resolvedPath}, createdAtMs, expiresAtMs}`.
 */
export function parseExecApproval(value: unknown): ApprovalCard | null {
  const record = asRecord(value);
  const id = str(record?.id);
  const request = asRecord(record?.request);
  if (!record || !id || !request) return null;
  const argv = Array.isArray(request.commandArgv)
    ? request.commandArgv.filter((part): part is string => typeof part === "string")
    : null;
  return withDecisionDigest({
    ...blank(id, "exec", value),
    sessionKey: str(request.sessionKey),
    agentId: str(request.agentId),
    runId: str(request.runId),
    toolCallId: str(request.toolCallId),
    createdAt: num(record.createdAtMs),
    expiresAt: num(record.expiresAtMs),
    allowedDecisions: decisions("exec", request.allowedDecisions, request.unavailableDecisions),
    unavailableDecisions: decisionList(request.unavailableDecisions),
    scope: request.scope ?? null,
    exec: {
      command: str(request.command),
      commandArgv: argv,
      cwd: str(request.cwd),
      host: str(request.host),
      nodeId: str(request.nodeId),
      security: str(request.security),
      ask: str(request.ask),
      resolvedPath: str(request.resolvedPath),
      warningText: str(request.warningText),
      commandAnalysis: request.commandAnalysis ?? null,
      runsOn: str(request.nodeId) || str(request.host) === "node" ? "node" : "gateway",
      systemRunPlan: request.systemRunPlan ?? null,
    },
  });
}

/**
 * A `plugin.approval.requested` payload or `plugin.approval.list` item. The map
 * saw only exec events live; this reads the same `{id, request, createdAtMs,
 * expiresAtMs}` envelope with the `PluginApprovalRequestParams` fields.
 */
export function parsePluginApproval(value: unknown): ApprovalCard | null {
  const record = asRecord(value);
  const id = str(record?.id);
  const request = asRecord(record?.request);
  if (!record || !id || !request) return null;
  return withDecisionDigest({
    ...blank(id, "plugin", value),
    sessionKey: str(request.sessionKey),
    agentId: str(request.agentId),
    runId: str(request.runId),
    toolCallId: str(request.toolCallId),
    createdAt: num(record.createdAtMs),
    expiresAt: num(record.expiresAtMs),
    // The producer omits the list when the plugin did not set one; the gateway then offers its default.
    allowedDecisions: decisions("plugin", request.allowedDecisions),
    unavailableDecisions: [],
    scope: request.scope ?? null,
    plugin: {
      title: str(request.title),
      description: str(request.description),
      detail: str(request.detail),
      severity: str(request.severity),
      pluginId: str(request.pluginId),
      toolName: str(request.toolName),
    },
  });
}

/** The outcome an `*.approval.resolved` event or a resolve call reports. */
export type ApprovalResolution = {
  id: string;
  status: Exclude<ApprovalStatus, "pending">;
  decision: ApprovalDecision | null;
  reason: string | null;
  resolvedAt: number | null;
  resolvedBy: string | null;
  resolver: ApprovalResolver | null;
  /** A system-agent application result (`applied`, `not-applied`), when the event carries one. */
  applicationStatus: string | null;
  /** False for this client's own inference (local expiry, no longer listed). */
  authoritative: boolean;
  /** The gateway's word that it is settled, without how (a legacy `deny`); exact outcomes replace it. */
  lossy: boolean;
  /** The session the request named (`request.sessionKey`, or a terminal snapshot's `source.sessionKey`). */
  sessionKey: string | null;
  runId: string | null;
  /** The gateway's records of it, as sent, by source; none for this client's own inference. */
  records: SettlingRecord[];
};

/** How much a report establishes: this client's inference, the gateway's lossy word, or its exact outcome. */
function rank(resolution: Pick<ApprovalResolution, "authoritative" | "lossy">): number {
  return !resolution.authoritative ? 0 : resolution.lossy ? 1 : 2;
}

function cardRank(card: ApprovalCard): number {
  return card.status === "pending" ? -1 : card.inferred ? 0 : card.outcomeUnknown ? 1 : 2;
}

// Reducers ---------------------------------------------------------------------------

/** Add or refresh an approval. A generic snapshot fills in fields; it never drops the link fields. */
export function applyApprovalRequested(activity: TaskActivity, card: ApprovalCard): TaskActivity {
  const existing = activity.approvals.find((each) => each.id === card.id);
  if (existing && existing.status !== "pending") return activity;
  const merged: ApprovalCard = existing
    ? {
        ...existing,
        ...card,
        sessionKey: existing.sessionKey ?? card.sessionKey,
        runId: existing.runId ?? card.runId,
        toolCallId: existing.toolCallId ?? card.toolCallId,
        stepId: existing.stepId,
        exec:
          card.exec && existing.exec
            ? { ...card.exec, ...pickSet(existing.exec) }
            : (existing.exec ?? card.exec),
        submitting: existing.submitting,
        submittingDecision: existing.submittingDecision,
        attempt: existing.attempt,
        inFlight: existing.inFlight,
        unknownAt: existing.unknownAt,
        unknownDeny: existing.unknownDeny,
        readingAt: existing.readingAt,
        sent: existing.sent,
        settledBy: existing.settledBy,
        error: existing.error,
        decisionError: existing.decisionError,
        stillOpen: existing.stillOpen,
        raw: existing.kind === card.kind && existing.raw ? existing.raw : card.raw,
        // Fields the earlier card set are kept, so its cut text may be what shows: the flag stays.
        decisionCut: existing.decisionCut || card.decisionCut,
      }
    : card;
  const approvals = existing
    ? activity.approvals.map((each) => (each.id === card.id ? merged : each))
    : [...activity.approvals, merged];
  return normalizeApprovals({ ...activity, approvals });
}

/**
 * The whole text a reviewer decides on, as the request gives it: what an exec
 * approval will run and where, what a plugin approval describes, what change
 * a system-agent approval makes. Read in full by `readApprovalText`.
 */
export function decisionText(card: ApprovalCard): Record<string, string | string[] | null> {
  if (card.exec) {
    return { command: card.exec.command, commandArgv: card.exec.commandArgv, cwd: card.exec.cwd };
  }
  if (card.plugin) {
    return {
      title: card.plugin.title,
      description: card.plugin.description,
      detail: card.plugin.detail,
    };
  }
  if (card.systemAgent) {
    return {
      title: card.systemAgent.title,
      description: card.systemAgent.description,
      command: card.systemAgent.command,
    };
  }
  return {};
}

/**
 * An approval as the host keeps it: within its bound (`APPROVAL`), and with
 * `decisionCut` set when that bound cut what the reviewer decides on. Every
 * card the client keeps, shown or waiting unrouted, is this value; the whole
 * text is never kept beside it.
 */
export function admitApproval(card: ApprovalCard): ApprovalCard {
  const bounded = enforce(APPROVAL, card);
  const cut =
    card.decisionCut ||
    JSON.stringify(decisionText(bounded)) !== JSON.stringify(decisionText(card));
  return cut === bounded.decisionCut ? bounded : { ...bounded, decisionCut: cut };
}

/** A card with the digest of its whole decision text, taken before anything is cut. */
function withDecisionDigest(card: ApprovalCard): ApprovalCard {
  return { ...card, decisionDigest: digestKey(digestOf(JSON.stringify(decisionText(card)))) };
}

/** The fields an earlier, fuller record had set. */
function pickSet<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null)) as Partial<T>;
}

/**
 * Settle an approval. The gateway's word settles a pending card and corrects a
 * closure this client only inferred (local expiry, no longer listed),
 * including its decision, reason and resolver. Once the gateway has settled
 * it, only a later application result is added; nothing reopens it.
 */
export function applyApprovalResolved(
  activity: TaskActivity,
  resolution: ApprovalResolution,
): TaskActivity {
  const existing = activity.approvals.find((each) => each.id === resolution.id);
  if (!existing) return activity;
  let patch: Partial<ApprovalCard> | null = null;
  const settledBy = withRecords(existing.settledBy, resolution.records);
  if (rank(resolution) > cardRank(existing)) {
    patch = {
      status: resolution.status,
      decision: resolution.decision,
      reason: resolution.reason,
      resolvedAt: resolution.resolvedAt,
      resolvedBy: resolution.resolvedBy ?? existing.resolvedBy,
      resolver: resolution.resolver ?? existing.resolver,
      applicationStatus: resolution.applicationStatus ?? existing.applicationStatus,
      inferred: !resolution.authoritative,
      outcomeUnknown: resolution.lossy,
      submitting: false,
      submittingDecision: null,
      inFlight: [],
      unknownAt: null,
      unknownDeny: false,
      readingAt: null,
      settledBy,
      error: null,
      decisionError: null,
      stillOpen: false,
    };
  } else if (
    cardRank(existing) === 2 &&
    rank(resolution) === 2 &&
    ((resolution.applicationStatus !== null &&
      resolution.applicationStatus !== existing.applicationStatus) ||
      (existing.resolver === null && resolution.resolver !== null))
  ) {
    patch = {
      applicationStatus: resolution.applicationStatus ?? existing.applicationStatus,
      resolver: existing.resolver ?? resolution.resolver,
    };
  }
  // A record from another source about a settled request is kept with it.
  if (existing.status !== "pending" && settledBy !== existing.settledBy) {
    patch = { ...patch, settledBy };
  }
  if (!patch) return activity;
  const approvals = activity.approvals.map((each) =>
    each.id === resolution.id ? { ...each, ...patch } : each,
  );
  return normalizeApprovals({ ...activity, approvals });
}

// Decision attempts ----------------------------------------------------------------

/**
 * What this client has on its way, or does not know, about one approval: the
 * part of a card that belongs to the approval rather than to the task showing
 * it. The client keeps it apart from the card for as long as the approval is
 * not settled and anything is outstanding, so it survives the task's release,
 * and every card showing the approval is drawn from it.
 */
export type ApprovalAttempts = Pick<
  ApprovalCard,
  | "attempt"
  | "inFlight"
  | "unknownAt"
  | "unknownDeny"
  | "readingAt"
  | "decisionError"
  | "stillOpen"
  | "submitting"
  | "submittingDecision"
>;

/**
 * Why a decision may not be sent now, or null when it may. At most one
 * decision is on its way, except that a Deny may follow an allow still on its
 * way. No allow leaves while any outcome is unknown, and no Deny leaves again
 * while an earlier Deny's outcome is unknown.
 */
export function decisionRefusal(
  card: ApprovalAttempts & { status?: ApprovalStatus },
  decision: ApprovalDecision,
): string | null {
  if (card.status !== undefined && card.status !== "pending")
    return "That approval is no longer open.";
  if (card.inFlight.length > 0) {
    const denyAfterAllow =
      decision === "deny" && card.inFlight.every((each) => each.decision !== "deny");
    if (!denyAfterAllow) return "An answer to that approval is already on its way.";
  }
  if (decision !== "deny" && card.decisionError === "unknown") {
    return "Whether the last decision was applied is not known yet; check the request again first.";
  }
  if (decision === "deny" && card.unknownDeny) {
    return "Whether the last Deny was applied is not known yet; check the request again first.";
  }
  return null;
}

function patchApproval(
  activity: TaskActivity,
  id: string,
  change: (card: ApprovalCard) => ApprovalCard,
): TaskActivity {
  return {
    ...activity,
    approvals: activity.approvals.map((each) => (each.id === id ? change(each) : each)),
  };
}

/** What is on its way, as the card shows it. */
function withInFlight<T extends ApprovalAttempts>(card: T, inFlight: DecisionAttempt[]): T {
  return {
    ...card,
    inFlight,
    submitting: inFlight.length > 0,
    submittingDecision: inFlight.at(-1)?.decision ?? null,
  };
}

/** Set the error a card shows, and nothing else. */
export function patchError(activity: TaskActivity, id: string, error: string | null): TaskActivity {
  return patchApproval(activity, id, (card) => ({ ...card, error }));
}

/** A decision is sent with attempt number `attempt`. An unknown outcome stays unknown. */
export function startDecision<T extends ApprovalAttempts>(
  card: T,
  decision: ApprovalDecision,
  attempt: number,
): T {
  return {
    ...withInFlight({ ...card, attempt }, [...card.inFlight, { attempt, decision }]),
    decisionError: card.decisionError === "unknown" ? "unknown" : null,
    stillOpen: false,
  };
}

/**
 * A decision's own response. It settles only its attempt: an answer that the
 * decision was refused, that its outcome is unknown, or that it never left.
 * A settled approval only forgets the attempt.
 */
export function finishDecision<T extends ApprovalAttempts & { status?: ApprovalStatus }>(
  card: T,
  attempt: number,
  outcome: "refused" | "unknown" | "not-sent" | "answered",
): T {
  const own = card.inFlight.find((each) => each.attempt === attempt);
  const next = withInFlight(
    card,
    card.inFlight.filter((each) => each.attempt !== attempt),
  );
  if ((card.status !== undefined && card.status !== "pending") || outcome === "answered")
    return next;
  if (outcome === "unknown") {
    return {
      ...next,
      decisionError: "unknown",
      unknownAt: card.attempt,
      unknownDeny: card.unknownDeny || own?.decision === "deny",
      stillOpen: false,
    };
  }
  if (outcome === "refused" && card.decisionError !== "unknown") {
    return { ...next, decisionError: "refused", stillOpen: false };
  }
  // Refused while another outcome is unknown: the unknown one decides what may be sent.
  return next;
}

/** A read-back is sent with attempt number `attempt`. */
export function startReadback<T extends ApprovalAttempts>(card: T, attempt: number): T {
  return { ...card, attempt, readingAt: attempt };
}

/** A read-back's answer arrived, or it failed: it is no longer on its way. */
export function finishReadback<T extends ApprovalAttempts>(card: T, attempt: number): T {
  return card.readingAt === attempt ? { ...card, readingAt: null } : card;
}

/**
 * A read-back answered that the request is still pending. It applies only if
 * no newer attempt began since it was sent; then it clears an unknown outcome
 * established before it was sent, and marks a refusal still open. `stale`
 * says it was dropped.
 */
export function readbackStillPending<T extends ApprovalAttempts & { status?: ApprovalStatus }>(
  card: T,
  attempt: number,
): { card: T; stale: boolean; cleared: boolean } {
  if ((card.status !== undefined && card.status !== "pending") || card.attempt !== attempt) {
    return { card, stale: true, cleared: false };
  }
  if (card.unknownAt !== null && attempt > card.unknownAt) {
    return {
      stale: false,
      cleared: true,
      card: { ...card, decisionError: null, unknownAt: null, unknownDeny: false, stillOpen: false },
    };
  }
  return {
    stale: false,
    cleared: false,
    card: card.decisionError === "refused" ? { ...card, stillOpen: true } : card,
  };
}

// The same, on a task's card, as the fixture and the tests apply them.

/** A decision is sent: it takes the next attempt number. */
export function beginDecision(
  activity: TaskActivity,
  id: string,
  decision: ApprovalDecision,
): { activity: TaskActivity; attempt: number } {
  const card = activity.approvals.find((each) => each.id === id);
  const number = (card?.attempt ?? 0) + 1;
  return {
    attempt: number,
    activity: patchApproval(activity, id, (each) => ({
      ...startDecision(each, decision, number),
      error: null,
    })),
  };
}

/** A decision's own response, with the error the card shows. */
export function endDecision(
  activity: TaskActivity,
  id: string,
  attempt: number,
  outcome: "refused" | "unknown" | "not-sent" | "answered",
  error: string | null,
): TaskActivity {
  return patchApproval(activity, id, (card) => {
    const next = finishDecision(card, attempt, outcome);
    return card.status !== "pending" || outcome === "answered" ? next : { ...next, error };
  });
}

/** A decision left this client: keep what was sent, newest last. */
export function noteSent(activity: TaskActivity, id: string, sent: SentRequest): TaskActivity {
  return patchApproval(activity, id, (card) => ({
    ...card,
    sent: [...card.sent, sent].slice(-MAX_SENT_DECISIONS),
  }));
}

/** A read-back is sent: it takes the next attempt number. */
export function beginReadback(
  activity: TaskActivity,
  id: string,
): { activity: TaskActivity; attempt: number } {
  const card = activity.approvals.find((each) => each.id === id);
  const number = (card?.attempt ?? 0) + 1;
  return {
    attempt: number,
    activity: patchApproval(activity, id, (each) => startReadback(each, number)),
  };
}

/** A read-back's answer arrived, or it failed. */
export function endReadback(activity: TaskActivity, id: string, attempt: number): TaskActivity {
  return patchApproval(activity, id, (each) => finishReadback(each, attempt));
}

/** A read-back answered still pending, on a task's card; a cleared outcome clears its error too. */
export function readbackPending(
  activity: TaskActivity,
  id: string,
  attempt: number,
): { activity: TaskActivity; stale: boolean } {
  const card = activity.approvals.find((each) => each.id === id);
  if (!card) return { activity, stale: true };
  const read = readbackStillPending(card, attempt);
  if (read.stale) return { activity, stale: true };
  return {
    stale: false,
    activity: patchApproval(activity, id, () =>
      read.cleared ? { ...read.card, error: null } : read.card,
    ),
  };
}

/**
 * Keep steps consistent with the approvals. Idempotent: returns the same
 * object when nothing changes.
 *
 * - A pending approval naming a tool call that the task has as a step, while
 *   that step is still running, makes the step `waiting`: the approval is the
 *   step's own waiting status. A resolved approval releases it to `running`;
 *   the tool's result then finishes it.
 * - The run's state is left to the run's own lifecycle events. A pending
 *   approval does not prove its run is blocked: exec can return an
 *   `approval-pending` result and wait for the decision on its own.
 * - An approval is never settled because its run ended. It stays pending until
 *   the gateway resolves it, it expires, or a reload no longer lists it;
 *   `runEnded` says it outlived its run. To withdraw it, deny it.
 */
export function normalizeApprovals(
  activity: TaskActivity,
  /**
   * The state of a run this task does not hold, such as a helper's or a
   * messaged bot's, when the caller follows it. Without it, such an
   * approval's `runEnded` is left as it was.
   */
  otherRun?: (runId: string) => { state: RunState } | undefined,
): TaskActivity {
  if (activity.approvals.length === 0) return activity;
  let runs = activity.runs;
  let changed = false;
  const approvals = activity.approvals.map((approval) => {
    const run = runFor({ ...activity, runs }, approval);
    const stepId = approval.toolCallId ? `tool:${approval.toolCallId}` : null;
    const linked =
      run && stepId && run.steps.some((step) => step.id === stepId) ? stepId : approval.stepId;
    const elsewhere = !run && approval.runId ? otherRun?.(approval.runId) : undefined;
    const runEnded =
      approval.status !== "pending"
        ? false
        : run
          ? run.outcomeKnown && isTerminal(run.state)
          : elsewhere
            ? isTerminal(elsewhere.state)
            : approval.runEnded;
    const next =
      linked !== approval.stepId || runEnded !== approval.runEnded
        ? { ...approval, stepId: linked, runEnded }
        : approval;
    if (next !== approval) changed = true;
    if (run) {
      const updated = syncSteps(run, next);
      if (updated !== run) {
        runs = runs.map((each) => (each.id === run.id ? updated : each));
        changed = true;
      }
    }
    return next;
  });
  return changed ? { ...activity, runs, approvals } : activity;
}

function runFor(activity: TaskActivity, approval: ApprovalCard): Run | undefined {
  if (approval.runId) {
    const run = findRun(activity, approval.runId);
    if (run) return run;
  }
  if (!approval.toolCallId) return undefined;
  const stepId = `tool:${approval.toolCallId}`;
  return activity.runs.find((run) => run.steps.some((step) => step.id === stepId));
}

function syncSteps(run: Run, approval: ApprovalCard): Run {
  const index = approval.stepId ? run.steps.findIndex((step) => step.id === approval.stepId) : -1;
  const step: Step | undefined = index === -1 ? undefined : run.steps[index];
  if (!step) return run;
  let replacement: Step | null = null;
  if (approval.status === "pending" && step.status === "running") {
    replacement = { ...step, status: "waiting", approvalId: approval.id };
  } else if (
    approval.status !== "pending" &&
    step.status === "waiting" &&
    step.approvalId === approval.id
  ) {
    replacement = { ...step, status: "running" };
  } else if (step.approvalId === null && (approval.status !== "pending" || !isOpenStep(step))) {
    // Keep the link, so the step can say which approval it waited on.
    replacement = { ...step, approvalId: approval.id };
  }
  if (!replacement) return run;
  const steps = [...run.steps];
  steps[index] = replacement;
  return { ...run, steps };
}

/** The resolve call for an approval's kind, with its parameters. */
export function resolveRequest(
  approval: ApprovalCard,
  chosen: ApprovalDecision,
  expiresInDays: number | null,
): { method: string; params: RawRecord } {
  const grant =
    chosen === "allow-always" && expiresInDays !== null
      ? { grantExpiresInDays: expiresInDays }
      : {};
  switch (approval.kind) {
    case "exec":
      return {
        method: "exec.approval.resolve",
        params: { id: approval.id, decision: chosen, ...grant },
      };
    case "plugin":
      // `PluginApprovalResolveParams` has no grant duration.
      return { method: "plugin.approval.resolve", params: { id: approval.id, decision: chosen } };
    case "system-agent":
      return {
        method: "approval.resolve",
        params: { id: approval.id, kind: "system-agent", decision: chosen, ...grant },
      };
  }
}
