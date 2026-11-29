// What a message between bots says in a task's chat on iPhone (conversation.md, section 10;
// F-119 to F-126, F-434, F-435, F-437 to F-440, F-469). A bot's `sessions_send` call is the
// sender's Messaged card in the call's place, and the message that started a run in the
// recipient's task is its "Message from" card; one no run started is a "Message from" line. The
// states are core's (`selectMessageCards`, forward only from the last selection) and every word is
// the desktop's (`packages/ui/src/cards/model.ts`). "Open in <bot>" goes only to a task this
// phone lists; otherwise the card says what the desktop's says of such a task. What the gateway
// sent is scrubbed of this device's credentials before it is shown, spoken or copied. Pure, so the
// unit tests cover it.

import {
  BOT_MESSAGE_TOOL,
  selectMessageCards,
  type ApprovalCard,
  type Bot,
  type BotMessageCard,
  type InterSessionMessage,
  type QuestionCard,
  type Run,
  type SelectedCards,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import {
  botFor,
  botMessageIds,
  botMessageKey,
  botMessageNote,
  clockOf,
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
  senderOf,
  sentVerb,
} from "../../../../packages/ui/src/cards/model.ts";
import type { RawContent } from "../../../../packages/ui/src/cards/raw.ts";
import { viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import type { ShownRaw } from "./action-details.ts";
import { createLast } from "./kept.ts";

/** Any credential this device holds, scrubbed out of a text (`Secrets.redact`). */
type Redact = (text: string) => string;

export const MESSAGED_WORDS = {
  messaged: "Messaged",
  from: "Message from",
  copyMessage: "Copy message",
  copyRaw: "Copy raw",
  /** What the open card says when the call's record has no text. */
  noText: "The gateway's record of this call has no message text.",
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
 * What a card's open state is kept under (`view-state.ts`): a Messaged card's under its call's id,
 * as the action card it was drawn as before is; a receiving card's under its message's item.
 */
export function messagedKey(
  row: { kind: "messaged"; callId: string } | { kind: "received"; itemId: string },
): string {
  return row.kind === "messaged" ? viewKeys.call(row.callId) : `received:${row.itemId}`;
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
  | { kind: "live"; who: Bot; phrase: string }
  | { kind: "reply"; who: Bot; at: string; text: string }
  | { kind: "note"; who: Bot | null; name: string; text: string; error: string | null };

/** Where Raw is read from: the call's payload, or what the engine keeps of an incoming message. */
export type RawSource =
  | {
      kind: "call";
      stepId: string;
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
  /** The bot in the name slot: the recipient, or the sender on the receiving side. */
  who: Bot;
  /** The message's first line, on the folded card; empty on a "Message from" line. */
  first: string;
  /** The state, with its mark and tone; none on a "Message from" line. */
  state: { mark: string; word: string; tone: Tone } | null;
  /** The line in full, as VoiceOver says it and the sheet is headed. */
  spoken: string;
  /** What was sent: who, "sent" or "asked to send", when, and the text; no row for a line's text alone. */
  sent: { who: Bot | null; verb: string; at: string; text: string | null };
  back: CameBack | null;
  open: OpenIn | null;
  /** What "Copy message" copies. */
  message: string | null;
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
  listed: (botId: string, key: string) => boolean;
  approvals: ApprovalCard[];
  questions: QuestionCard[];
  redact: Redact;
};

const named = (bot: Bot, redact: Redact): Bot => ({ ...bot, name: redact(bot.name) });

function openIn(
  target: { botId: string; key: string } | null,
  name: string,
  runId: string | null,
  env: MessagedEnv,
): OpenIn | null {
  if (!target) return null;
  if (!env.listed(target.botId, target.key)) return { line: NOT_LISTED_LINE };
  return {
    label: env.redact(`Open in ${name}`),
    spoken: env.redact(`Open this message in ${name}'s task`),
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
): MessagedView {
  const { redact } = env;
  const key = botMessageKey(card);
  const recipient = recipientName(card, env.bots);
  const recipientBot = named(botFor(env.bots, recipient.id, recipient.name), redact);
  const sender = env.bot ?? botFor(env.bots, null, "The bot");
  const [mark, word, tone] = MESSAGED_STATES[key];
  const first = firstLineOf(card.text);
  let back: CameBack;
  if (key === "working") {
    const phrase = recipientPhrase(env.transcripts, card.recipient.sessionKey, card.recipientRunId);
    back = {
      kind: "live",
      who: recipientBot,
      phrase: redact(
        env.lost ? `Last seen ${(phrase ?? "working").toLowerCase()}` : (phrase ?? "Working"),
      ),
    };
  } else if (key === "replied" && card.reply) {
    back = {
      kind: "reply",
      who: recipientBot,
      at: card.resultAt === null ? "" : clockOf(card.resultAt),
      text: redact(card.reply.text),
    };
  } else {
    const names = { sender: sender.name, recipient: recipient.name, task: null };
    back = {
      kind: "note",
      who: recipientBot,
      name: recipientBot.name,
      text: redact(botMessageNote(key, card, names, env.approvals, run)),
      error:
        (key === "failed" || key === "recipient-failed") && card.error ? redact(card.error) : null,
    };
  }
  return {
    verb: MESSAGED_WORDS.messaged,
    who: recipientBot,
    first: redact(first),
    state: {
      mark,
      word: env.lost && LIVE_STATES.has(key) ? `Last seen ${word.toLowerCase()}` : word,
      tone,
    },
    spoken: redact(`Messaged ${recipient.name}: ${first} ${word}.`),
    sent: {
      who: named(sender, redact),
      verb: sentVerb(key),
      at: clockOf(card.requestedAt),
      text: card.text === null ? null : redact(card.text),
    },
    back,
    open: openIn(recipientTask(card), recipient.name, card.recipientRunId, env),
    message: card.text === null ? null : redact(card.text),
    raw: {
      kind: "call",
      stepId: card.stepId,
      toolName: step?.toolName ?? BOT_MESSAGE_TOOL,
      startedAt: card.requestedAt,
      endedAt: card.endedAt,
      ids: botMessageIds(card),
      error: step?.status === "failed" && card.error ? redact(card.error) : null,
      running: step ? step.status === "running" || step.status === "waiting" : false,
      truncated: step?.truncated ?? false,
    },
  };
}

/**
 * A message from another bot in this task: the "Message from" card of the run it started here, with
 * that run's state, or, when it started none, the line that opens to its text.
 */
export function receivedView(
  message: InterSessionMessage,
  run: Run | undefined,
  env: MessagedEnv,
): MessagedView {
  const { redact } = env;
  const sender = senderOf(message, env.bots);
  const who = named(botFor(env.bots, sender.id, sender.name), redact);
  const raw: RawSource = { kind: "incoming", content: incomingRaw(message, run) };
  const text = redact(message.text);
  if (!run)
    return {
      verb: MESSAGED_WORDS.from,
      who,
      first: "",
      state: null,
      spoken: redact(`Message from ${sender.name}`),
      sent: { who: null, verb: "", at: "", text },
      back: null,
      open: null,
      message: text,
      raw,
    };
  const state = receivedState(run);
  const [mark, word, tone] = RECEIVED_STATES[state];
  const first = firstLineOf(message.text);
  const me = env.bot?.name ?? "This bot";
  const pending = receivedPending(state, run, env.approvals, env.questions);
  return {
    verb: MESSAGED_WORDS.from,
    who,
    first: redact(first),
    state: { mark, word: env.lost && state === "working" ? "Last seen working" : word, tone },
    spoken: redact(`Message from ${sender.name}: ${first} ${word}.`),
    sent: { who, verb: "sent", at: clockOf(message.timestamp), text },
    back:
      state === "working"
        ? null
        : {
            kind: "note",
            who: env.bot ? named(env.bot, redact) : null,
            name: redact(me),
            text: redact(receivedNote(state, me, pending?.kind ?? null, run)),
            error: null,
          },
    open:
      message.sourceSessionKey && sender.id
        ? openIn({ botId: sender.id, key: message.sourceSessionKey }, sender.name, null, env)
        : null,
    message: text,
    raw,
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
 * only when what it shows changed, not each time the run that it reads streams.
 */
export function createSameView(): (key: string, view: MessagedView) => MessagedView {
  const last = new Map<string, { said: string; view: MessagedView }>();
  return (key, view) => {
    const said = JSON.stringify(view);
    const found = last.get(key);
    if (found?.said === said) return found.view;
    last.set(key, { said, view });
    return view;
  };
}
