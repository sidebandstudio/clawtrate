// A message the gateway couldn't run (#663, F-480): it failed the message before any run of it
// started, so no reply and no action came. Why, from the gateway's own words only: its `chat`
// error, its lifecycle error, or the "run-failed-before-reply" row it keeps in history. Each kind
// below is a text the gateway writes for it (OpenClaw 2026.10.6 and 2026.11.10 alike); any other
// text is kept for Details, one plain line, cut to `MAX_NOT_RUN_WORDS`. Nothing is
// read from the gateway's log, and nothing is guessed from silence.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { cleanLine } from "./gateway-names.ts";
import { asRecord, isPersonsOwn, rowSaysFailed, settingUpRun, stillSettingUp } from "./mapping.ts";
import type { OutgoingAttachment } from "./attachments.ts";
import type { OutgoingMessage, Run } from "./runs.ts";
import { attachmentsCut, MAX_ID_CHARS, wordsCut } from "./state-bounds.ts";
import type { Transcript, TranscriptItem } from "./types.ts";

/** The longest the gateway's own words are shown, in characters. */
export const MAX_NOT_RUN_WORDS = 300;

export type NotRunKind =
  /** The model's API takes an API key, and the bot's account is a sign-in (OAuth). */
  | "needs-api-key"
  /** The model's API takes a subscription sign-in, and the bot's account is an API key. */
  | "needs-sign-in"
  /** The account the bot is set to isn't available on the gateway. */
  | "account-missing"
  /** The account the bot is set to isn't set up for its model's provider. */
  | "account-other-provider"
  /** The gateway doesn't know the bot's model. */
  | "model-unknown"
  /** The gateway found no account it can use for the model's provider. */
  | "no-account"
  /** The Codex harness timed out listing its Computer Use plugins before the turn. */
  | "computer-use-timeout"
  /**
   * The Codex plugin couldn't identify its own processes before the turn, and says to retry: one
   * it met could not be identified, or its look ran out of time. Sent again once by itself.
   */
  | "passing-fault"
  /** The Codex plugin may not inspect its own processes before the turn. */
  | "process-permission"
  /**
   * The gateway was still setting the task up when its message was dispatched (`stillSettingUp`,
   * #1314): the model and account have nothing to do with it. Its words are not shown.
   */
  | "still-setting-up"
  /** Anything else: the gateway's own words. */
  | "other"
  /** The gateway said the message failed and kept no reason. */
  | "unsaid";

export type NotRunCause = { kind: NotRunKind; words: string | null };

