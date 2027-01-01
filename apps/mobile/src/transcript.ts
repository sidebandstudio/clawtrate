// What a task's chat shows, from its transcript: the task's title first, the
// centred stamps, your messages with the files they carried, the bot's with the
// files it handed over under the row that carried them, and each
// of the bot's actions as one line in the engine's own words (`lineOf`, `foldLineOf`, grouped by
// `groupFeed` as the desktop groups them), with their calls and any shared reasoning. The chat
// puts those rows inside the run's disclosure after it has placed questions and queued messages. A run that is going on shows its streaming
// text and says what it does in the status line's words, in the past tense
// while the connection is lost or closed, and the history that lands when it
// ends replaces both. A bot's message to another bot is its Messaged card in its call's place,
// and a message from another bot is its "Message from" card, or line where it started no run here
// (presentation/messaged.ts). History's row of its
// reply, read before then, gives up the reply's text where its place ties it to the run (`replyRow`), as on the
// desktop: the reply is drawn once, as the live text. An ended run's reply stays
// the live text until history holds a row at its place (`replyAwaited`), so it
// never leaves the screen between the run's end and that read (#1284).
// A message the engine cut or the gateway truncated, and
// earlier messages not loaded, are said. How a run ended goes under its last steer, before the next
// turn, once history holds the run and its steers (presentation/endings.ts). A failed run's row
// that only repeats its error is left to its card. A reply a failure cut off says "Couldn't finish"; one
// a stop cut off is left to the stop's note. Each
// item's rows are kept while it and what they're read from stay the same (`itemRows`), so a draw
// while a reply streams reads only what changed. Pure, so the unit tests cover it.

import { OPEN_CHAT_WORDS as TEAM, stopSaid } from "../../../packages/ui/src/team-chat/words.ts";
import { HAND_TO_WORDS } from "../../../packages/ui/src/hand-to.ts";
import { shownLineOf } from "./presentation/memory.ts";
import {
  activeRun,
  type OpenChat,
  type TeamItem,
  type TeamPart,
  callFromBlock,
  callSteps,
  MAX_PICTURE_BYTES,
  cleanFileName,
  guessKind,
  type Bot,
  foldLineOf,
  groupFeed,
  isSteerRow,
  questionPending,
  readingContextOf,
  replyAwaited,
  replyRow,
  segmentFromStep,
  textBlockCut,
  trimTyped,
  type Thought,
  type ActionCall,
  type CallSteps,
  type ChatServiceName,
  type EngineLine,
  type FeedEntry,
  type InterSessionMessage,
  type MissedRun,
  type PersonShown,
  type ReadingContext,
  type ChatFile,
  type ChatPicture,
  type HandedFileEntry,
  type ReplyQuote,
  type ReplyReference,
  type Run,
  type SentAttachment,
  type Task,
  type Transcript,
  type TranscriptItem,
  type WorkMachine,
} from "@clawtrate/core";
import { actionWords, echoesRunError, isTerminal, openServiceWaits } from "@clawtrate/core";
import { redactCall } from "./presentation/action-details.ts";
import { ENDING_WORDS, endPlaces, endingRows, type EndingRow } from "./presentation/endings.ts";
import { CONVERSATION_WORDS, stampBefore } from "./presentation/conversation-words.ts";
import { createKept } from "./presentation/kept.ts";
import { isMessagedStep } from "./presentation/messaged.ts";
import {
  shownEngineLine,
  type BotOwnLine,
  type ShownEngineLine,
} from "./presentation/engine-lines.ts";
import { proposalSummary, type Proposed } from "../../../packages/ui/src/brief/proposals.ts";
import { BOT_PROPOSAL_WORDS, isEarlier } from "../../../packages/ui/src/bots/bot-proposal-words.ts";
import { stampTime } from "../../../packages/ui/src/format.ts";
import { messageBubbleKey } from "../../../packages/ui/src/message-words.ts";
import { aboutItsMac, macAsk } from "../../../packages/ui/src/needs-you/words.ts";
import {
  isDocument,
  sentEntries,
  type SentDocumentOf,
} from "../../../packages/ui/src/work/sent-documents.ts";
import {
  nextRunRow,
  replyCutOff,
  sendingLineFor,
  statusLineFor,
  type AvatarState,
} from "../../../packages/ui/src/live.ts";
import { STATE_WORDS } from "./presentation/summary.ts";

import { changesDue } from "../../../packages/ui/src/task-model.ts";
import { modelChangeWords, type ModelChange } from "./presentation/task-model.ts";

/** In the transcript a gateway image keeps its description and dimensions for the inline view. */
export type BotAttachment = ChatFile & { picture?: ChatPicture };

