// Get help with no model (#1649, step 1): checks that need no bot, no account and no provider,
// for the person whose connection or setup just failed. Each check is one fixed sentence, with
// its reason and where its evidence came from behind an information button. What the gateway
// said, the only words here that are not Clawtrate's, goes behind that button too, with anything
// that looks like a credential, a token or a home folder taken out; it is data, never an
// instruction, and never a line. The checks read: the connection as the client holds it, one
// read of the gateway's identity just now, and on desktop the host's own last look at this
// computer (`SetupState`, fixed facts). The one repair, reconnecting on the route already chosen
// and reading again, is the client's (`ClawtrateClient.repairHelp`).

import type { ConnectAttempt, ConnectFailureKind } from "./connect-errors.ts";
import {
  botChecks,
  desktopCheck,
  type BotFacts,
  type DesktopFacts,
  type HelpSubject,
} from "./diagnostics-bot.ts";
import { INSTALL_OPENCLAW_VERSIONS, TESTED_OPENCLAW_VERSION, type SetupState } from "./setup.ts";
import type { Step, StepRaw, StepText } from "./runs.ts";
import type { ConnectionState, Task, Transcript, TranscriptItem } from "./types.ts";

/**
 * The checks, in the order they are shown. The two `local-` ones only where the host looks here;
 * the account to routine ones only when Help was opened from a bot's failure, and `desktop` only
 * from a bot's refused attempt at a computer's screen (`diagnostics-bot.ts`).
 */
export const HELP_CHECK_IDS = [
  "connection",
  "restart",
  "gateway",
  "version",
  "local-service",
  "local-install",
  "account",
  "sign-in",
  "model",
  "attempt",
  "routine",
  "desktop",
] as const;
export type HelpCheckId = (typeof HELP_CHECK_IDS)[number];

/**
 * The app's own repair a check offers, opened for the person and never done by Help: the bot's
 * model menu, its Change account page, the Connect page (the gateway's own sign-in), or reading
 * the bot's accounts again.
 */
export type HelpFix = "model" | "account" | "connect" | "read-again";

/** How a check came out: fine, worth knowing, wrong, still in progress, or not known. */
export type HelpOutcome = "ok" | "note" | "problem" | "waiting" | "unknown";

export type HelpCheck = {
  id: HelpCheckId;
  outcome: HelpOutcome;
  /** One of the check's fixed sentences. */
  line: string;
  /** Why, in fixed words. */
  reason: string;
  /** Where the evidence came from, in fixed words. */
  source: string;
  /** The gateway's own words, scrubbed and cut (`gatewayWords`), or null. Never a line. */
  words: string | null;
  /** The app's repair this check offers, when there is one. */
  fix?: HelpFix;
  /** What could explain it, in fixed words, said apart from the reason: never confirmed. */
  causes?: string;
};

/**
 * The gateway Help was opened about: its identity and the host's target then. Help never reads,
 * or reconnects to, any other.
 */
export type HelpOrigin = { gatewayId: string | null; target: number };

/** The one read a check makes: the gateway's identity, on the connection as it is. */
export type HelpRead =
  /** It answered, naming itself (`gatewayId`, null when it gave no identity). */
  | { kind: "answered"; gatewayId: string | null }
  /** Connected, but no answer within `HELP_READ_MS`, or the connection ended under it. */
  | { kind: "no-answer" }
  /** The gateway refused it; `words` are its own, scrubbed. */
  | { kind: "refused"; words: string | null }
  /** Not connected: nothing was sent. */
  | { kind: "not-sent" };

/**
 * Where a repair ended: the read worked again on the gateway asked about, or not; a gateway
 * answered but Clawtrate can't tell which (`unconfirmed`); or nothing was reconnected because the
 * person disconnected in Settings (`disconnected`, #1738).
 */
export type HelpRepair =
  "restored" | "not-restored" | "other-gateway" | "unconfirmed" | "disconnected";

/** Get help's panel as the host publishes it (`ClawtrateState.help`). */
export type HelpState = {
  status: "checking" | "ready" | "repairing";
  origin: HelpOrigin;
  /** At most `HELP_CHECK_IDS.length`, one per check, in that order. */
  checks: HelpCheck[];
  /** The last repair's outcome, until the next check or repair begins. */
  repair: HelpRepair | null;
  /** When the checks shown were made (epoch ms), or null before the first. */
  checkedAt: number | null;
  /** The bot and failure Help was opened from, or null when opened from the menu. */
  subject: HelpSubject | null;
  /** The failed attempts to connect kept for this gateway, newest first. */
  attempts: ConnectAttempt[];
};