/** What the gateway puts in front of a reason, and its whole text when it kept none. */
const PREFIXES = [
  /^Your request couldn['’]t be completed[.:]?\s*/i,
  /^(?:Failover)?Error:\s*/,
  /^⚠️\s*/u,
];

/** The gateway's words without what it put in front of them; empty when nothing is left. */
function reasonOf(raw: string): string {
  let text = raw.trim();
  for (let again = true; again;) {
    again = false;
    for (const prefix of PREFIXES) {
      const next = text.replace(prefix, "");
      if (next !== text) {
        text = next.trim();
        again = true;
      }
    }
  }
  return text;
}

/** Why the gateway couldn't run a message, from what it said; null when it said nothing. */
export function notRunCause(said: string | null | undefined): NotRunCause | null {
  if (typeof said !== "string" || !said.trim()) return null;
  const text = reasonOf(said);
  const words = cleanLine(text, MAX_NOT_RUN_WORDS);
  if (!words) return { kind: "unsaid", words: null };
  const kind = kindOf(text);
  // An unknown model keeps the gateway's words too: they name the model, and what it suggests.
  const detail =
    kind === "other" ||
    kind === "model-unknown" ||
    kind === "computer-use-timeout" ||
    kind === "passing-fault" ||
    kind === "process-permission";
  return { kind, words: detail ? words : null };
}

function kindOf(text: string): NotRunKind {
  // The Codex harness's named preflight and the exact RPC deadline on both versions.
  // The cancellation code alone also covers other methods and deliberate aborts.
  if (
    /^Codex Computer Use readiness failed: plugin\/list timed out(?: \| CODEX_APP_SERVER_LOCAL_REQUEST_CANCELLED)?$/.test(
      text,
    )
  )
    return "computer-use-timeout";
  // The Codex plugin's `ProcessInspectionError` (its stdio transport), word for word: its
  // `unavailable` and `deadline` reasons, then `permission`. 2026.10.6 says `ps` where later
  // versions say native process inspection. The gateway may put its own words around them.
  if (
    /\bCannot inspect Codex processes\. (?:Process identity is unavailable or invalid\. Check \/proc on Linux or (?:ps|native process inspection) on macOS, then retry\.|Process inspection exceeded its deadline\. Retry when the host is responsive\.)/.test(
      text,
    )
  )
    return "passing-fault";
  if (
    /\bCannot inspect Codex processes\. Check process inspection permissions \(\/proc on Linux, (?:ps|native process inspection) on macOS\), then retry\./.test(
      text,
    )
  )
    return "process-permission";
  // `Auth profile "<id>" uses <mode> auth, but <provider>/<api> <reason>.` Only the two
  // requirements read whole are ours to say; any other reason (a consent to give, an operation a
  // sign-in can't do) is the gateway's own, with its own remedy, so its words are shown.
  const mode = /\bAuth profile "[^"]*" uses (\S+) auth, but \S+ (.*)$/is.exec(text);
  if (mode) {
    if (/^oauth$/i.test(mode[1]!) && /^requires an? (?:\S+ )*API key profile\.?$/i.test(mode[2]!))
      return "needs-api-key";
    if (
      /^api[-_]?key$/i.test(mode[1]!) &&
      /^requires an? (?:\S+ )*subscription \(OAuth or token\) profile\.?$/i.test(mode[2]!)
    )
      return "needs-sign-in";
    return "other";
  }
  // A provider's own word for a sign-in where the model needs a key (OpenAI's ChatGPT/Codex OAuth).
  if (
    /\bNo API key found for provider "[^"]*"\.\s*You are authenticated with\b[^.]*\bOAuth\b/i.test(
      text,
    )
  )
    return "needs-api-key";
  if (
    /\bSelected auth profile "[^"]*" is unavailable\b/i.test(text) ||
    /\bThis saved login isn['’]t available\b/i.test(text) ||
    /\bNo credentials found for profile "/i.test(text)
  )
    return "account-missing";
  if (/\bAuth profile "[^"]*" is not configured for \S/i.test(text))
    return "account-other-provider";
  if (/^Unknown model: \S/i.test(text) || /\bThis model was not found\b/i.test(text))
    return "model-unknown";
  if (/\bNo API key found for provider "/i.test(text)) return "no-account";
  // Asked after the kinds above: their reasons can hold any words, a model's name among them.
  if (stillSettingUp(text)) return "still-setting-up";
  return "other";
}

/**
 * What a run failed while its task was still being set up keeps of why, in place of the gateway's
 * words: the phrase it is known by (`stillSettingUp`), and nothing else of the row's text.
 */
const SETTING_UP_SAID = "session changed before sessions.create";

/**
 * A run history rebuilt that the gateway failed before it started, and whose task's row names as
 * its latest run, failed because the task was still being set up (#1314): history keeps only "Your
 * request couldn't be completed." for it, the row the gateway's own words. The row is the history's
 * `sessionInfo` when it names a failure, else the task's row, and counts only when it says that run
 * failed. The run then says it was that kind after a reload too, but only over those general words
 * (a reason history kept is the gateway's own, and stays), and only while nothing says it started.
 * It keeps `SETTING_UP_SAID`, none of the row's words.
 */