export type ChatRow =
  | { kind: "stamp"; id: string; text: string }
  | {
      kind: "user";
      id: string;
      text: string;
      /** What names the message for its pictures (`readSentPicture`); null when nothing does. */
      messageKey: string | null;
      /** The files the person sent with it, in the order sent. */
      files: readonly SentAttachment[];
      sentAt?: number;
      steered?: true;
      /** The gateway's id of its row, what its actions name (`MessageActions`). */
      messageId?: string;
      /** The message it replies to, as the gateway's history says. */
      replyTo?: ReplyReference;
      /** On the engine, the bot's question this message answers (`TranscriptItem.answers`). */
      question?: string;
      /** The passages of the bot's replies it quotes, as the engine recorded them. */
      quotes?: ReplyQuote[];
      app?: string;
      /** With a team, who sent it (`TranscriptItem.from`). */
      from?: PersonShown;
      /** The service it came through (`TranscriptItem.via`). */
      via?: ChatServiceName;
      /** Someone else's name over the first of theirs in a row, or its account (`withTeam`). */
      named?: string;
    }
  | {
      kind: "bot";
      speaker?: string;
      id: string;
      text: string;
      messageId?: string;
      replyToId?: string;
      streaming?: true;
      cut?: "local" | "gateway";
    }
  | {
      kind: "thought";
      id: string;
      thought: Thought;
      revision: number;
      /** The run its history item names, for a thought whose step the run hasn't matched. */
      runId?: string;
    }
  | { kind: "team-request"; id: string; part: Extract<TeamPart, { kind: "request" | "needs" }> }
  /** The files a bot handed over, under the message that carried them (F-115). */
  | { kind: "files"; id: string; speaker?: string; files: readonly BotAttachment[] }
  | {
      kind: "action";
      id: string;
      /** The line's words, as the desktop's card reads them. */
      text: string;
      /** The accessible name. */
      spoken: string;
      /** Its call, or a fold's calls in order: what it opens to. */
      calls: readonly ActionCall[];
    }
  /** A bot's message to another bot: its Messaged card, by the call's id and run (F-119, F-439). */
  | { kind: "messaged"; id: string; callId: string; runId: string }
  /**
   * A message from another bot: the "Message from" card of the run it started, by that run's id,
   * or a line when it started none (F-125). A routine's (`routine`) is the same row, as "Routine".
   */
  | { kind: "received"; id: string; itemId: string; runId: string | null; routine?: true }
  /** A system line, such as the engine's own "Otto scheduled the routine …". */
  | {
      kind: "event";
      id: string;
      text: string;
      missedRun?: MissedRun;
      settingChange?: TranscriptItem["settingChange"];
    }
  /** A message the engine cut or the gateway truncated, or earlier messages not loaded. */
  | { kind: "note"; id: string; text: string }
  /**
   * A line the engine wrote in the task, its path apart for the code face, and its title above it
   * where it has one (`shownEngineLine`).
   */
  | ({ kind: "engine-line"; id: string; botId?: string } & ShownEngineLine)
  | {
      kind: "brief-proposal";
      id: string;
      line: Proposed;
      bot: string;
      messageId: string | undefined;
    }
  /** A new bot the bot suggested, the chat's newest suggestion or one a bot was made from (`BotProposal`). */
  | {
      kind: "bot-proposal";
      id: string;
      line: Extract<EngineLine, { kind: "bot-proposed" }>;
      messageId: string | undefined;
    }
  /**
   * A bot's own line on the engine, one it made, its own rename, a skill it learned, its move of
   * a bot, or its change to its own settings, effort, fast mode or a routine, with its buttons
   * (`BotLine`). `maker` and `makerId` are the task's bot's.
   */
  | { kind: "bot-line"; id: string; line: BotOwnLine; maker: string; makerId: string }
  /** A run going on now: the status line (`RunningLine`). */
  | ({ kind: "running"; id: string } & RunningLine)
  /** How a run ended: the stop's note or the failed turn's card, then its run line. */
  | EndingRow;

/**
 * The status line of a run going on now (conversation.md, section 5): what it is doing, in the
 * status line's words, and the avatar's state and badge. `tone` is the connection's: live while
 * connected and the task is caught up, lost while it reconnects or catches up, off when the person
 * closed it. `warn` while it waits for you, in the warning colour. `shimmer` while the bot thinks
 * or works, as the desktop's phrase. `callId` names the running call.
 * `name` is the bot's, as the line says it to VoiceOver; `label`, when set, is all it says (a
 * message on its way, `sendingLineFor`).
 */
export type RunningLine = {
  text: string;
  name: string;
  label?: string;
  tone: "live" | "lost" | "off";
  warn?: true;
  /** It waits for someone else, whom `text` names (`statusLineName`). */
  waitsForAnother?: true;
  /** How long the run has sent nothing, once that is long enough to say (F-642). */
  nothingNew?: string;
  state: AvatarState;
  badge: "waiting" | "blocked" | null;
  shimmer: boolean;
  callId: string | null;
};

/**
 * How the connection stands, for what a run is said to be doing. `current`: what the task shows
 * is this connection's (`liveFlags`), false after a reconnect until it has loaded again; true when
 * not given. `quick`: the calls that have just ended and still say they run (`useQuickSteps`).
 * `nothingNewFor`: whole minutes the run has sent nothing (`useNothingNew`).
 */
export type Link = {
  connected: boolean;
  closed: boolean;
  engine?: boolean;
  current?: boolean;
  canApprove?: boolean;
  quick?: ReadonlySet<string>;
  nothingNewFor?: number | null;
};