/** How long the check's read may take before the gateway is said not to have answered it. */
export const HELP_READ_MS = 10_000;
/** How long a repair waits for the gateway's greeting on the route already chosen. */
export const HELP_RECONNECT_MS = 15_000;
/** The most of the gateway's own words kept for one check. */
export const MAX_HELP_WORDS_CHARS = 300;
/** The longest of a check's fixed sentences (its line, reason or source), with a version in it. */
export const MAX_HELP_LINE_CHARS = 512;

/** The codes a typed refusal of this device's pairing comes with (the pinned protocol's). */
const APPROVAL_CODES = new Set([
  "PAIRING_REQUIRED",
  "PAIRING_EXPIRED",
  "AUTH_DEVICE_TOKEN_MISMATCH",
  "AUTH_TOKEN_MISMATCH",
  "AUTH_TOKEN_MISSING",
  "DEVICE_IDENTITY_REQUIRED",
]);

/** The versions this build of Clawtrate was checked with: its tested pin and the ones it installs. */
export const CHECKED_OPENCLAW_VERSIONS: readonly string[] = [
  TESTED_OPENCLAW_VERSION,
  ...INSTALL_OPENCLAW_VERSIONS,
];

/** A version as Help may show it: a date version and nothing else. */
export const shownVersion = (value: string | null) =>
  value !== null && /^\d{4}\.\d{1,2}\.\d{1,3}$/.test(value) ? value : null;

/** What the gateway's mask keeps of a stretch it hides: its first and last characters. */
const MASK_KEEPS_START = 6;
const MASK_KEEPS_END = 4;

/**
 * `text` with each of `secrets` replaced by `mark`, whole and as the gateway shortens it. The
 * gateway's redaction keeps only the first 6 and last 4 characters of a stretch that looks like
 * a vendor key, around "…" (`maskToken`, OpenClaw 2026.10.6), and that stretch can start inside
 * a credential or run past its end (#1944). So a piece of a secret's start just before an "…"
 * goes, and a piece of its end just after it; the "…" goes too when it stands inside the secret,
 * between the two, and stays otherwise, as it may mark where an excerpt was cut. Every match is
 * found in `text` as given, and matches that overlap or touch become one `mark`, so taking out
 * one secret, whole or a piece, never hides another. `more`: other [start, end) spans of `text`
 * to take out with them.
 */
export function scrubHeld(
  text: string,
  secrets: readonly string[],
  mark: string,
  more: readonly (readonly [number, number])[] = [],
): string {
  const spans = [...more];
  for (const secret of secrets)
    for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + 1))
      spans.push([at, at + secret.length]);
  for (let at = text.indexOf("…"); at >= 0; at = text.indexOf("…", at + 1))
    for (const secret of secrets) {
      let head = Math.min(at, secret.length - 1);
      while (head >= MASK_KEEPS_START && !text.endsWith(secret.slice(0, head), at)) head -= 1;
      let tail = secret.length - 1;
      while (tail >= MASK_KEEPS_END && !text.startsWith(secret.slice(-tail), at + 1)) tail -= 1;
      if (head >= MASK_KEEPS_START && tail >= MASK_KEEPS_END)
        spans.push([at - head, at + 1 + tail]);
      else if (head >= MASK_KEEPS_START) spans.push([at - head, at]);
      else if (tail >= MASK_KEEPS_END) spans.push([at + 1, at + 1 + tail]);
    }
  let out = "";
  let end = -1;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0]))
    if (from > end) {
      out += text.slice(Math.max(end, 0), from) + mark;
      end = to;
    } else end = Math.max(end, to);
  return out + text.slice(Math.max(end, 0));
}

/** What a credential this device holds shows as in a message, on every screen. */
export const HELD_MARK = "•••";

/**
 * `item` with each of `held` shown as `HELD_MARK` in its text, its tool calls' arguments and
 * results, and its reply quote (`scrubHeld`).
 */