export function settingUpByRow(
  runs: Run[],
  info: Record<string, unknown> | null | undefined,
  row: Record<string, unknown> | null | undefined,
): Run[] {
  const runId = settingUpRun(rowSaysFailed(info) ? info : row);
  if (!runId) return runs;
  let changed = false;
  const settled = runs.map((run) => {
    if (run.id !== runId || run.state !== "failed" || !run.error || run.error.quiet) return run;
    if (reasonOf(run.error.message) !== "" || startSeen(run)) return run;
    changed = true;
    return { ...run, error: { ...run.error, message: SETTING_UP_SAID } };
  });
  return changed ? settled : runs;
}

/**
 * What this client saw of the run that only a run that started can send: a lifecycle start, an
 * action or a reasoning block (`steps`, from `tool`, `item` tool and `thinking` events), reply
 * text (an `assistant` or `chat` delta, or a `chat` final), text beside a call (an `item`
 * preamble), or an approval or question it waited on. A lifecycle `model` or `fallback_step`, a
 * `run_status` or a `chat` status is not: the gateway sends those for a message it then fails
 * before any run of it starts (an unknown model, OpenClaw 2026.10.6).
 */
export function startSeen(
  run: Pick<
    Run,
    | "startSaid"
    | "reportedStartAt"
    | "steps"
    | "text"
    | "preambles"
    | "pendingCards"
    | "suspendedCards"
    | "closedCards"
    | "omittedSteps"
    | "ending"
  >,
): boolean {
  return (
    // An event said so where nothing else of the run keeps it: one after the run's end, say.
    run.startSaid === true ||
    run.reportedStartAt !== null ||
    run.steps.length > 0 ||
    // Steps it had that were dropped at their bound.
    run.omittedSteps > 0 ||
    // Its terminal lifecycle event says the provider started (both versions set it only once a
    // model request was under way: a provider's assistant message, or a timeout during the prompt).
    run.ending?.providerStarted === true ||
    run.text !== "" ||
    (run.preambles?.length ?? 0) > 0 ||
    run.pendingCards.length > 0 ||
    run.suspendedCards.length > 0 ||
    run.closedCards.length > 0
  );
}

/**
 * The gateway failed this run's message before any run of it started: history says so (its
 * "run-failed-before-reply" row), or the run, followed live here, failed with nothing reported
 * started, no action and no reply text. A run history rebuilt has no start of its own to go by,
 * so only the gateway's row counts for it.
 */
export function neverRan(
  run: Pick<
    Run,
    | "state"
    | "error"
    | "origin"
    | "reportedStartAt"
    | "steps"
    | "text"
    | "ranInHistory"
    | "preambles"
    | "pendingCards"
    | "suspendedCards"
    | "closedCards"
    | "omittedSteps"
    | "ending"
    | "startSaid"
  >,
): boolean {
  if (run.state !== "failed" || run.error?.quiet === true) return false;
  // A reply row of it in history: it ran, whatever an earlier read said. The gateway writes its
  // "failed before reply" row only for a run with no reply row.
  if (run.ranInHistory === true) return false;
  // The gateway writes that row too for a run that started and failed before replying (a provider
  // error after the request went out): any evidence that it started wins over the row (#686).
  if (run.error?.beforeReply === true) return !startSeen(run);
  return run.origin !== "history" && !startSeen(run);
}

/**
 * A message this client sent that the gateway accepted, and then ended without a word: no event of
 * a run came, and history, read once the gateway had nothing in flight, holds no row of one. The
 * gateway didn't start a run for it, and said nothing about why.
 */
export function neverStarted(run: Run): boolean {
  return (
    run.state === "completed" &&
    !run.outcomeKnown &&
    run.origin === "local" &&
    run.bound &&
    // History holds a row of it (a reply whose events this client missed): it ran.
    run.ranInHistory !== true &&
    !startSeen(run)
  );
}