/** Whether this phone answers what the run waits on: a question, or an approval where it may approve. */
export const answersHere = (transcript: Transcript, run: Run, canApprove: boolean | undefined) =>
  questionPending(transcript, run) ||
  (canApprove === true &&
    transcript.approvals.some((card) => card.status === "pending" && card.runId === run.id));

/** A credential scrubber (`Runtime.redact`). */
type Scrub = (text: string) => string;

/**
 * A call as this connection sees it: last seen while the connection is down, and a wait for
 * approval in the read tier's words. The engine's approval card holds the decision.
 */
const seen = (call: ActionCall, link: Link): ActionCall => ({
  ...call,
  lastSeen: !link.connected,
  readOnly: true,
});

/** A bubble's text, and the gateway's id of the row it came from: its files go under it. */
type Ref = {
  text: string;
  messageId?: string | undefined;
  replyToId?: string | undefined;
  cut?: "local" | "gateway";
  /** A Messaged card's run. */
  runId?: string;
};

/**
 * One assistant item's record, in order, for the engine's grouping. The text block the live reply
 * draws (`reply`) is left out.
 */
function entriesOf(
  item: TranscriptItem,
  index: CallSteps,
  reply: number,
  showThinking: boolean,
  run: Run | undefined,
): FeedEntry<Ref>[] {
  const reasoning = run?.steps.filter((step) => step.kind === "reasoning");
  const matched =
    reasoning?.length === item.blocks.filter((block) => block.kind === "reasoning").length;
  let ordinal = 0;
  const entries: FeedEntry<Ref>[] = [];
  item.blocks.forEach((block, i) => {
    if (block.kind === "text") {
      if (block.text.trim() && i !== reply)
        entries.push({
          type: "bubble",
          id: messageBubbleKey(item.id, i),
          ref: {
            text: block.text,
            messageId: block.messageId,
            replyToId: block.replyToId,
            ...(block.clipped
              ? { cut: "gateway" as const }
              : textBlockCut(item, i)
                ? { cut: "local" as const }
                : {}),
          },
        });
    } else if (block.kind === "reasoning") {
      const step = matched ? reasoning?.[ordinal++] : undefined;
      if (!showThinking || !block.text.trim()) return;
      entries.push({
        type: "reasoning",
        segment:
          step &&
          step.output &&
          block.text.startsWith(step.output.text) &&
          (block.text.length === step.output.totalChars || item.cut?.includes(`blocks[${i}].text`))
            ? { ...segmentFromStep(step, run?.id), text: block.text }
            : { id: `${item.id}:r${i}`, text: block.text, startedAt: null, endedAt: null },
      });
    } else {
      const found = index.get(block.callId, item.runId);
      // A message to another bot is its card in the column: it never folds (7.4, section 10).
      if (found && isMessagedStep(found.step))
        entries.push({ type: "card", id: block.callId, ref: { text: "", runId: found.run.id } });
      else
        entries.push({
          type: "action",
          // Of its message's run without its step too, as another run can use the same call id.
          call: {
            ...(item.runId === undefined ? {} : { runId: item.runId }),
            ...callFromBlock(block, found?.step, found?.run),
          },
        });
    }
  });
  return entries;
}

/**
 * The phrase for a task that runs now, and its tone; null when nothing runs.
 * With no transcript loaded (a task opened while offline), the gateway's row
 * alone says what was last seen. A run's call is scrubbed (`scrub`) before it
 * is put into words or shortened.
 */
export function runningWords(
  task: Task,
  transcript: Transcript | undefined,
  botName: string,
  link: Link,
  scrub?: Scrub,
): RunningLine | null {
  const current = link.current ?? true;
  const tone = link.connected ? (current ? "live" : "lost") : link.closed ? "off" : "lost";
  const run = transcript ? activeRun(transcript) : null;
  if (run && transcript) {
    const view = statusLineFor(run, transcript, {
      connected: link.connected,
      engine: link.engine === true,
      current,
      interactive: answersHere(transcript, run, link.canApprove),
      ...(scrub ? { readCall: (call: ActionCall) => redactCall(call, scrub) } : {}),
      ...(link.quick ? { quick: link.quick } : {}),
      nothingNewFor: link.nothingNewFor ?? null,
      personAtMac: task.personAtMac,
    });
    const phrase = link.closed
      ? view.phrase.replace(/^Reconnecting\./, "Disconnected.")
      : view.phrase;
    return {
      text: phrase,
      name: botName,
      tone,
      ...(view.tone === "warn" ? { warn: true as const } : {}),
      ...(view.waitsForAnother ? { waitsForAnother: true as const } : {}),
      ...(view.nothingNew ? { nothingNew: view.nothingNew } : {}),
      state: view.state,
      badge: view.badge,
      // The desktop's light crosses the phrase while the bot thinks or works.
      shimmer: view.tone === "live" && (view.state === "thinking" || view.state === "working"),
      callId: view.callId,
    };
  }
  // Your message on its way where nothing runs: the run's line takes this place once it shows.
  const sending = transcript ? sendingLineFor(transcript, link.connected) : null;
  if (sending)
    return {
      text: sending.phrase,
      name: botName,
      ...(sending.name === undefined ? {} : { label: sending.name }),
      tone,
      state: sending.state,
      badge: sending.badge,
      shimmer: tone === "live",
      callId: null,
    };
  if (task.status !== "running") return null;
  // A task update can follow the end of its run. Use the run's reported start before
  // falling back to when the task row changed.
  if (transcript && endedSince(transcript, task.runStartedAt ?? task.updatedAt)) return null;
  // The gateway's row says it runs before this client has seen the run. That is
  // news only while connected; a row kept from before is what was last seen.
  if (link.connected)
    return {
      text: `The gateway reports a run for ${botName}.`,
      name: botName,
      tone,
      state: "working",
      badge: null,
      shimmer: tone === "live",
      callId: null,
    };
  const phrase = link.closed ? actionWords.PHRASES.disconnected : actionWords.PHRASES.reconnecting;
  return {
    text: phrase(STATE_WORDS.working),
    name: botName,
    tone,
    state: "blocked",
    badge: "blocked",
    shimmer: false,
    callId: null,
  };
}