export function itemWithoutHeld(item: TranscriptItem, held: readonly string[]): TranscriptItem {
  let blocksChanged = false;
  const blocks = item.blocks.map((block) => {
    if (block.kind === "reasoning") return block;
    if (block.kind === "tool-call") {
      const argumentsText = scrubHeld(block.argumentsText, held, HELD_MARK);
      const resultText = block.result && scrubHeld(block.result.text, held, HELD_MARK);
      if (argumentsText === block.argumentsText && resultText === (block.result?.text ?? null))
        return block;
      blocksChanged = true;
      return {
        ...block,
        argumentsText,
        result: block.result && { ...block.result, text: resultText! },
      };
    }
    const text = scrubHeld(block.text, held, HELD_MARK);
    if (text === block.text) return block;
    blocksChanged = true;
    return { ...block, text };
  });
  const replyText =
    item.replyTo && item.replyTo.text !== null
      ? scrubHeld(item.replyTo.text, held, HELD_MARK)
      : null;
  const replyChanged = item.replyTo !== undefined && replyText !== item.replyTo.text;
  if (!blocksChanged && !replyChanged) return item;
  return {
    ...item,
    ...(blocksChanged ? { blocks } : {}),
    ...(replyChanged ? { replyTo: { ...item.replyTo!, text: replyText } } : {}),
  };
}

function mapKept<T>(
  list: readonly T[],
  before: readonly T[] | undefined,
  scrub: (entry: T) => T,
): T[] {
  if (list === before) return list as T[];
  const kept = before && before.length > 0 ? new Set(before) : null;
  let changed = false;
  const out = list.map((entry) => {
    if (kept?.has(entry)) return entry;
    const next = scrub(entry);
    if (next !== entry) changed = true;
    return next;
  });
  return changed ? out : (list as T[]);
}

/** `value` with each of `held` shown as `HELD_MARK` in every string it holds; itself when none does. */
function jsonWithoutHeld(value: unknown, held: readonly string[]): unknown {
  if (typeof value === "string") return scrubHeld(value, held, HELD_MARK);
  if (Array.isArray(value))
    return mapKept(value, undefined, (entry) => jsonWithoutHeld(entry, held));
  if (value === null || typeof value !== "object") return value;
  let changed = false;
  const out = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      const next = jsonWithoutHeld(entry, held);
      if (next !== entry) changed = true;
      return [key, next];
    }),
  );
  return changed ? out : value;
}

/** A tool step's raw call and result, under Show commands, with each of `held` shown as `HELD_MARK`. */
export function rawWithoutHeld(raw: StepRaw, held: readonly string[]): StepRaw {
  const call = jsonWithoutHeld(raw.call, held);
  const result = jsonWithoutHeld(raw.result, held);
  return call === raw.call && result === raw.result ? raw : { ...raw, call, result };
}

function stepTextWithoutHeld(shown: StepText | null, held: readonly string[]): StepText | null {
  if (!shown) return shown;
  const text = scrubHeld(shown.text, held, HELD_MARK);
  const tail = shown.tail === undefined ? undefined : scrubHeld(shown.tail, held, HELD_MARK);
  return text === shown.text && tail === shown.tail
    ? shown
    : { ...shown, text, ...(tail === undefined ? {} : { tail }) };
}

/**
 * A tool step's arguments, output, result, error, raw call and what its card reads of them, with
 * each of `held` shown as `HELD_MARK`. A reasoning step stays as it is: whether a history read is
 * the same step is told from its text (`sameStep`).
 */
function stepWithoutHeld(step: Step, held: readonly string[]): Step {
  if (step.kind !== "tool") return step;
  const shown = {
    argsText: stepTextWithoutHeld(step.argsText, held),
    output: stepTextWithoutHeld(step.output, held),
    result: stepTextWithoutHeld(step.result, held),
    error: step.error && scrubHeld(step.error, held, HELD_MARK),
    raw: step.raw && rawWithoutHeld(step.raw, held),
    args: jsonWithoutHeld(step.args, held) as Step["args"],
    details: jsonWithoutHeld(step.details, held) as Step["details"],
  };
  const changed = (Object.keys(shown) as (keyof typeof shown)[]).filter(
    (field) => shown[field] !== step[field],
  );
  return changed.length === 0
    ? step
    : { ...step, ...Object.fromEntries(changed.map((field) => [field, shown[field]])) };
}