/** The previous outcome with the same reported reason, in message order. */
export function repeatedNotRun(
  run: Run,
  runs: readonly Run[],
  items: readonly TranscriptItem[] = [],
): boolean {
  if (!neverRan(run)) return false;
  const reason = notRunCause(run.error?.message);
  if (!reason || reason.kind === "unsaid") return false;
  const order = (each: Run, index: number) => {
    const anchor = each.anchorKeyed ? items.findIndex((item) => item.id === each.anchorItemId) : -1;
    const at = items[anchor]?.timestamp ?? each.startedAt ?? each.endedAt;
    return { anchor, at, index };
  };
  type Order = ReturnType<typeof order>;
  const compare = (a: Order, b: Order): number | null => {
    // Use the order of keyed messages even if a failure was written well after its send.
    if (a.anchor >= 0 && b.anchor >= 0 && a.anchor !== b.anchor) return a.anchor - b.anchor;
    if (a.at === null || b.at === null) return null;
    return a.at - b.at || a.index - b.index;
  };
  const current = order(
    run,
    runs.findIndex((each) => each.id === run.id),
  );
  let previous: Run | undefined;
  let previousOrder: Order | undefined;
  for (const [index, each] of runs.entries()) {
    if (each.id === run.id || each.state === "queued") continue;
    const candidate = order(each, index);
    const before = compare(candidate, current);
    if (before === null || before >= 0) continue;
    if (!previousOrder || (compare(candidate, previousOrder) ?? -1) >= 0) {
      previous = each;
      previousOrder = candidate;
    }
  }
  if (!previous || !neverRan(previous)) return false;
  const prior = notRunCause(previous.error?.message);
  if (prior?.kind !== reason.kind) return false;
  // A model or account change can give a different failure of the same kind.
  return (
    reason.kind === "computer-use-timeout" ||
    reasonOf(previous.error!.message) === reasonOf(run.error!.message)
  );
}

/**
 * The person's message a run is known to have started from: its keyed anchor only (#686), and
 * only a message of theirs: another session's message that started it (#645), and on the engine a
 * routine's or another bot's (`isPersonsOwn`), is not sent again as theirs. The gateway's own
 * incoming list is not read here: a task's brief can be in it, and Try again sends that again
 * (#1314). A position decides where a run is drawn, never what Try again sends.
 */
function keyedAnchor(run: Run, transcript: Transcript) {
  return run.anchorKeyed
    ? transcript.items.find((item) => item.id === run.anchorItemId && isPersonsOwn(item, []))
    : undefined;
}

/**
 * What "Try again" sends for a failed run, if anything (#686). Nothing goes out without its files:
 * - `again`: the outbox still holds the message and its files;
 * - `retained`: the host still holds the text, reply and files for a send history confirmed;
 * - `text`: only history has it, and it was words alone;
 * - `files-gone`: only history has it, and it had files this device no longer holds: no Try
 *   again, and the line says to send it again with them;
 * - `files-unknown`: only history has it, and history's list of its files was cut to its bound, so
 *   whether it had any isn't known: no Try again, and the line says to send it again with any;
 * - `words-cut`: only history has it, and its words may be only their start (`wordsCut`): no Try
 *   again, and the line says to send it again in full. A files plan says so too (`wordsCut`);
 * - null: no message is known to have started the run.
 */
export type RetryPlan =
  | { kind: "again"; messageId: string }
  | { kind: "retained"; runId: string }
  | { kind: "text"; text: string; replyToId: string | null }
  | { kind: "files-gone"; wordsCut?: true }
  | { kind: "files-unknown"; wordsCut?: true }
  | { kind: "words-cut" }
  | null;

export function retryPlan(run: Run, transcript: Transcript): RetryPlan {
  if (run.retryGatewayChanged) return null;
  if (run.retryFiles === "held") return { kind: "retained", runId: run.id };
  if (
    run.messageId &&
    run.retryFiles !== "gone" &&
    transcript.outbox.some((message) => message.id === run.messageId)
  )
    return { kind: "again", messageId: run.messageId };
  const anchor = keyedAnchor(run, transcript);
  // Nor do words that may be only their start, which a files plan says as well.
  const cut = anchor && wordsCut(anchor) ? ({ wordsCut: true } as const) : {};
  if (run.retryFiles === "gone" || (anchor?.attachments?.length ?? 0) > 0)
    return { kind: "files-gone", ...cut };
  if (!anchor) return null;
  // Words alone go again only when the message is known to have had no files.
  if (attachmentsCut(anchor)) return { kind: "files-unknown", ...cut };
  if ("wordsCut" in cut) return { kind: "words-cut" };
  const text = messageTextOf(run, transcript);
  return text ? { kind: "text", text, replyToId: messageReplyOf(run, transcript) } : null;
}