/** The face follows the gateway's run or the task's last reported state. */
export function chatFaceState(
  task: Task,
  transcript: Transcript | undefined,
  line: RunningLine | null,
): AvatarState {
  // A message on its way says nothing of the bot (`label`): its face waits for the run.
  if (line && line.label === undefined) return line.state;
  // A question or approval can keep its task's row older than an earlier run's end.
  if (task.status === "waiting") return "waiting";
  if (transcript && endedSince(transcript, task.updatedAt)) return "idle";
  switch (task.status) {
    case "blocked":
    case "failed":
      return task.status;
    default:
      return "idle";
  }
}

/** Match the live bubble and its saved copy by the reply's place in history. */
export function chatReplyIdentity(
  rows: readonly { kind: string; id: string }[],
  transcript: Pick<Transcript, "items" | "runs"> | undefined,
): string | null {
  const latest = rows.findLast((row) => row.kind === "bot" || row.kind === "files");
  if (!latest) return null;
  if (latest.id.startsWith("live:") || !transcript) return latest.id;
  // A files row (`files:<item>:<place>`) goes with the reply of the item that handed them over.
  const files = latest.kind === "files";
  const itemId = files
    ? latest.id.slice("files:".length, latest.id.lastIndexOf(":"))
    : latest.id.slice(0, latest.id.lastIndexOf(":t"));
  const item = transcript.items.findLast((item) => item.id === itemId);
  if (item?.runId) return `live:${item.runId}`;
  const run = transcript.runs.findLast((run) => {
    const place = replyRow(run, transcript.items);
    return files
      ? place?.itemId === itemId
      : place && messageBubbleKey(place.itemId, place.block) === latest.id;
  });
  return run ? `live:${run.id}` : latest.id;
}

export function chatFaceEnding(runs: readonly Run[] | undefined) {
  const run = runs?.findLast(
    ({ outcomeKnown, state }) =>
      outcomeKnown && (state === "completed" || state === "failed" || state === "stopped"),
  );
  if (run && (run.state === "completed" || run.state === "failed" || run.state === "stopped"))
    return { id: run.id, state: run.state };
}

/**
 * Whether a run in `transcript` ended, as the gateway confirmed, at or after `since` (a row's
 * time, the gateway's clock as a lifecycle end's is); any confirmed end when the row has no time.
 */
function endedSince(transcript: Transcript, since: number | null): boolean {
  return transcript.runs.some(
    (run) =>
      isTerminal(run.state) &&
      run.outcomeKnown &&
      run.endedAt !== null &&
      (since === null || run.endedAt >= since),
  );
}

/** The note for user messages and events. Bot bubbles carry their own text block's cut. */
function noteRow(item: TranscriptItem): ChatRow[] {
  const text = item.truncated
    ? CONVERSATION_WORDS.truncated
    : item.blocks.some((_, i) => textBlockCut(item, i))
      ? CONVERSATION_WORDS.shortened
      : null;
  return text ? [{ kind: "note", id: `shortened:${item.id}`, text }] : [];
}

/**
 * The file list uses the same name for a picture as the transcript. A picture this iPhone draws
 * carries it (`picture`); one over 5 MB, which it doesn't draw, is the file it is, a row that
 * saves it, as any other file the bot handed over.
 */
export function pictureFile(picture: ChatPicture): BotAttachment {
  const mimeType = picture.mimeType?.toLowerCase() ?? null;
  const name = cleanFileName(picture.alt ?? "Picture");
  const extension = /^image\/(png|jpeg|gif|webp|heic|heif|avif|tiff|bmp)$/.exec(
    mimeType ?? "",
  )?.[1];
  const drawn = picture.sizeBytes === null || picture.sizeBytes <= MAX_PICTURE_BYTES;
  return {
    ...(drawn ? { picture } : {}),
    artifactId: picture.artifactId,
    name:
      // Core's picture names leave TIFF out.
      extension && guessKind(name) !== "picture" && !/\.tiff?$/i.test(name)
        ? cleanFileName(`${name}.${extension === "jpeg" ? "jpg" : extension}`)
        : name,
    mimeType,
    sizeBytes: picture.sizeBytes,
    ...(picture.document && { document: picture.document }),
    ...(picture.sentAt === undefined ? {} : { sentAt: picture.sentAt }),
    ...(picture.messageId === undefined ? {} : { messageId: picture.messageId }),
  };
}