/** Each bot's tasks with each of `held` shown as `HELD_MARK` in their preview line. */
export function tasksWithoutHeld(
  tasksByBot: Record<string, Task[]>,
  held: readonly string[],
  before?: Record<string, Task[]>,
): Record<string, Task[]> {
  if (tasksByBot === before || held.length === 0) return tasksByBot;
  let out: Record<string, Task[]> | null = null;
  for (const [botId, tasks] of Object.entries(tasksByBot)) {
    const shown = mapKept(tasks, before?.[botId], (task) => {
      const preview = task.preview && scrubHeld(task.preview, held, HELD_MARK);
      return preview === task.preview ? task : { ...task, preview };
    });
    if (shown !== tasks) (out ??= { ...tasksByBot })[botId] = shown;
  }
  return out ?? tasksByBot;
}

/**
 * `transcript` with each of `held` shown as `HELD_MARK` in its messages, reply quotes,
 * inter-session messages, runs' replies and tool steps, so a bot that repeats a token this device holds never
 * shows it, nor does Copy (#1955). Lists and entries `before` holds are so already and stay as
 * they are, so a streamed word scrubs one run.
 */
export function withoutHeld(
  transcript: Transcript,
  held: readonly string[],
  before?: Transcript,
): Transcript {
  if (transcript === before || held.length === 0) return transcript;
  const items = mapKept(transcript.items, before?.items, (item) => itemWithoutHeld(item, held));
  const runs = mapKept(transcript.runs, before?.runs, (run) => {
    const text = scrubHeld(run.text, held, HELD_MARK);
    const steps = mapKept(run.steps, undefined, (step) => stepWithoutHeld(step, held));
    return text === run.text && steps === run.steps ? run : { ...run, text, steps };
  });
  const interSession = mapKept(transcript.interSession, before?.interSession, (message) => {
    const text = scrubHeld(message.text, held, HELD_MARK);
    return text === message.text ? message : { ...message, text };
  });
  let live = transcript.live;
  if (live && live !== before?.live) {
    const text = scrubHeld(live.text, held, HELD_MARK);
    if (text !== live.text) live = { ...live, text };
  }
  if (
    items === transcript.items &&
    runs === transcript.runs &&
    interSession === transcript.interSession &&
    live === transcript.live
  )
    return transcript;
  return { ...transcript, items, runs, interSession, live };
}

/**
 * Text the gateway sent, made safe to show behind the information button: control characters
 * and runs of space folded, anything that looks like a credential or a token (a known key
 * prefix, what follows `token`, `key`, `secret`, `password` or `authorization` and a colon or
 * an equals sign, a long run of letters and digits), a URL's sign-in part and a home folder taken
 * out, then cut. Null when
 * nothing is left. `secrets`: the credentials the client holds, taken out first.
 *
 * `addresses`, for words that leave this device (the AI troubleshooting prompt): also every
 * address and private name, `known` first (the gateway's address, its name on this device, its
 * and this device's ids), then IP addresses, emails, a URL's host, and a host name with a private
 * suffix or a common top-level domain. Loopback stays recognisable as such.
 */