/**
 * The message a run's own message replied to, from the outbox or from history's reference on the
 * run's message. Try again sends it only through `retryPlan`, which first requires that message
 * known by its key: a parent is never taken from a message the run is only drawn under (#686).
 */
export function messageReplyOf(run: Run, transcript: Transcript): string | null {
  const outgoing = transcript.outbox.find((message) => message.id === run.messageId);
  if (outgoing) return outgoing.replyToId ?? null;
  return transcript.items.find((item) => item.id === run.anchorItemId)?.replyTo?.id ?? null;
}

/**
 * The text of the message that started a run, for "Try again": null (no Try again) when no
 * message is known to have started it, as for a failure history keyed to none (#686).
 */
export function messageTextOf(run: Run, transcript: Transcript): string | null {
  const outgoing = transcript.outbox.find((message) => message.id === run.messageId);
  if (outgoing) return outgoing.text;
  const anchor = keyedAnchor(run, transcript);
  if (!anchor) return null;
  const text = anchor.blocks
    .map((block) => (block.kind === "text" ? block.text : ""))
    .join("\n")
    .trim();
  return text || null;
}

/** The same failed run gets the same retry key on every device. */
export function notRunRetryKey(task: string, runId: string): string {
  return `retry_${sha256Hex(utf8Bytes(JSON.stringify([task, runId]))).slice(0, 30)}`;
}

/** A run of a message sent again for one the gateway couldn't run (`notRunRetryKey`). */
export function isNotRunRetry(runId: string): boolean {
  return /^retry_[0-9a-f]{30}$/.test(runId);
}

/**
 * A message this device sent that the gateway couldn't run for a passing fault of its own: it is
 * sent again once, by itself, under the key every device's Try again uses, so the gateway runs it
 * once however many devices or presses send it. Never a message that was itself sent again, nor
 * one whose run the person asked to stop: Stop wins over the fault.
 */
export function resendsByItself(run: Run): boolean {
  return (
    run.origin === "local" &&
    run.stopRequestedAt === null &&
    !isNotRunRetry(run.id) &&
    !isNotRunRetry(run.messageId ?? "") &&
    !run.retryGatewayChanged &&
    neverRan(run) &&
    notRunCause(run.error?.message)?.kind === "passing-fault"
  );
}

/** The retry still has a run or a keyed message in the transcript. */
export function notRunRetryRecorded(transcript: Transcript, id: string): boolean {
  return (
    transcript.runs.some((run) => run.id === id && run.bound) ||
    transcript.items.some(
      (item) => item.idempotencyKey === id || item.idempotencyKey === `${id}:user`,
    )
  );
}

export const MAX_NOT_RUN_FILE_MESSAGES = 8;
/** Decoded bytes, across tasks on the same gateway. */
export const MAX_NOT_RUN_FILE_BYTES = 32 * 1024 * 1024;
/** Runs known to have had files, remembered without them after their copy goes. */
export const MAX_NOT_RUN_FILE_EVIDENCE = 256;

type RetryFiles = {
  task: string;
  gatewayId: string;
  bot: string | null;
  runId: string;
  message: OutgoingMessage;
  files: OutgoingAttachment[];
  bytes: number;
  retriedAs?: string;
};

/** Files and original text for a send preparing to run or known to have failed before running. */
type FilesOf = { task: string; bot: string | null; runId: string; retriedAs?: string };