export function handedOverFiles(item: TranscriptItem): BotAttachment[] {
  return [...(item.files ?? []), ...(item.pictures ?? []).map(pictureFile)];
}

/** A file the bot handed over, with when it was sent and the message that carried it. */
type HandedOverRow = {
  file: BotAttachment;
  sentAt: number | null;
  item: string;
  seq: number | undefined;
};

/** One message's files in the task's file list, or a document the bot sent in several formats. */
export type HandedOverEntry =
  | { id: string; files: BotAttachment[] }
  | SentDocumentOf<HandedOverRow>;

/**
 * The files the bot handed over in `transcript`, newest message first and each message's newest
 * file first, with the files the record says are one document as one entry at the place of its
 * newest format, by the desktop Library's rules (`sentEntries`).
 */
export function handedOverEntries(transcript: Transcript, listed: readonly HandedFileEntry[]) {
  const seen = new Set<string>();
  const rows = [...transcript.items].reverse().flatMap((item) =>
    handedOverFiles(
      item.pictures
        ? { ...item, pictures: item.pictures.filter((picture) => !picture.lookedAt) }
        : item,
    )
      .sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0))
      .filter(({ artifactId }) => {
        if (artifactId === null) return true;
        if (seen.has(artifactId)) return false;
        seen.add(artifactId);
        return true;
      })
      .map((file): HandedOverRow => ({
        file,
        sentAt: file.sentAt ?? item.timestamp,
        item: item.id,
        seq: item.handedOrdinal,
      })),
  );
  for (const { seq, at, ...file } of listed) {
    if (seen.has(file.artifactId)) continue;
    seen.add(file.artifactId);
    rows.push({
      file: at === undefined ? file : { ...file, sentAt: at },
      sentAt: at ?? null,
      item: `listed:${file.artifactId}`,
      seq,
    });
  }
  // Send now can move a delivery in the conversation. Its ordinal keeps the order it was sent.
  rows.sort((a, b) => (b.seq ?? Infinity) - (a.seq ?? Infinity));
  const entries: HandedOverEntry[] = [];
  for (const entry of sentEntries(rows)) {
    if (isDocument(entry)) entries.push(entry);
    else {
      const last = entries.at(-1);
      if (last && "files" in last && last.id === entry.item) last.files.push(entry.file);
      else entries.push({ id: entry.item, files: [entry.file] });
    }
  }
  return { entries, seen };
}

/** A bot's turn with each of its files under the bubble of the row that carried it, the rest at its end. */
function placeFiles(
  item: TranscriptItem,
  turn: readonly ChatRow[],
  rowOf: ReadonlyMap<string, number>,
): ChatRow[] {
  // By the place in the turn each goes after; `turn.length` is its end.
  const under = new Map<number, BotAttachment[]>();
  for (const file of handedOverFiles(item)) {
    const at =
      (file.messageId === undefined ? undefined : rowOf.get(file.messageId)) ?? turn.length;
    under.set(at, [...(under.get(at) ?? []), file]);
  }
  const placed: ChatRow[] = [];
  for (let at = 0; at <= turn.length; at += 1) {
    if (at < turn.length) placed.push(turn[at]!);
    const files = under.get(at);
    if (files) placed.push({ kind: "files", id: `files:${item.id}:${at}`, files });
  }
  return placed;
}