export function gatewayWords(
  text: string | null | undefined,
  secrets: readonly string[] = [],
  addresses?: { known: readonly string[] },
): string | null {
  if (typeof text !== "string") return null;
  let out = scrubHeld(
    text,
    secrets.filter((secret) => secret.length >= 8),
    "[removed]",
  );
  if (addresses) out = withoutAddresses(out, addresses.known);
  out = out
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\/\/[^\s/@]+@/g, "//")
    .replace(/(?:\/Users|\/home|\/var\/home)\/[^\s/"'`]+/g, "~")
    .replace(/\/root(?=\/|\b)/g, "~")
    .replace(/[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s\\"'`]+/gi, "~")
    .replace(/\b(bearer|basic)\s+\S+/gi, "$1 [removed]")
    // A quoted value goes whole, spaces and all, to its closing quote (or to the end when it has
    // none); an unquoted one to the next space or separator.
    .replace(
      /\b((?:api[-_ ]?)?(?:token|key|secret|password|passwd|authorization|auth|credential)s?)(["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?|[^\s"',;]+)/gi,
      "$1$2[removed]",
    )
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{6,}/g, "[removed]")
    .replace(/[A-Za-z0-9+_=.-]{24,}/g, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
  if (!out) return null;
  const chars = Array.from(out);
  return chars.length > MAX_HELP_WORDS_CHARS
    ? `${chars.slice(0, MAX_HELP_WORDS_CHARS - 1).join("")}…`
    : out;
}

const LOOPBACK = "[loopback address]";
const ADDRESS = "[address]";
const isLoopback = (host: string) =>
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i.test(host);
const PRIVATE_SUFFIX = "local|lan|internal|intranet|home|corp|localdomain|home\\.arpa|ts\\.net";
const COMMON_TLD =
  "com|net|org|io|dev|ai|co|cloud|me|info|xyz|tech|site|online|us|uk|de|fr|ca|au|nl|eu|jp|in|biz";
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `gatewayWords`'s `addresses` pass: see there. */
function withoutAddresses(text: string, known: readonly string[]): string {
  let out = text;
  for (const name of [...known].sort((a, b) => b.length - a.length)) {
    // Loopback is no one's: the rules below keep it recognisable.
    if (name.trim().length < 3 || isLoopback(name)) continue;
    out = out.replace(new RegExp(`(?<![\\w-])${escaped(name)}(?![\\w-])`, "gi"), ADDRESS);
  }
  return (
    out
      .replace(/[^\s@<>"'`()[\]]+@[^\s@<>"'`()[\]]+\.[A-Za-z]{2,}/g, "[email]")
      .replace(
        /\b([a-z][a-z0-9+.-]*:\/\/)(\[[^\]\s]*\]|[^\s/?#:"'`]+)/gi,
        (_, scheme: string, host: string) => `${scheme}${isLoopback(host) ? LOOPBACK : ADDRESS}`,
      )
      .replace(/\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]/g, (host) =>
        isLoopback(host) ? LOOPBACK : ADDRESS,
      )
      // An IPv6 address: hex and colons with a "::" or at least three colons, so a time stays.
      .replace(/(?<![\w:.])[0-9A-Fa-f]*:[0-9A-Fa-f:]*:[0-9A-Fa-f]*(?![\w:])/g, (run) =>
        /[0-9A-Fa-f]/.test(run) && (run.includes("::") || run.split(":").length > 3)
          ? isLoopback(run)
            ? LOOPBACK
            : ADDRESS
          : run,
      )
      .replace(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?!\w|\.\d)/g, (host) =>
        isLoopback(host) ? LOOPBACK : ADDRESS,
      )
      .replace(/\blocalhost\b/gi, LOOPBACK)
      .replace(
        new RegExp(
          `\\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9-]+)*\\.(?:${PRIVATE_SUFFIX}|${COMMON_TLD})\\b`,
          "gi",
        ),
        ADDRESS,
      )
  );
}

export type HelpInput = {
  connection: ConnectionState;
  origin: HelpOrigin;
  read: HelpRead;
  /** The host's last look at this computer; undefined where the host doesn't look (not desktop). */
  setup: SetupState | undefined;
  /** The credentials the client holds, for `gatewayWords`. */
  secrets?: readonly string[];
  /** The bot Help was opened about, with its failure; absent from the menu. */
  bot?: BotFacts;
  /** The last failed attempt on this connection, since it opened or last got a greeting. */
  lastConnectFailure?: ConnectFailureKind | null;
  /** What the gateway said about screen control, when Help was opened from a refusal of it. */
  desktop?: DesktopFacts;
};

const check = (
  id: HelpCheckId,
  outcome: HelpOutcome,
  line: string,
  reason: string,
  source: string,
  words: string | null = null,
): HelpCheck => ({ id, outcome, line, reason, source, words });

const GREETING =
  "The connection's greeting, and one read of who the gateway is, made when you opened Help or checked again.";

/**
 * The connection check's words for how the last attempt failed (`ConnectFailureKind`): the
 * kind first, what was reported, then what could explain it, apart.
 */
const FAILED: Record<
  Exclude<ConnectFailureKind, "unknown">,
  { line: string; reason: string; causes?: string }
> = {
  "not-listening": {
    line: "Nothing is listening at your gateway's address.",
    reason:
      "This device's last attempt to connect was refused: nothing at that address accepted the connection.",
    causes:
      "OpenClaw may not be running there, or a forward to another computer, such as an SSH tunnel, may have stopped.",
  },
  "no-answer": {
    line: "Your gateway's address didn't answer in time.",
    reason: "This device's last attempt to connect got no answer before its time ran out.",
    causes:
      "The computer there may be asleep or off, something on the way may be dropping the connection, or the gateway may be stuck.",
  },
  name: {
    line: "This device couldn't look up your gateway's name.",
    reason:
      "This device's last attempt to connect stopped because the gateway's name didn't lead to an address.",
    causes:
      "The name may be mistyped, this device may be offline, or the private network the name belongs to may not be connected.",
  },
  secure: {
    line: "The secure connection to your gateway failed.",
    reason:
      "This device's last attempt to connect stopped while checking the gateway's certificate or setting up encryption.",
    causes:
      "The certificate may have expired, may be for another name, or may not be trusted on this device.",
  },
  credentials: {
    line: "Your gateway answered, and refused this device's credentials.",
    reason:
      "The gateway answered this device's last attempt to connect by refusing the credentials it presented.",
    causes:
      "This device's pairing may have been removed or replaced on the gateway, or the gateway's token or password may have changed.",
  },
  approval: {
    line: "Your gateway answered, and wants this device approved.",
    reason:
      "The gateway answered this device's last attempt to connect that its pairing isn't approved.",
    causes: "No one has approved it on the gateway yet, or the request expired.",
  },
  refused: {
    line: "Your gateway answered, and refused the connection.",
    reason: "The gateway answered this device's last attempt to connect with a refusal.",
  },
};

/** Check 1: the greeting and one read of the kind that failed. */
export function connectionCheck(input: HelpInput): HelpCheck {
  const { connection, read } = input;
  const words = gatewayWords(connection.error?.message, input.secrets);
  if (connection.gatewayUrl === null)
    return check(
      "connection",
      "unknown",
      "This device hasn't been given a gateway to reach yet.",
      "No gateway is chosen on this device, so there is nothing to check.",
      "This device's own settings.",
    );
  if (connection.status === "connected" && read.kind === "answered")
    return check(
      "connection",
      "ok",
      "Your gateway answered.",
      "It greeted this device and answered one read just now.",
      GREETING,
    );
  // A connection can be up with no read sent on it (the target moved, or the socket closed first).
  if (connection.status === "connected" && read.kind === "not-sent")
    return check(
      "connection",
      "unknown",
      "The connection is open, but no read was made, so its outcome is unknown.",
      "The check's read of who the gateway is wasn't sent on this connection.",
      GREETING,
    );
  if (connection.status === "connected" && read.kind === "refused")
    return check(
      "connection",
      "problem",
      "The connection is open, but the gateway refused the check.",
      "The gateway greeted this device, then refused one read of who it is.",
      GREETING,
      read.words,
    );
  if (connection.status === "connected")
    return check(
      "connection",
      "problem",
      "The connection is open, but the gateway didn't answer the check.",
      `The gateway greeted this device, then didn't answer one read within ${HELP_READ_MS / 1000} seconds.`,
      GREETING,
    );
  const retrying = connection.status === "connecting" || connection.status === "reconnecting";
  const keeps = retrying ? " Clawtrate keeps trying by itself." : "";
  const source = "This device's attempts to connect to the gateway it was given.";
  const last = input.lastConnectFailure;
  const failed = last && last !== "unknown" ? FAILED[last] : undefined;
  if (failed)
    return {
      ...check("connection", "problem", failed.line, failed.reason + keeps, source, words),
      ...(failed.causes ? { causes: failed.causes } : {}),
    };
  return check(
    "connection",
    "problem",
    "This device can't reach your gateway.",
    `The last attempt to connect got no greeting.${keeps}`,
    source,
    words,
  );
}

/** Check 2: an announced restart, or a typed pairing or protocol outcome. */
export function restartCheck(input: HelpInput): HelpCheck {
  const { connection } = input;
  const source =
    "The gateway's own notices: a restart it announced, or how it answered this device's greeting.";
  const code = connection.error?.code ?? null;
  const words = gatewayWords(connection.error?.message, input.secrets);
  if (connection.restart === "restarting")
    return check(
      "restart",
      "waiting",
      "OpenClaw is restarting.",
      "The gateway said it was restarting and would be back shortly. Clawtrate reconnects when it is.",
      source,
    );
  if (connection.restart === "late")
    return check(
      "restart",
      "problem",
      "OpenClaw hasn't come back yet.",
      "The gateway said it was restarting, and it hasn't greeted this device since.",
      source,
    );
  if (code === "PAIRING_REJECTED")
    return check(
      "restart",
      "problem",
      "The gateway rejected this device's pairing.",
      "The gateway returned PAIRING_REJECTED when this device asked to connect.",
      source,
      words,
    );
  if (connection.status === "pairing" || (code !== null && APPROVAL_CODES.has(code)))
    return check(
      "restart",
      "problem",
      "This device needs approval again.",
      "The gateway answered that this device's pairing isn't approved, or is no longer valid.",
      source,
      words,
    );
  if (code === "PROTOCOL_MISMATCH")
    return check(
      "restart",
      "problem",
      "This version of OpenClaw can't connect with this build of Clawtrate.",
      "The gateway speaks another version of the protocol than this build of Clawtrate.",
      source,
      words,
    );
  if (connection.status === "connected")
    return check(
      "restart",
      "ok",
      "No restart or approval is waiting.",
      "The gateway hasn't announced a restart, and this device's pairing was accepted.",
      source,
    );
  return check(
    "restart",
    "unknown",
    "Clawtrate can't tell whether OpenClaw is restarting.",
    "The gateway hasn't announced a restart, and no answer has come since the connection was lost.",
    source,
  );
}

/** Check 3: which gateway answered, against the one Help was opened about. */
export function gatewayCheck(input: HelpInput): HelpCheck {
  const { connection, origin, read } = input;
  const source =
    "The identity the gateway gives, and the gateway this device was pointed at when you opened Help.";
  if (connection.target !== origin.target)
    return check(
      "gateway",
      "problem",
      "A different gateway answered here.",
      "This device was pointed at another gateway since you opened Help.",
      source,
    );
  if (read.kind !== "answered" || read.gatewayId === null || origin.gatewayId === null)
    return check(
      "gateway",
      "unknown",
      "Clawtrate can't tell which gateway answered.",
      origin.gatewayId === null
        ? "The gateway you asked about never said who it is on this device."
        : "No gateway said who it is just now.",
      source,
    );
  if (read.gatewayId !== origin.gatewayId)
    return check(
      "gateway",
      "problem",
      "A different gateway answered here.",
      "The gateway at this address now gives another identity than the one you asked about. Clawtrate changes nothing on it.",
      source,
    );
  return check(
    "gateway",
    "ok",
    "This is the gateway you asked about.",
    "It gives the same identity as when you opened Help.",
    source,
  );
}

/** Check 4: the gateway's version against what this build of Clawtrate was checked with. */
export function versionCheck(input: HelpInput): HelpCheck {
  const { connection } = input;
  const source =
    "The version the gateway gave in its last greeting, and the versions this build of Clawtrate was checked with.";
  const checked = `This build of Clawtrate was checked with OpenClaw ${CHECKED_OPENCLAW_VERSIONS.join(", ")}.`;
  if (connection.error?.code === "PROTOCOL_MISMATCH")
    return check(
      "version",
      "problem",
      "This version of OpenClaw can't connect with this build of Clawtrate.",
      "The gateway speaks another version of the protocol, so Clawtrate stopped before reading anything else.",
      source,
    );
  const version = shownVersion(connection.serverVersion);
  if (version === null)
    return check(
      "version",
      "unknown",
      "Clawtrate couldn't read the gateway's version.",
      connection.serverVersion === null
        ? "The gateway hasn't greeted this device, or didn't give its version."
        : "The gateway gave its version in a form Clawtrate doesn't recognise.",
      source,
    );
  const last = connection.status === "connected" ? "" : " (from its last greeting)";
  if (CHECKED_OPENCLAW_VERSIONS.includes(version))
    return check(
      "version",
      "ok",
      "Clawtrate has been checked with this version of OpenClaw.",
      `The gateway runs OpenClaw ${version}${last}. ${checked}`,
      source,
    );
  return check(
    "version",
    "note",
    "Clawtrate hasn't been checked with this version of OpenClaw.",
    `The gateway runs OpenClaw ${version}${last}. ${checked} Most things work on other versions; some may not.`,
    source,
  );
}

const LOOK_SOURCE =
  "Clawtrate's last look at this computer, which it makes when it opens or when you set up here. Help doesn't look again.";

/** Check 5: whether OpenClaw is running on this computer, as the host last looked. */
export function localServiceCheck(setup: SetupState): HelpCheck {
  const look = setup.look;
  if (look === null)
    return check(
      "local-service",
      "unknown",
      "Clawtrate hasn't looked for OpenClaw on this computer yet.",
      "Clawtrate looks here when it opens with nothing to connect to, or when you choose to set up on this computer.",
      LOOK_SOURCE,
    );
  switch (look.outcome) {
    case "running":
    case "untested":
    case "too-old":
    case "not-token":
      return check(
        "local-service",
        "ok",
        "OpenClaw is running on this computer.",
        "Something answered as OpenClaw on this computer when Clawtrate last looked.",
        LOOK_SOURCE,
      );
    case "stopped":
    case "cant-run":
      return check(
        "local-service",
        "problem",
        "OpenClaw is installed here but stopped.",
        "OpenClaw's program and settings are on this computer, and nothing answered for them when Clawtrate last looked.",
        LOOK_SOURCE,
      );
    case "not-found":
    case "program-missing":
      return check(
        "local-service",
        "note",
        "OpenClaw isn't installed on this computer.",
        "When Clawtrate last looked, it didn't find OpenClaw's program here. A gateway on another computer is unaffected.",
        LOOK_SOURCE,
      );
    default:
      return check(
        "local-service",
        "unknown",
        "Clawtrate couldn't check what's listening here.",
        "When Clawtrate last looked, it couldn't match what is on this computer to an OpenClaw it can check.",
        LOOK_SOURCE,
      );
  }
}

/** Check 6: whether OpenClaw was set up here by Clawtrate, or a setup stopped before it finished. */
export function localInstallCheck(setup: SetupState): HelpCheck {
  const source =
    "Clawtrate's own record of setting OpenClaw up on this computer, and its last look here.";
  const install = setup.install ?? null;
  if (setup.phase === "installing" && install && !install.failure)
    return check(
      "local-install",
      "waiting",
      "OpenClaw setup is still running.",
      "Clawtrate is setting OpenClaw up on this computer now.",
      source,
    );
  if (install?.recovery === "inspect")
    return check(
      "local-install",
      "unknown",
      "Clawtrate couldn't prove this install was its own.",
      "An earlier setup left files Clawtrate can't match to its own record, so it doesn't touch them.",
      source,
    );
  if (setup.phase === "install-failed" || install?.failure || setup.look?.leftover)
    return check(
      "local-install",
      "problem",
      "OpenClaw setup stopped before it finished.",
      "An attempt to set OpenClaw up on this computer ended before OpenClaw was ready.",
      source,
    );
  const look = setup.look;
  if (look === null)
    return check(
      "local-install",
      "unknown",
      "Clawtrate hasn't looked for OpenClaw on this computer yet.",
      "Clawtrate looks here when it opens with nothing to connect to, or when you choose to set up on this computer.",
      source,
    );
  if (look.outcome === "not-found" || look.outcome === "program-missing")
    return check(
      "local-install",
      "note",
      "Clawtrate hasn't set OpenClaw up on this computer.",
      "No setup of Clawtrate's is recorded here.",
      source,
    );
  if (look.profile === "clawtrate")
    return check(
      "local-install",
      "ok",
      "OpenClaw is set up here.",
      "The OpenClaw on this computer is the one Clawtrate set up.",
      source,
    );
  return check(
    "local-install",
    "note",
    "OpenClaw on this computer wasn't set up by Clawtrate.",
    "It was installed another way. Clawtrate reads it, and leaves its installation as it is.",
    source,
  );
}

/** Every check, in order; the local two only where the host looks at its own computer. */
export function helpChecks(input: HelpInput): HelpCheck[] {
  const checks = [
    connectionCheck(input),
    restartCheck(input),
    gatewayCheck(input),
    versionCheck(input),
  ];
  if (input.setup !== undefined)
    checks.push(localServiceCheck(input.setup), localInstallCheck(input.setup));
  if (input.bot) checks.push(...botChecks(input.bot, input.secrets));
  if (input.desktop) checks.push(desktopCheck(input.desktop, input.secrets));
  return checks;
}

/**
 * Whether a repair restored what Help was opened about: the connection is up, the check's read
 * worked again, and it named the same gateway. Restored only when both ids are known and match: a
 * gateway that answers without a usable id, or one asked about before any named itself, is
 * `unconfirmed` (#1738); a different id is another gateway.
 */
export function repairOutcome(input: HelpInput): HelpRepair {
  if (input.connection.target !== input.origin.target) return "other-gateway";
  if (input.read.kind !== "answered" || input.connection.status !== "connected")
    return "not-restored";
  if (input.origin.gatewayId === null || input.read.gatewayId === null) return "unconfirmed";
  return input.read.gatewayId === input.origin.gatewayId ? "restored" : "other-gateway";
}