export class NotRunFiles {
  private readonly entries = new Map<string, RetryFiles>();
  private bytes = 0;
  /** That a run's message had files, kept past its copy: words alone never go again for it. */
  private readonly hadFiles = new Map<string, FilesOf>();

  private key(task: string, runId: string): string {
    return JSON.stringify([task, runId]);
  }

  get(task: string, runId: string): RetryFiles | undefined {
    return this.entries.get(this.key(task, runId));
  }

  /** Whether the run's message is known to have had files, held now or not. */
  knownToHaveFiles(task: string, runId: string): boolean {
    return this.hadFiles.has(this.key(task, runId));
  }

  /** Remember that the run's message had files; the oldest such fact goes past the bound. */
  noteFiles(entry: FilesOf): void {
    const key = this.key(entry.task, entry.runId);
    this.hadFiles.delete(key);
    this.hadFiles.set(key, { task: entry.task, bot: entry.bot, runId: entry.runId });
    for (const oldest of this.hadFiles.keys()) {
      if (this.hadFiles.size <= MAX_NOT_RUN_FILE_EVIDENCE) break;
      this.hadFiles.delete(oldest);
    }
  }

  hold(entry: RetryFiles): RetryFiles[] {
    this.noteFiles(entry);
    this.drop(entry.task, entry.runId);
    this.entries.set(this.key(entry.task, entry.runId), entry);
    this.bytes += entry.bytes;
    const evicted: RetryFiles[] = [];
    for (const oldest of this.entries.values()) {
      if (this.entries.size <= MAX_NOT_RUN_FILE_MESSAGES && this.bytes <= MAX_NOT_RUN_FILE_BYTES)
        break;
      this.drop(oldest.task, oldest.runId);
      evicted.push(oldest);
    }
    return evicted;
  }

  drop(task: string, runId: string): void {
    const key = this.key(task, runId);
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }

  /** Let go of the copies `matches` names, still knowing their messages had files. */
  releaseWhere(matches: (entry: FilesOf) => boolean): void {
    for (const entry of this.entries.values())
      if (matches(entry)) this.drop(entry.task, entry.runId);
  }

  /** Let go of the copies, and what is known of their files, that `matches` names. */
  dropWhere(matches: (entry: FilesOf) => boolean): void {
    for (const entry of this.entries.values())
      if (matches(entry)) this.drop(entry.task, entry.runId);
    for (const [key, entry] of this.hadFiles) if (matches(entry)) this.hadFiles.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.hadFiles.clear();
    this.bytes = 0;
  }
}

/** `on`: a new change ("Turn it back on") read back as on; never an undo of the card's own write. */
export type ComputerUseChange =
  | "off"
  | "already-off"
  | "restored"
  | "on"
  | "changed"
  | "refused"
  | "unconfirmed"
  | "not-sent";

export type ComputerUseUndo = {
  taskKey: string;
  runId: string;
  previous: true | null;
  expiresAt: number;
};

export const COMPUTER_USE_UNDO_MS = 7 * 24 * 60 * 60 * 1000;

/** Authored revisions are opaque tokens. Never keep another part of the patch answer. */
export function computerUseHash(response: unknown): string | null {
  const hash = asRecord(response)?.hash;
  return typeof hash === "string" && hash.length > 0 && hash.length <= MAX_ID_CHARS ? hash : null;
}

/** Read only the setting this card can write. Null means its config key was absent. */
export function readComputerUse(response: unknown) {
  const answer = asRecord(response);
  const hash = computerUseHash(answer);
  const config = asRecord(answer?.config);
  const codex = asRecord(asRecord(asRecord(config?.plugins)?.entries)?.codex);
  const options = asRecord(asRecord(codex?.config)?.computerUse);
  const value = options?.enabled;
  if (
    !answer ||
    !config ||
    answer.valid === false ||
    !hash ||
    (value !== undefined && typeof value !== "boolean")
  )
    return null;
  const saved = answer.configRevisionHash;
  return {
    hash,
    value: value ?? null,
    applied: typeof saved === "string" && answer.appliedConfigHash === saved,
  };
}