/** One item's rows: a message, a bot's turn with its actions and files, or the gateway's event. */
function rowsOf(
  item: TranscriptItem,
  index: CallSteps,
  ctx: ReadingContext,
  link: Link,
  given: number,
  incoming: Incoming | undefined,
  steered: boolean,
  showThinking: boolean,
  run: Run | undefined,
  botName: string,
  botId: string,
  machine: string | undefined,
  mac: string | undefined,
  noDeviceMark: boolean | undefined,
): ChatRow[] {
  const rows: ChatRow[] = [];
  if (item.engineLine) {
    const line = item.engineLine;
    if (
      line.kind === "bot-made" ||
      line.kind === "bot-renamed" ||
      line.kind === "skill-learned" ||
      line.kind === "runs-on-changed" ||
      line.kind === "bot-setting-changed" ||
      line.kind === "run-setting-changed" ||
      line.kind === "mac-view-only" ||
      line.kind === "routine-changed"
    ) {
      rows.push({ kind: "bot-line", id: item.id, line, maker: botName, makerId: botId });
      return rows;
    }
    const words = shownEngineLine(line, botName, machine, noDeviceMark);
    if (words)
      rows.push({ kind: "engine-line", id: item.id, ...(words.branch && { botId }), ...words });
    return rows;
  }
  // Another bot's message, or a routine's, is drawn as it came, never as yours or the bot's own
  // words.
  if (incoming) {
    rows.push({
      kind: "received",
      id: item.id,
      itemId: item.id,
      runId: incoming.runId,
      ...(incoming.message === null ? { routine: true as const } : {}),
    });
    return rows;
  }
  if (item.role === "system") {
    const texts = item.blocks.map((block) => (block.kind === "text" ? block.text : ""));
    const said = texts.join(" ").trim();
    const text = item.settingChange && aboutItsMac(item.settingChange) ? macAsk(said, mac) : said;
    if (text)
      rows.push({
        kind: "event",
        id: item.id,
        text,
        ...(item.missedRun && { missedRun: item.missedRun }),
        ...(item.settingChange && { settingChange: item.settingChange }),
      });
    rows.push(...noteRow(item));
    return rows;
  }
  if (item.role === "user") {
    const text = trimTyped(
      item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join("\n\n"),
    );
    const files = item.attachments ?? [];
    if (text || files.length > 0 || item.quotes?.length)
      rows.push({
        kind: "user",
        id: item.id,
        text,
        messageKey: item.idempotencyKey ?? item.messageId ?? null,
        files,
        ...(files.length && item.timestamp !== null && { sentAt: item.timestamp }),
        ...(steered ? { steered: true as const } : {}),
        ...(item.messageId ? { messageId: item.messageId } : {}),
        ...(item.replyTo ? { replyTo: item.replyTo } : {}),
        ...(item.answers ? { question: item.answers.question } : {}),
        ...(item.app && { app: item.app }),
        ...(item.quotes?.length ? { quotes: item.quotes } : {}),
        ...(item.from ? { from: item.from } : {}),
        ...(item.via ? { via: item.via } : {}),
      });
    rows.push(...noteRow(item));
    return rows;
  }
  // Each file goes under the last bubble of the row that carried it, as on the desktop
  // (`placeFiles`); the rest go under the turn.
  const turn: ChatRow[] = [];
  const rowOf = new Map<string, number>();
  const thought = (value: Thought | null) => {
    if (value)
      turn.push({
        kind: "thought",
        id: value.id,
        thought: value,
        revision: run?.reasoningRevision ?? 0,
        ...(item.runId ? { runId: item.runId } : {}),
      });
  };
  for (const group of groupFeed(entriesOf(item, index, given, showThinking, run), ctx)) {
    if (group.type === "bubble") {
      if (group.ref.messageId) rowOf.set(group.ref.messageId, turn.length);
      turn.push({
        kind: "bot",
        id: group.key,
        text: group.ref.text,
        ...(group.ref.messageId ? { messageId: group.ref.messageId } : {}),
        ...(group.ref.replyToId ? { replyToId: group.ref.replyToId } : {}),
        ...(group.ref.cut ? { cut: group.ref.cut } : {}),
      });
    } else if (group.type === "thought") {
      thought(group.thought);
    } else if (group.type === "action") {
      thought(group.thought);
      const call = seen(group.call, link);
      const line = shownLineOf(call, ctx);
      turn.push({
        kind: "action",
        id: group.key,
        text: line.title,
        spoken: line.spoken,
        calls: [call],
      });
    } else if (group.type === "card") {
      thought(group.thought);
      turn.push({ kind: "messaged", id: group.key, callId: group.key, runId: group.ref.runId! });
    } else if (group.type === "fold") {
      for (const member of group.members) thought(member.thought);
      const calls = group.members.map((member) => seen(member.call, link));
      const line = foldLineOf(calls, ctx);
      turn.push({ kind: "action", id: group.key, text: line.title, spoken: line.spoken, calls });
    }
  }
  rows.push(...placeFiles(item, turn, rowOf));
  return rows;
}

/** A message from another session, and the run it started here, if one did. */
/** A message from another session, or a routine's, which has none (`message` null). */
type Incoming = { message: InterSessionMessage | null; runId: string | null };

/**
 * Each item's rows, kept while the item and what else they're read from are the same: the reply
 * block the live row draws, the connection, the reading's context, and each call's step, its run
 * and what the run says of it (`callFromBlock`).
 */
const itemRows = createKept<TranscriptItem, ChatRow[]>();

/**
 * What the chat's endings read: whether Try again is offered (the connection writes to the
 * gateway the chat was opened on), and the bots, to name the other bots' runs a stop stopped.
 */
export type Ends = {
  team?: OpenChat | undefined;
  showThinking?: boolean;
  writes?: boolean;
  bots?: readonly Pick<Bot, "id" | "name">[];
  /** On the engine, its machine's name: its failed turn's card follows the engine's rule. */
  on?: string | undefined;
  noDeviceMark?: true | undefined;
  /** On the engine, the machines bots work on: a card of a run on one names it (`endingRows`). */
  machines?: readonly WorkMachine[] | undefined;
  /** The bots' Mac as this device names it in the engine's words about it (`macAsk`). */
  mac?: string | undefined;
  modelChanges?: readonly ModelChange[];
  serviceCards?: boolean;
};

/**
 * Whether the page before what is shown can be read and kept: the chat reads it as the reader nears
 * the top, as the desktop does.
 */
export const wantsEarlier = (
  transcript: Pick<Transcript, "status" | "hasMore" | "startsInRun" | "earlierLimit">,
): boolean =>
  transcript.status === "ready" &&
  transcript.hasMore &&
  transcript.startsInRun !== true &&
  transcript.earlierLimit !== true;

