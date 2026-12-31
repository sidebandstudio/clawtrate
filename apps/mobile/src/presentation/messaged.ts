// What a message between bots says in a task's chat on iPhone (conversation.md, section 10;
// F-119 to F-126, F-434, F-435, F-437 to F-440, F-469). A bot's `sessions_send` call is the
// sender's Messaged card in the call's place, and the message that started a run in the
// recipient's task is its "Message from" card; one no run started is a "Message from" line. A
// routine's message on the engine is the same row, as "Routine", with no sender (`routineView`). The
// states are core's (`selectMessageCards`, forward only from the last selection) and every word is
// the desktop's (`packages/ui/src/cards/model.ts`). "Open in <bot>" goes only to a task this
// phone lists; otherwise the card says what the desktop's says of such a task. Every text the
// gateway sent is scrubbed whole, as an action's is (`scrubText`, which also finds a credential
// percent-encoded), and a text core cut loses a piece of one at its edges too (`excerpt`), before
// its first line, what VoiceOver says or what Copy takes is read from it. The state is said as it
// is shown: "Last seen working" while the connection is lost. Pure, so the unit tests cover it.

import {
  actionWords,
  BOT_MESSAGE_TOOL,
  GATEWAY_CUT_NOTE,
  OVERSIZED_PLACEHOLDER,
  runWaits,
  selectMessageCards,
  type ApprovalCard,
  type Bot,
  type BotMessageCard,
  type InterSessionMessage,
  type MessageFile,
  type QuestionCard,
  type Run,
  type SelectedCards,
  type Step,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  botFor,
  botMessageIds,
  botMessageKey,
  botMessageNote,
  clockOf,
  conversationLine,
  firstLineOf,
  incomingRaw,
  LIVE_STATES,
  MESSAGED_STATES,
  NOT_LISTED_LINE,
  RECEIVED_STATES,
  receivedNote,
  receivedPending,
  receivedState,
  recipientName,
  recipientPhrase,
  recipientTask,
  ROUTINE,
  routineMessage,
  senderOf,
  sentVerb,
} from "../../../../packages/ui/src/cards/model.ts";
import { cutWords, type CutRef } from "../../../../packages/ui/src/message-words.ts";
import type { RawContent } from "../../../../packages/ui/src/cards/raw.ts";
import { actionKey, viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import { scrubText, type ShownRaw } from "./action-details.ts";
import { createLast } from "./kept.ts";

/** Any credential this device holds, scrubbed out of a text (`Secrets.redact`). */
type Redact = (text: string) => string;

export const updateExchange = (machine: string | undefined) =>
  `Update Clawtrate on ${machine ?? "the computer"} to read this exchange.`;

export const MESSAGED_WORDS = {
  messaged: "Messaged",
  from: "Message from",
  copyMessage: "Copy message",
  copyRaw: "Copy raw",
  /** What the open card says when the call's record has no text. */
  noText: "The gateway's record of this call has no message text.",
  noTextHere: "This call's record has no message text.",
} as const;

/**
 * Whether a call is drawn as its Messaged card: a `sessions_send` whose payload came with the
 * task, which core reads the card from. One whose payload was too long to come with it stays its
 * action's line, whose Raw reads it whole.
 */
export function isMessagedStep(step: Step | undefined): boolean {
  return step?.kind === "tool" && step.toolName === BOT_MESSAGE_TOOL && step.raw !== null;
}

/**
 * What a card's open state is kept under (`view-state.ts`): a Messaged card's under its call's id
 * and run, as the action card it was drawn as before is; a receiving card's under its message's item.
 */
export function messagedKey(
  row: { kind: "messaged"; callId: string; runId: string } | { kind: "received"; itemId: string },
): string {
  return row.kind === "messaged"
    ? viewKeys.call(actionKey({ id: row.callId, runId: row.runId }))
    : `received:${row.itemId}`;
}

/**
 * The task's Messaged cards, each state only moving forward from `previous` by core's own rule
 * (`advanceBotMessageState`), and each card the same object as before while nothing of it changed,
 * so only a card that changed is drawn again.
 */
export function messagedCards(
  transcript: Pick<Transcript, "runs" | "approvals" | "linkedRuns" | "interSession">,
  previous: SelectedCards | undefined,
): SelectedCards {
  const next = selectMessageCards(
    {
      runs: transcript.runs,
      approvals: transcript.approvals,
      linkedRuns: transcript.linkedRuns,
      interSession: transcript.interSession,
    },
    { rawOf: (step) => step.raw, ...(previous ? { previous } : {}) },
  );
  const before = new Map(previous?.botMessages.map((card) => [card.id, card]));
  return {
    ...next,
    botMessages: next.botMessages.map((card) => {
      const was = before.get(card.id);
      return was && JSON.stringify(was) === JSON.stringify(card) ? was : card;
    }),
  };
}

/**
 * One chat's selection of its Messaged cards: made again only when what core reads it from
 * changed, and each time from the last one, so no state moves back while the chat is open.
 */
export function createMessagedCards(): (
  transcript: Pick<Transcript, "runs" | "approvals" | "linkedRuns" | "interSession">,
) => SelectedCards {
  let last: SelectedCards | undefined;
  const select = createLast<SelectedCards>();
  return (transcript) =>
    select(
      [transcript.runs, transcript.approvals, transcript.linkedRuns, transcript.interSession],
      () => (last = messagedCards(transcript, last)),
    );
}

type Tone = "accent" | "warn" | "danger" | null;

/** What came back on an open card: the recipient's live status, its reply, or a sentence. */
export type CameBack =
  | { kind: "requests"; ask: { botId: string; taskKey: string; runId: string } }
  | { kind: "live"; who: Bot; phrase: string }
  | { kind: "reply"; who: Bot; at: string; text: string }
  | { kind: "note"; who: Bot | null; name: string; text: string; error: string | null };

/** Where Raw is read from: the call's payload, or what the engine keeps of an incoming message. */
export type RawSource =
  | {
      kind: "call";
      stepId: string;
      runId: string;
      toolName: string;
      startedAt: number | null;
      endedAt: number | null;
      ids: Array<{ label: string; value: string | null }>;
      error: string | null;
      running: boolean;
      truncated: boolean;
    }
  | { kind: "incoming"; content: RawContent };

/** Where "Open in <bot>" goes, or what a card says instead of a task this phone doesn't list. */
export type OpenIn =
  | { label: string; spoken: string; botId: string; key: string; runId: string | null }
  | { line: string };

export type MessagedView = {
  /** "Messaged" or "Message from". */
  verb: string;
  /** The bot in the name slot: the recipient, or the sender on the receiving side; none for a routine. */
  who: Bot | null;
  /** The message's first line, on the folded card; empty on a "Message from" line. */
  first: string;
  /** The state, with its mark and tone; none on a "Message from" line. */
  state: { mark: string; word: string; tone: Tone } | null;
  /** The line in full, as VoiceOver says it and the sheet is headed. */
  spoken: string;
  /** What was sent: who, "sent" or "asked to send", when, and the text; no row for a line's text alone. */
  sent: {
    who: Bot | null;
    verb: string;
    at: string;
    text: string | null;
    /** The files that went with it, or would have. */
    files?: MessageFile[] | undefined;
  };
  startedKey?: string | undefined;
  back: CameBack | null;
  open: OpenIn | null;
  /** What "Copy message" copies. */
  message: string | null;
  /**
   * The one line the open card shows in place of the exchange: on the engine, which gave neither
   * the message nor a reply, the conversation is in the recipient's task.
   */
  only?: string;
  /** The history item to read when only the start of an incoming message is shown. */
  cutIncomingItem?: string;
  raw: RawSource;
};

/** What a card reads beside its record: the bots, the task's own bot, and what this phone holds. */
export type MessagedEnv = {
  bots: Bot[];
  /** The task's own bot: the sender on a Messaged card, the recipient on a receiving one. */
  bot: Bot | undefined;
  /** Every task's transcript this phone holds, for the recipient's live status. */
  transcripts: Record<string, { runs: Run[] }>;
  /** The connection is lost: live work reads as last seen. */
  lost: boolean;
  /** Whether this phone's task list holds a task. */
  /** Null while the list can't say yet. */
  listed: (botId: string, key: string) => boolean | null;
  mainKey?: (botId: string) => string | null;
  approvals: ApprovalCard[];
  questions: QuestionCard[];
  redact: Redact;
  /** The same for a text core cut to its bound: a credential's piece at its edges goes too. */
  excerpt: Redact;
};

/** A text the gateway sent, scrubbed whole as an action's is; `cut` when core cut it to its bound. */
const scrub = (text: string, env: MessagedEnv, cut = false) =>
  scrubText(cut ? env.excerpt(text) : text, env.redact);

/** A scrubbed text's first line, scrubbed again: without its marks a credential can read whole. */
const firstOf = (text: string | null, env: MessagedEnv) => scrub(firstLineOf(text), env);

const named = (bot: Bot, env: MessagedEnv): Bot => ({ ...bot, name: scrub(bot.name, env) });

const scrubbedFiles = (files: MessageFile[] | undefined, env: MessagedEnv) =>
  files?.map((file) => ({ ...file, name: scrub(file.name, env) }));

function openIn(
  target: { botId: string; key: string } | null,
  name: string,
  runId: string | null,
  env: MessagedEnv,
): OpenIn | null {
  if (!target) return null;
  const main = env.mainKey?.(target.botId) === target.key;
  const listed = main || env.listed(target.botId, target.key);
  if (!listed) return listed === null ? null : { line: NOT_LISTED_LINE };
  return {
    label: `Open in ${name}`,
    spoken: `Open this message in ${name}'s ${main ? "conversation" : "task"}`,
    ...target,
    runId,
  };
}

/** The sender's Messaged card for one call, in the desktop's words. */
export function messagedView(
  card: BotMessageCard,
  step: Step | undefined,
  run: Run | undefined,
  env: MessagedEnv,
  waiting = false,
): MessagedView {
  const key = botMessageKey(card);
  const recipientId = card.recipient.agentId;
  const mainKey =
    recipientId && card.recipient.sessionKey === null && card.recipient.label === null
      ? env.mainKey?.(recipientId)
      : null;
  const target =
    recipientTask(card) ?? (recipientId && mainKey ? { botId: recipientId, key: mainKey } : null);
  const recipient = recipientName(card, env.bots);
  const recipientBot = named(botFor(env.bots, recipient.id, recipient.name), env);
  const sender = named(env.bot ?? botFor(env.bots, null, "The bot"), env);
  const [mark, word, tone] = MESSAGED_STATES[waiting ? "recipient-waiting" : key];
  // The call's payload is kept whole or not at all (`isMessagedStep`), so its texts aren't cut; an
  // error may be the step's own, which core may have cut, so it is scrubbed as a run's ending is.
  const text = card.text === null ? null : scrub(card.text, env);
  const error = card.error === null ? null : scrub(card.error, env, true);
  const first = firstOf(text, env);
  const shown = waiting
    ? actionWords.STATE_WORDS.waitingForYou
    : env.lost && LIVE_STATES.has(key)
      ? `Last seen ${word.toLowerCase()}`
      : word;
  // The engine's call (`Step.messaged`) gave neither the message nor a reply, as the desktop's card.
  const engine = step?.messaged !== undefined;
  const onlyTask = engine && !waiting && text === null && card.reply === null;
  let back: CameBack;
  if (waiting && target && card.recipientRunId) {
    back = {
      kind: "requests",
      ask: { botId: target.botId, taskKey: target.key, runId: card.recipientRunId },
    };
  } else if (key === "working") {
    const at = recipientPhrase(env.transcripts, card.recipient.sessionKey, card.recipientRunId);
    const phrase = at === null ? null : scrub(at, env, true);
    back = {
      kind: "live",
      who: recipientBot,
      phrase: env.lost ? `Last seen ${(phrase ?? "working").toLowerCase()}` : (phrase ?? "Working"),
    };
  } else if (key === "replied" && card.reply) {
    back = {
      kind: "reply",
      who: recipientBot,
      at: card.resultAt === null ? "" : clockOf(card.resultAt),
      text: scrub(card.reply.text, env),
    };
  } else {
    const names = { sender: sender.name, recipient: recipientBot.name, task: null };
    back = {
      kind: "note",
      who: recipientBot,
      name: recipientBot.name,
      text: botMessageNote(key, { ...card, error }, names, env.approvals, run),
      error: (key === "failed" || key === "recipient-failed") && error ? error : null,
    };
  }
  return {
    verb: MESSAGED_WORDS.messaged,
    who: recipientBot,
    first,
    state: { mark, word: shown, tone },
    spoken: first
      ? `Messaged ${recipientBot.name}: ${first} ${shown}.`
      : `Messaged ${recipientBot.name}. ${shown}.`,
    sent: {
      who: sender,
      verb: sentVerb(key),
      at: clockOf(card.requestedAt),
      text,
      files: scrubbedFiles(card.files, env),
    },
    startedKey:
      engine && recipient.id !== null && card.recipient.source === "result"
        ? (card.recipient.sessionKey ?? undefined)
        : undefined,
    back,
    open: openIn(target, recipientBot.name, mainKey ? null : card.recipientRunId, env),
    message: text,
    ...(onlyTask ? { only: conversationLine(recipientBot.name, card.unavailable) } : {}),
    raw: {
      kind: "call",
      stepId: card.stepId,
      runId: card.runId,
      toolName: step?.toolName ?? BOT_MESSAGE_TOOL,
      startedAt: card.requestedAt,
      endedAt: card.endedAt,
      ids: botMessageIds(card, engine),
      error: step?.status === "failed" ? error : null,
      running: step ? step.status === "running" || step.status === "waiting" : false,
      truncated: step?.truncated ?? false,
    },
  };
}

function incomingBlocks(item: TranscriptItem, itemId: string) {
  const row = itemId.slice(0, itemId.lastIndexOf(":"));
  return item.blocks.flatMap((block) =>
    block.kind === "text" &&
    (item.role === "user"
      ? item.messageId === row || (!item.messageId && item.id === itemId)
      : block.messageId === row || (!block.messageId && item.id === itemId))
      ? [block]
      : [],
  );
}

function incomingExcerpt(message: InterSessionMessage, item: TranscriptItem | undefined) {
  const clipped = item
    ? incomingBlocks(item, message.itemId).some((block) => block.clipped)
    : false;
  const text =
    clipped && message.text.endsWith(GATEWAY_CUT_NOTE)
      ? message.text.slice(0, -GATEWAY_CUT_NOTE.length)
      : message.text;
  return { text, clipped, cut: clipped || message.cut?.includes("text") === true };
}

type IncomingMessageRef = { role: "incoming"; text: string; cut: CutRef };

/** The cut incoming message as a whole-history read can name it. */
export function incomingMessageOf(
  transcript: Transcript,
  itemId: string,
): IncomingMessageRef | null {
  const message = transcript.interSession.find((each) => each.itemId === itemId);
  const item = transcript.items.find((each) => each.id === itemId);
  if (!message || !item) return null;
  const shown = incomingExcerpt(message, item);
  return shown.cut
    ? {
        role: "incoming",
        text: shown.text,
        cut: { itemId, clipped: shown.clipped },
      }
    : null;
}

/** Recover only the incoming row's words, using the same join as interSessionMessages. */
export async function wholeIncomingText(
  shown: IncomingMessageRef,
  reads: {
    read(itemId: string): Promise<TranscriptItem | null>;
    readonly engine?: boolean | undefined;
  },
): Promise<string> {
  const words = cutWords(reads.engine);
  const item = await reads.read(shown.cut.itemId);
  const blocks = item ? incomingBlocks(item, shown.cut.itemId) : [];
  const text = blocks.map((block) => block.text).join("");
  if (blocks.length === 0) throw new Error(words.gone);
  if (blocks.some((block) => block.clipped)) throw new Error(words.gatewayCut);
  if (!text.startsWith(shown.text) && !(shown.cut.clipped && shown.text === OVERSIZED_PLACEHOLDER))
    throw new Error(words.gone);
  return text;
}

/**
 * A message from another bot in this task: the "Message from" card of the run it started here, with
 * that run's state, or, when it started none, the line that opens to its text.
 */
export function receivedView(
  message: InterSessionMessage,
  run: Run | undefined,
  env: MessagedEnv,
  item?: TranscriptItem,
): MessagedView {
  const sender = senderOf(message, env.bots);
  const who = named(botFor(env.bots, sender.id, sender.name), env);
  const raw: RawSource = { kind: "incoming", content: incomingRaw(message, run) };
  const shownMessage = incomingExcerpt(message, item);
  const text = scrub(shownMessage.text, env, shownMessage.cut);
  const cut = shownMessage.cut ? { cutIncomingItem: message.itemId } : {};
  if (!run)
    return {
      verb: MESSAGED_WORDS.from,
      who,
      first: "",
      state: null,
      spoken: `Message from ${who.name}`,
      sent: { who: null, verb: "", at: "", text, files: scrubbedFiles(message.files, env) },
      back: null,
      open: null,
      message: text,
      ...cut,
      raw,
    };
  const state = receivedState(run);
  const [mark, stateWord, tone] = RECEIVED_STATES[state];
  const asked = state === "waiting" ? runWaits(run, env) : undefined;
  const waits = asked && scrub(asked, env);
  const word = waits ?? stateWord;
  const first = firstOf(text, env);
  const shown = env.lost && state === "working" ? "Last seen working" : word;
  const me = scrub(env.bot?.name ?? "This bot", env);
  const pending = receivedPending(state, run, env.approvals, env.questions);
  // The run's error, which core may have cut to its bound, as a run's ending says it.
  const failure = run.error && { ...run.error, message: scrub(run.error.message, env, true) };
  return {
    verb: MESSAGED_WORDS.from,
    who,
    first,
    state: { mark, word: shown, tone },
    spoken: `Message from ${who.name}: ${first} ${shown}.`,
    sent: {
      who,
      verb: "sent",
      at: clockOf(message.timestamp),
      text,
      files: scrubbedFiles(message.files, env),
    },
    back:
      state === "queued" || state === "working"
        ? null
        : {
            kind: "note",
            who: env.bot ? named(env.bot, env) : null,
            name: me,
            text: receivedNote(state, me, pending?.kind ?? null, { error: failure }, waits),
            error: null,
          },
    open:
      message.sourceSessionKey && sender.id
        ? openIn({ botId: sender.id, key: message.sourceSessionKey }, who.name, null, env)
        : null,
    message: text,
    ...cut,
    raw,
  };
}

/**
 * A routine's message on the engine (`sender` `check-in`, #2474): the receiving row, with "Routine"
 * in the place of "Message from <bot>", its words with no sender, and no avatar, as the desktop's
 * (`ReceivedCardView`'s `routine`). It is never the person's.
 */
export function routineView(
  item: TranscriptItem,
  run: Run | undefined,
  env: MessagedEnv,
): MessagedView {
  const view = receivedView(routineMessage(item), run, env, item);
  // With no run of its own yet, the desktop's row still says its instruction and its run's state,
  // not known yet (`receivedState`), where a "Message from" line says neither.
  const [mark, word, tone] = RECEIVED_STATES[receivedState(run)];
  const state = view.state ?? { mark, word, tone };
  const first = view.first || firstOf(view.sent.text, env);
  return {
    ...view,
    verb: ROUTINE,
    who: null,
    first,
    state,
    spoken: `${ROUTINE}: ${first} ${state.word}.`,
    sent: { who: null, verb: "", at: "", text: view.sent.text },
  };
}

/** What "Copy raw" copies: Raw as it shows, each part under its label; none until it has loaded. */
export function rawToCopy(raw: ShownRaw): string | null {
  if (raw.state !== "loaded") return null;
  return raw.parts
    .map((part) => {
      switch (part.type) {
        case "note":
        case "running":
          return part.text;
        case "tool":
          return `${part.label}: ${part.name}`;
        case "missing":
          return `${part.label}: ${part.text}`;
        case "block":
          return `${part.label}\n${part.text}`;
        case "values":
          return [part.label, ...part.rows.map((row) => `${row.label}: ${row.value}`)].join("\n");
      }
    })
    .join("\n\n");
}

/**
 * The view last given under each key, kept while a new one says the same: a card is drawn again
 * only when what it shows changed, not each time the run that it reads streams. Each draw of the
 * chat starts a frame, the function this returns, which keeps only the views it was given, so a
 * card gone from the chat is let go, as its drawn row is (`createDrawn`).
 */
export function createSameView(): () => (key: string, view: MessagedView) => MessagedView {
  type Kept = { said: string; view: MessagedView };
  let kept = new Map<string, Kept>();
  return () => {
    const last = kept;
    kept = new Map();
    return (key, view) => {
      const said = JSON.stringify(view);
      const found = last.get(key) ?? kept.get(key);
      const now = found?.said === said ? found : { said, view };
      kept.set(key, now);
      return now.view;
    };
  };
}

/** Persistent variant of `createSameView` for lazy virtualized row rendering, pruned by `keep`/`clear`. */
export function createKeyedView(): {
  same: (key: string, view: MessagedView) => MessagedView;
  keep: (keys: ReadonlySet<string>) => void;
  clear: () => void;
} {
  type Kept = { said: string; view: MessagedView };
  const kept = new Map<string, Kept>();
  return {
    same(key, view) {
      const said = JSON.stringify(view);
      const found = kept.get(key);
      const now = found?.said === said ? found : { said, view };
      kept.set(key, now);
      return now.view;
    },
    keep(keys) {
      for (const key of kept.keys()) if (!keys.has(key)) kept.delete(key);
    },
    clear() {
      kept.clear();
    },
  };
}