export function chatRows(
  task: Task,
  transcript: Transcript,
  botName: string,
  now: number,
  link: Link,
  scrub?: Scrub,
  ends: Ends = {},
): ChatRow[] {
  const rows: ChatRow[] = [];
  const chat = ends.team;
  const nameOf = (id: string) => ends.bots?.find((bot) => bot.id === id)?.name ?? "A removed bot";
  const changes = [...(ends.modelChanges ?? [])];
  const changesBefore = (at: number) => {
    for (const change of changesDue(changes, at)) {
      rows.push({
        kind: "note",
        id: `model-change:${change.id}`,
        text: change.text ?? modelChangeWords(change.patch, botName, scrub),
      });
    }
  };
  const places = endPlaces(transcript);
  const ended = (runs: readonly Run[] | undefined) =>
    (runs ?? [])
      .filter((run) => !chat?.quiet.has(run.id))
      .flatMap((run) =>
        endingRows(
          run,
          transcript,
          botName,
          ends.writes ?? false,
          ends.bots,
          ends.on,
          ends.machines,
        ),
      );
  // Earlier messages the chat can read come as the reader nears the top: the line is only for those
  // it keeps no more of, or a run whose start wasn't read.
  if (transcript.startsInRun || transcript.earlierLimit)
    rows.push({ kind: "note", id: "earlier", text: CONVERSATION_WORDS.earlier });
  const ctx = readingContextOf(transcript);
  const index = callSteps(transcript);
  // Messages from other sessions by their item, each with the run it started here (`anchorItemId`).
  const started = new Map(
    transcript.runs.flatMap((run) => (run.anchorItemId ? [[run.anchorItemId, run]] : [])),
  );
  let previousUser: string | null = null;
  const incoming = new Map<string, Incoming>(
    transcript.interSession.map((message) => [
      message.itemId,
      { message, runId: started.get(message.itemId)?.id ?? null },
    ]),
  );
  // A routine's message on the engine, which no other session sent (#2474).
  for (const item of transcript.items)
    if (item.sender === "check-in")
      incoming.set(item.id, { message: null, runId: started.get(item.id)?.id ?? null });
  const active = activeRun(transcript);
  // History's block of the reply the live row draws, known by where it stands, never by its
  // words: left out, so the reply stays the live row the person was reading.
  const reply = active ? replyRow(active, transcript.items) : null;
  // The running turn's live rows go at the end of its own turn: in place of its reply's message,
  // which they draw, or else before the next message that starts another run, queued behind it
  // (#2485), as the desktop's (`nextRunRow`); with neither, at the chat's end.
  const nextRow = active ? nextRunRow(active, transcript) : null;
  let liveAt: number | null = null;
  let previous: number | null = null;
  const items: readonly TeamItem[] = chat?.items ?? transcript.items;
  for (const item of items) {
    if (item.id === nextRow && liveAt === null) liveAt = rows.length;
    // The runs whose turn this message of yours follows end first.
    rows.push(...ended(places.before.get(item.id)));
    // A failed run's row that only repeats its error: its card says it, once.
    if (places.echoes.has(item.id)) continue;
    if (places.resent.items.has(item.id)) continue;
    // Older engines can send the words of a private answer as a message.
    if (
      item.answers &&
      transcript.questions.some(
        (card) => card.id === item.answers?.id && card.questions.some((each) => each.secret),
      )
    )
      continue;
    const at = item.timestamp;
    if (at !== null) changesBefore(at);
    if (stampBefore(previous, at))
      rows.push({ kind: "stamp", id: `stamp:${item.id}`, text: stampTime(at!, now) });
    if (at !== null) previous = at;
    const part = item.team;
    if (part && part.kind !== "lead") {
      const id = item.id;
      switch (part.kind) {
        case "asked":
          for (const ask of part.asks) {
            const title = TEAM.asked(botName, [nameOf(ask.botId)]);
            rows.push({
              kind: "note",
              id: "asked:" + ask.taskKey,
              text: ask.text ? title + "\n" + ask.text + (ask.textCut ? "…" : "") : title,
            });
          }
          continue;
        case "to":
          rows.push({ kind: "note", id: "to:" + id, text: HAND_TO_WORDS.sent(nameOf(part.botId)) });
          break;
        case "answer": {
          const speaker = nameOf(part.ask.botId);
          if (part.text)
            rows.push({
              kind: "bot",
              id,
              text: part.text,
              speaker,
              ...(part.cut && { cut: "gateway" as const }),
            });
          const files = handedOverFiles({ ...item, files: part.files, pictures: part.pictures });
          if (files.length) rows.push({ kind: "files", id: "files:" + id, files, speaker });
          continue;
        }
        case "needs":
        case "request":
          rows.push({ kind: "team-request", id, part });
          continue;
        case "ended": {
          const name = nameOf(part.ask.botId);
          const status = part.ask.stand?.state;
          // It can finish with a file that stayed in the bot's own chat.
          const direct = part.ask.messageId !== null;
          rows.push({
            kind: "note",
            id,
            text:
              status === "stopped"
                ? TEAM.halted(name)
                : status === "no-reply"
                  ? (direct ? TEAM.finished : TEAM.noAnswer)(name)
                  : TEAM.notAnswered(name),
          });
          continue;
        }
        case "stopped":
          rows.push({ kind: "note", id, text: stopSaid(part.rows, nameOf) + " " + TEAM.notUndone });
          continue;
      }
    }
    // A later proposal changes what an earlier item shows, so this row can't be cached by item alone.
    if (item.engineLine?.kind === "brief-proposed") {
      const line = item.engineLine;
      const summary = proposalSummary(line, botName, transcript.items);
      rows.push(
        summary
          ? { kind: "engine-line", id: item.id, before: summary.text, path: null, after: "" }
          : { kind: "brief-proposal", id: item.id, line, bot: botName, messageId: item.messageId },
      );
      continue;
    }
    if (item.engineLine?.kind === "bot-proposed") {
      const line = item.engineLine;
      rows.push(
        line.receipt === null && isEarlier(line, transcript.items)
          ? {
              kind: "engine-line",
              id: item.id,
              before: BOT_PROPOSAL_WORDS.earlier(botName, line.name),
              path: null,
              after: "",
            }
          : { kind: "bot-proposal", id: item.id, line, messageId: item.messageId },
      );
      continue;
    }
    const given = reply?.itemId === item.id ? reply.block : -1;
    const steps = item.blocks.flatMap((block) => {
      if (block.kind !== "tool-call") return [];
      const found = index.get(block.callId, item.runId);
      return [
        found?.step,
        found?.run.id,
        found?.run.state,
        found?.run.error,
        found?.run.ending,
        found?.run.origin,
      ];
    });
    const from = incoming.get(item.id);
    const steered = isSteerRow(item, transcript);
    if (item.role === "user") previousUser = item.id;
    const showThinking = ends.showThinking === true && item.role === "assistant";
    const thoughtRun =
      showThinking && !item.runless
        ? (item.blocks
            .flatMap((block) =>
              block.kind === "tool-call" ? [index.get(block.callId, item.runId)?.run] : [],
            )
            .find(Boolean) ?? (previousUser ? started.get(previousUser) : undefined))
        : undefined;
    const read = [
      showThinking,
      thoughtRun,
      given,
      steered,
      from?.message,
      from?.runId,
      link.connected,
      transcript.mcpTools,
      transcript.builtinTools,
      transcript.workspaceRoot,
      botName,
      task.botId,
      ends.on,
      ends.mac,
      ends.noDeviceMark,
      ...steps,
    ];
    rows.push(
      ...itemRows(item, null, read, () =>
        rowsOf(
          item,
          index,
          ctx,
          link,
          given,
          from,
          steered,
          showThinking,
          thoughtRun,
          botName,
          task.botId,
          ends.on,
          ends.mac,
          ends.noDeviceMark,
        ),
      ),
    );
    if (places.incomplete.has(item.id))
      rows.push({ kind: "note", id: `incomplete:${item.id}`, text: ENDING_WORDS.incomplete });
    // The reply's message the live row draws: a steer that joined after its first words stays
    // after it.
    if (item.id === reply?.itemId && liveAt === null) liveAt = rows.length;
  }
  rows.push(...ended(places.before.get(null)));
  // What a run has written, before it lands in history: the run going on, and each run that
  // ended whose reply history holds no row for yet (`replyAwaited`), as the desktop holds them
  // (`heldByEngine`). The row keeps its id as the run ends, so it stays where it was.
  // The running turn's are its own, placed with it (`liveAt`).
  const own: ChatRow[] = [];
  for (const run of transcript.runs) {
    if (run !== active && !replyAwaited(run, transcript.items)) continue;
    const into = run === active ? own : rows;
    if (run.text.trim() === "" || echoesRunError(run.text, run)) continue;
    const streaming =
      run === active && !run.textComplete && link.connected && link.current !== false;
    if (
      ends.showThinking &&
      !run.omittedTools &&
      run.steps.length &&
      run.steps.every((step) => step.kind === "reasoning")
    ) {
      const thought = groupFeed(
        run.steps
          .filter((step) => step.output?.text.trim())
          .map((step) => ({
            type: "reasoning",
            segment: segmentFromStep(step, run.id),
          })),
      )[0];
      if (thought?.type === "thought")
        into.push({
          kind: "thought",
          id: thought.key,
          thought: thought.thought,
          revision: run.reasoningRevision,
        });
    }
    into.push({
      kind: "bot",
      id: `live:${run.id}`,
      text: run.text,
      ...(streaming ? { streaming: true as const } : {}),
      ...(run.cut?.includes("text") ? { cut: "local" as const } : {}),
    });
    // A reply a stop or a failure cut off keeps its text, and says so once (F-433).
    if (replyCutOff(run))
      into.push({ kind: "note", id: `incomplete:live:${run.id}`, text: ENDING_WORDS.incomplete });
  }
  changesBefore(Infinity);
  const running = runningWords(task, transcript, botName, link, scrub);
  if (running) own.push({ kind: "running", id: "running", ...running });
  if (liveAt === null) rows.push(...own);
  else rows.splice(liveAt, 0, ...own);
  if (!ends.serviceCards && openServiceWaits(task).length > 0)
    rows.push({ kind: "event", id: "service-waits", text: CONVERSATION_WORDS.serviceWaits });
  return rows;
}
