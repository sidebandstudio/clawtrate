// The Messaged cards (conversation.md sections 10 and 11): one card for each
// message a bot sends to another bot or to T3 Code, drawn only from the bot's
// own tool events as the engine reads them. No state claims more than an
// event established, and the app makes no connection to T3 Code.

import {
  runWaits,
  type Bot,
  type BotMessageCard,
  type InterSessionMessage,
  type Run,
  type T3CodeCard,
  type Task,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnimationEvent,
  type ReactNode,
  type Ref,
} from "react";
import { scrollToMessage } from "../reading-line.ts";
import { Avatar, type FaceState } from "../Avatar.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { dueAndWait, RUN_WAIT_WORDS, WORKS_ON_WORDS } from "../bots/works-on-words.ts";
import { SettingLinkButton } from "../bots/SettingLink.tsx";
import { currentRun } from "../live.ts";
import { Markdown } from "../Markdown.tsx";
import { BotRequests, useOpenWhile, WAITING_WORD } from "./BotRequests.tsx";
import { CardThoughtContext, useCardEnv, useStepHandover, type CardEnv } from "./context.tsx";
import {
  botFor,
  botMessageIds,
  botMessageKey,
  botLine,
  botMessageNote,
  messagingRefused,
  callRaw,
  clockOf as clock,
  conversationLine,
  firstLineOf,
  incomingRaw,
  listedTask,
  noBriefNote,
  LIVE_STATES,
  MESSAGED_STATES,
  RECEIVED_STATES,
  receivedNote,
  receivedLine,
  receivedPending,
  receivedState,
  recipientName,
  ROUTINE,
  recipientPhrase,
  recipientTask,
  senderOf,
  sentVerb,
  spokenLine,
  T3_KEYS,
  t3Chips,
  t3Note,
  t3Sent,
  t3Word,
  waitsHere,
  type MessagedKey,
} from "./model.ts";
import { CUT_WORDS } from "../message-words.ts";
import { actionKey } from "../actions/view-state.ts";
import { fileSender } from "../work/file-sender.ts";
import { WorkLinksContext } from "../work/links.tsx";
import { CardExchangeReader, type CardExchange } from "./exchange.ts";
import { losesWords } from "./kept-words.ts";
import { MessageFiles } from "./MessageFiles.tsx";
import { cardDomId } from "./placement.ts";
import { AgentMark, CardFoot, ChevronIcon, CodeBlock, Glyph, useRawDisclosure } from "./parts.tsx";
import type { StepRawState } from "./useCards.ts";

/** The state word with its mark; "Last seen …" for live work while the connection is lost. */
function StateWord({ state, word, lost }: { state: MessagedKey; word: string; lost: boolean }) {
  const [mark, , tone] = MESSAGED_STATES[state];
  const text = lost && LIVE_STATES.has(state) ? `Last seen ${word.toLowerCase()}` : word;
  return (
    <span className="state" data-state={state} data-tone={tone ?? undefined}>
      <Glyph state={mark} />
      {text}
    </span>
  );
}

/** A bot's message, drawn as a reply in the chat is, or as written when a reply would drop part of it. */
export function MessageWords({ text }: { text: string }) {
  const asWritten = useMemo(() => losesWords(text), [text]);
  return asWritten ? text : <Markdown text={text} reply />;
}

/** `MessageWords` in a card: in a closed one the text as written, so its Markdown isn't read. */
export function BotWords({ text, open }: { text: string; open: boolean }) {
  return <div className="exchange-text">{open ? <MessageWords text={text} /> : text}</div>;
}

function SentItem({
  sender,
  lead = <Avatar bot={sender} />,
  verb,
  at,
  text,
  open,
  cut,
  chips,
}: {
  sender: Bot;
  /** Its picture, where it is no bot's. */
  lead?: ReactNode;
  /** "sent" only where an event established the message went; otherwise what the bot did. */
  verb: string;
  at: number | null;
  text: string | null;
  /** Whether the card it is in is open. */
  open: boolean;
  /** Only the start of the message is in `text`. */
  cut?: boolean;
  chips?: ReactNode;
}) {
  return (
    <li className="exchange-item">
      {lead}
      <div>
        <div className="exchange-meta">
          <b>{sender.name}</b>
          <span>{verb}</span>
          {at !== null && <time>{clock(at)}</time>}
        </div>
        {text !== null ? (
          text !== "" && <BotWords text={text} open={open} />
        ) : (
          <p className="exchange-note">The gateway's record of this call has no message text.</p>
        )}
        {cut && <p className="exchange-note">{CUT_WORDS.notice}</p>}
        {chips}
      </div>
    </li>
  );
}

export function NoteItem({
  lead,
  who,
  children,
}: {
  lead: ReactNode;
  who: string;
  children: ReactNode;
}) {
  return (
    <li className="exchange-item">
      {lead}
      <div>
        <div className="exchange-meta">
          <b>{who}</b>
        </div>
        {children}
      </div>
    </li>
  );
}

// "Messaged <bot>" -----------------------------------------------------------------

export function BotMessageCardView({
  card,
  task = null,
  read,
}: {
  card: BotMessageCard;
  /**
   * The task the result's session key names, when this connection's list holds it as started from
   * this conversation: a follow-up to the bot's own task reads "Sent to <title>" and opens it (F-587).
   */
  task?: Task | null;
  read: StepRawState;
}) {
  const thought = useContext(CardThoughtContext);
  const env = useCardEnv();
  const raw = useRawDisclosure(read.load);
  const run = env.runOf(card.runId);
  const step = run?.steps.find((each) => each.id === card.stepId);
  const key = botMessageKey(card);
  const recipient = recipientName(card, env.bots);
  const recipientBot = botFor(env.bots, recipient.id, recipient.name);
  const sender = env.bot ?? botFor(env.bots, null, "The bot");
  const lost = env.connection.status !== "connected";
  // On the engine, the message, its reply and whether these two said more here come from its record.
  const engine = env.connection.engine === true;
  const started = engine && card.recipient.source === "result" ? card.recipient.sessionKey : null;
  const tasksByBot = useClawtrateSelector((state) => state.tasksByBot);
  const theirs = tasksByBot[recipient.id ?? ""]?.find((each) => each.key === started);
  // The run this message went to waits on the person: it is answered here, in any chat.
  const waiting = waitsHere(card, theirs, env.transcript);
  const shown = waiting ? "recipient-waiting" : key;
  const line = botLine(shown, lost, task !== null);
  const word = waiting ? WAITING_WORD : line.word;
  // Lands only when the state moves on from in flight, not when the connection drops.
  const landed = useLanded(LIVE_STATES.has(shown));
  const first = firstLineOf(card.text);
  const openExchange = useContext(WorkLinksContext)?.openExchange;
  const { ref, open } = useOpenWhile(waiting, env.taskKey, `messaged:${card.id}`);
  // The way beside the folded line went with the keyboard on it: the line has it.
  const wayLeft = useRef(false);
  const beside = useCallback(
    (way: HTMLButtonElement | null) => () => {
      // Still on the page here.
      if (document.activeElement === way) wayLeft.current = true;
    },
    [],
  );
  useLayoutEffect(() => {
    if (!wayLeft.current) return;
    wayLeft.current = false;
    // Moved on already, it is left where it went.
    const now = document.activeElement;
    if (now !== null && now !== document.body && now.isConnected) return;
    ref.current?.querySelector<HTMLElement>(":scope > summary")?.focus({ preventScroll: true });
  });
  const [exchange, setExchange] = useState<CardExchange | null>(null);
  const { asked, reply, more = false } = exchange ?? {};
  // Said of a folded card too, so it opens on this and not on a line the answer then replaces.
  const reading = !lost && recipient.id !== null && started !== null && !exchange;
  const text = asked?.text ?? card.text;
  const cut = asked ? asked.cut === true : card.textCut === true;
  // The engine gave neither the message nor a reply: the conversation is in the recipient's task.
  const onlyTask =
    engine &&
    !waiting &&
    text === null &&
    card.reply === null &&
    !reply &&
    !reading &&
    (key === "sent" || key === "replied");
  const domId = cardDomId({ kind: "bot-message", id: card.id });
  const names = { sender: sender.name, recipient: recipient.name, task: task?.title ?? null };

  const replied = reply && (
    <SentItem
      sender={recipientBot}
      verb="replied"
      at={reply.at}
      text={reply.text}
      open={open}
      cut={reply.cut === true}
      chips={
        <MessageFiles
          taskKey={env.taskKey}
          files={reply.files}
          sender={fileSender(recipient.id, card.recipient.label)}
          sentAt={reply.at}
        />
      }
    />
  );

  let cameBack: ReactNode;
  if (waiting) {
    // A question can stay open after its run replied, so the reply shows above it. Both are the first
    // run's while no client may ask for a retry (`COMMAND_SCOPES`), the only other run of a message.
    cameBack = (
      <>
        {replied}
        <NoteItem lead={<Avatar bot={recipientBot} state="waiting" />} who={recipient.name}>
          {open && (
            <BotRequests
              taskKey={started!}
              bot={recipientBot}
              env={env}
              runId={card.recipientRunId!}
            />
          )}
        </NoteItem>
      </>
    );
  } else if (key === "working") {
    const phrase = recipientPhrase(env.transcripts, card.recipient.sessionKey, card.recipientRunId);
    cameBack = (
      <li className="exchange-item" data-testid="recipient-live">
        <span className="exchange-presence">
          <Avatar bot={recipientBot} />
          <Glyph state="working" />
        </span>
        <div>
          <div className="exchange-meta exchange-live">
            <b>{recipient.name}</b>
            <span>
              · {lost ? `Last seen ${(phrase ?? "working").toLowerCase()}` : (phrase ?? "Working")}
            </span>
          </div>
        </div>
      </li>
    );
  } else if (replied) {
    cameBack = replied;
  } else if (reading && key === "replied" && !card.reply) {
    cameBack = (
      <NoteItem lead={<Avatar bot={recipientBot} />} who={recipient.name}>
        <p className="exchange-note" role="status">
          Loading messages…
        </p>
      </NoteItem>
    );
  } else if (key === "replied" && card.reply) {
    cameBack = (
      <li className="exchange-item">
        <Avatar bot={recipientBot} />
        <div>
          <div className="exchange-meta">
            <b>{recipient.name}</b>
            <span>replied</span>
            {card.resultAt !== null && <time>{clock(card.resultAt)}</time>}
          </div>
          <BotWords text={card.reply.text} open={open} />
        </div>
      </li>
    );
  } else {
    cameBack = (
      <NoteItem lead={<Avatar bot={recipientBot} />} who={recipient.name}>
        <p className="exchange-note">
          {botMessageNote(key, card, names, env.transcript.approvals, run)}
        </p>
        {key === "refused" &&
          messagingRefused(card) &&
          engine &&
          !lost &&
          env.connection.canManage &&
          !env.connection.onlyReads &&
          env.connection.gatewayId &&
          recipient.id &&
          env.bot &&
          (recipientBot.closedTo === "all" || recipientBot.closedTo?.includes(env.bot.id)) && (
            <SettingLinkButton
              link={{ engine: env.connection.gatewayId, part: "messages", botId: recipient.id }}
            />
          )}
        {(key === "failed" || key === "recipient-failed") && card.error && (
          <CodeBlock label="Error" text={card.error} copy="error" tone="danger" />
        )}
      </NoteItem>
    );
  }

  const opens = recipientTask(card);
  const canOpen = opens !== null && env.openTask !== null;
  // A follow-up to a task the bot started names that task, not the bot.
  const target = task ? task.title : recipient.name;
  const [, , tone] = MESSAGED_STATES[shown];
  const openTheirs = (from: Element) => {
    rememberReturn(env.taskKey, env.bot?.id ?? null, domId, from);
    arriveAt(card.recipient.sessionKey!, card.recipientRunId);
    if (task) env.openTask!(task.botId, task.key);
    else env.openTask!(opens!.botId, opens!.key);
  };

  const canNavigate = canOpen || (task !== null && env.openTask !== null);
  const openButton = (way?: Ref<HTMLButtonElement>) =>
    canNavigate && (
      <button
        ref={way}
        type="button"
        className="button"
        data-size="sm"
        title={task ? undefined : `Open in ${recipient.name}`}
        aria-label={task ? `Open ${task.title}` : `Open this message in ${recipient.name}'s task`}
        onClick={(event) => openTheirs(event.currentTarget)}
      >
        {task ? `Open ${task.title}` : `Open in ${recipient.name}`}
      </button>
    );

  // One short line in the conversation, centred, that names the recipient; opened, the exchange.
  // While the message is in flight the recipient's Clawling works and a sweep crosses the line;
  // when an event confirms where it went, the motion ends and the Clawling lands.
  const receipt = (
    <details
      ref={ref}
      className="peer-line"
      open={open}
      data-target="bot"
      data-call={card.toolCallId ?? undefined}
      data-call-run={card.runId}
      data-state={shown}
      data-connection={lost ? "lost" : undefined}
      data-live={line.live ? "" : undefined}
      data-landed={landed.on ? "" : undefined}
      id={domId}
      data-testid="messaged-card"
    >
      <LineSummary
        bot={recipientBot}
        face={waiting ? "waiting" : line.live ? "working" : "idle"}
        verb={line.verb}
        who={target}
        first={first}
        word={word}
        tone={tone}
        name={spokenLine(`${line.verb} ${target}`, first, waiting ? WAITING_WORD : line.name)}
        onLanded={landed.end}
      />
      {open && recipient.id !== null && started !== null && (
        <CardExchangeReader
          taskKey={env.taskKey}
          botId={recipient.id}
          startedKey={started}
          onRead={setExchange}
        />
      )}
      <div className="card peer-line-body">
        <CardFoot
          disclosure={raw}
          raw={callRaw(
            read,
            {
              toolName: step?.toolName ?? "sessions_send",
              startedAt: card.requestedAt,
              endedAt: card.endedAt,
            },
            botMessageIds(card, step?.messaged !== undefined),
            step?.status === "failed" ? card.error : null,
            step ? step.status === "running" || step.status === "waiting" : false,
            step?.truncated ?? false,
            // A gateway's call has the message in its arguments; the engine keeps none.
            card.engine && !cut ? text : null,
          )}
        >
          {key === "approval" && card.approvalId && (
            <button
              type="button"
              className="link-button"
              aria-label="Show the approval for this message"
              onClick={() => focusCard(cardDomId({ kind: "approval", id: card.approvalId! }))}
            >
              Show the approval
            </button>
          )}
          {openButton()}
          {more && openExchange && recipient.id !== null && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={(event) =>
                openExchange({
                  taskKey: env.taskKey,
                  me: { id: sender.id, name: sender.name },
                  other: { id: recipient.id!, name: recipient.name },
                  openTask: canNavigate ? openTheirs : null,
                  opener: event.currentTarget,
                  cardId: domId,
                })
              }
            >
              Open full exchange
            </button>
          )}
        </CardFoot>
        {thought && <div className="action-thought">{thought}</div>}
        {onlyTask ? (
          <p className="exchange-note">{conversationLine(recipient.name, card.unavailable)}</p>
        ) : (
          <ol className="exchange">
            {(text !== null || !card.engine) && (
              <SentItem
                sender={sender}
                verb={sentVerb(key)}
                at={asked?.at ?? card.requestedAt}
                text={text}
                open={open}
                cut={cut}
                chips={
                  <MessageFiles
                    taskKey={env.taskKey}
                    files={asked?.files ?? card.files}
                    sender={env.bot ? { id: env.bot.id } : null}
                    sentAt={asked?.at ?? card.requestedAt}
                  />
                }
              />
            )}
            {cameBack}
          </ol>
        )}
        {reply && card.unavailable && (
          <p className="exchange-note">{conversationLine(recipient.name, card.unavailable)}</p>
        )}
      </div>
    </details>
  );

  if (!card.engine) return receipt;
  // Keep the disclosure mounted as the send settles. Only a bound run has an exact arrival.
  const shortcut =
    !open && (shown === "sent" || shown === "replied") && !task && card.recipientRunId !== null;
  return (
    <div className="peer-line peer-send">
      {receipt}
      {shortcut && openButton(beside)}
    </div>
  );
}

/** The folded line of a message between bots: a Clawling, the verb, who, the first line, the state. */
export function LineSummary({
  bot,
  mark,
  face,
  verb,
  who,
  first,
  word,
  tone,
  name,
  onLanded,
}: {
  bot: Bot;
  /** The sender's own mark, where it is no bot. */
  mark?: ReactNode;
  face: FaceState;
  verb: string;
  who: string;
  first: string;
  word: string | null;
  tone: "accent" | "warn" | "danger" | null;
  /** The line's accessible name. */
  name: string;
  onLanded: (event: AnimationEvent) => void;
}) {
  return (
    <summary aria-label={name} title={first} onAnimationEnd={onLanded}>
      {mark ?? <Avatar bot={bot} state={face} />}
      <span className="peer-line-verb">{verb}</span>
      <span className="peer-line-who" title={who}>
        {who}
      </span>
      {first && <span className="peer-line-first">{first}</span>}
      {word && (
        <span className="state" data-tone={tone ?? undefined}>
          {word}
        </span>
      )}
      <ChevronIcon className="chevron" />
    </summary>
  );
}

/**
 * Whether a line's recipient has just landed: it was in flight while this line was on screen and
 * an event has now confirmed where the message went. Never on a line that arrives already settled.
 */
export function useLanded(inFlight: boolean): {
  on: boolean;
  end: (event: AnimationEvent) => void;
} {
  const [was, setWas] = useState(inFlight);
  const [on, setOn] = useState(false);
  if (was !== inFlight) {
    setWas(inFlight);
    setOn(was);
  }
  return {
    on,
    end: (event) => {
      if (event.animationName === "peer-line-land") setOn(false);
    },
  };
}

// "Messaged T3 Code" ---------------------------------------------------------------

/** T3 Code's picture beside what it did in an exchange. */
const T3_LEAD = (
  <span className="exchange-agent">
    <AgentMark />
  </span>
);

/**
 * A message a bot sent to a T3 Code thread, or a thread it started there, as the engine's record
 * has it. The engine talked to T3 Code: this only shows what was sent, where, and what came of it.
 */
export function T3CodeCardView({ card, read }: { card: T3CodeCard; read: StepRawState }) {
  const thought = useContext(CardThoughtContext);
  const env = useCardEnv();
  const raw = useRawDisclosure(read.load);
  const step = env.runOf(card.runId)?.steps.find((each) => each.id === card.stepId);
  // The ordinary step this call was drawn as until the engine had its record, as the reader left it.
  const handover = useStepHandover();
  const [handed] = useState(() =>
    card.toolCallId
      ? handover?.stateOf(actionKey({ id: card.toolCallId, runId: card.runId }))
      : undefined,
  );
  const key = T3_KEYS[card.state];
  const [open, setOpen] = useState(handed?.open === true);
  const sender = env.bot ?? botFor(env.bots, null, "The bot");
  const lost = env.connection.status !== "connected";
  const word = t3Word(card);
  const first = firstLineOf(card.call.sent);
  const sent = t3Sent(card, read.state === "available" ? read.raw : null);
  const chips = t3Chips(card);
  const domId = cardDomId({ kind: "t3-code", id: card.id });
  useLayoutEffect(() => {
    if (!handed || !(handed.open || handed.focused)) return;
    const element = document.getElementById(domId);
    if (!(element instanceof HTMLDetailsElement)) return;
    // Open only if the step was; focus moves over either way.
    if (handed.open) element.open = true;
    if (handed.focused) element.querySelector("summary")?.focus({ preventScroll: true });
  }, [handed, domId]);

  return (
    <details
      className="card messaged"
      data-target="t3code"
      data-call={card.toolCallId ?? undefined}
      data-call-run={card.runId}
      data-state={key}
      data-connection={lost ? "lost" : undefined}
      id={domId}
      data-testid="t3-card"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open && sent.cut) read.load();
      }}
    >
      <summary aria-label={spokenLine("Messaged T3 Code", first, word)} title={first}>
        <span className="messaged-verb">Messaged</span>
        <span className="messaged-who">
          <AgentMark />
          T3 Code
        </span>
        <span className="messaged-first">{first}</span>
        <StateWord state={key} word={word} lost={lost} />
        <ChevronIcon className="chevron" />
      </summary>
      <div className="messaged-body">
        {thought && <div className="action-thought">{thought}</div>}
        <ol className="exchange">
          <SentItem
            sender={sender}
            verb={sentVerb(key)}
            at={card.requestedAt}
            text={sent.text}
            open={open}
            cut={sent.cut}
            chips={
              chips.length > 0 && (
                <div className="chips" role="group" aria-label="Where it was sent">
                  {chips.map((chip) => (
                    <span className="chip" key={chip.label}>
                      {chip.label} <span>{chip.value}</span>
                    </span>
                  ))}
                </div>
              )
            }
          />
          <NoteItem lead={T3_LEAD} who="T3 Code">
            <p className="exchange-note">{t3Note(card, sender.name)}</p>
          </NoteItem>
        </ol>
        <CardFoot
          disclosure={raw}
          raw={callRaw(
            read,
            {
              toolName: step?.toolName ?? null,
              startedAt: card.requestedAt,
              endedAt: card.endedAt,
            },
            [
              { label: "Tool call", value: card.toolCallId },
              { label: "Run", value: card.runId },
            ],
            null,
            card.state === "sending",
            step?.truncated ?? false,
            sent.cut ? null : sent.text,
          )}
        />
      </div>
    </details>
  );
}

// "Message from <bot>" --------------------------------------------------------------

/** The task a message came from, to open: on the engine only while the list here holds it. */
function useSentFrom(message: InterSessionMessage, senderId: string | null): string | null {
  const engine = useCardEnv().connection.engine === true;
  const key = message.sourceSessionKey;
  const listed = useClawtrateSelector(
    (state) => key !== null && senderId !== null && listedTask(state, senderId, key) !== undefined,
  );
  return listed || !engine ? key : null;
}

/** What a routine's run that hasn't begun waits for: its machine, or this chat's running turn. */
function queuedWait({ awayMachine, transcript }: CardEnv): string {
  if (awayMachine) return WORKS_ON_WORDS.waitingFor(awayMachine);
  const ahead = currentRun(transcript);
  if (!ahead) return RUN_WAIT_WORDS.start;
  const asked = receivedPending(
    receivedState(ahead),
    ahead,
    transcript.approvals,
    transcript.questions,
  );
  return RUN_WAIT_WORDS[
    asked === null || runWaits(ahead, transcript) !== undefined
      ? "work"
      : asked.kind === "approval"
        ? "approval"
        : "answer"
  ];
}

/**
 * The receiving side: the message that started a run here, with that run's state. A `routine`'s
 * says "Routine" in the place of its sender, and shows its words with no avatar.
 */
export function ReceivedCardView({
  message,
  run,
  routine = false,
}: {
  message: InterSessionMessage;
  run: Run | undefined;
  routine?: boolean;
}) {
  const env = useCardEnv();
  const raw = useRawDisclosure();
  const [open, setOpen] = useState(false);
  const { id: senderId, name: senderName } = senderOf(message, env.bots);
  const from = useSentFrom(message, senderId);
  const sender = botFor(env.bots, senderId, senderName);
  const me = env.bot?.name ?? "This bot";
  const state = receivedState(run);
  const [mark, stateWord, tone] = RECEIVED_STATES[state];
  const due = run && env.dues?.get(run.id);
  const queued = routine && state === "queued" ? dueAndWait(due, queuedWait(env)) : undefined;
  const pending = receivedPending(state, run, env.transcript.approvals, env.transcript.questions);
  const unknownWait = state === "waiting" && !pending;
  const waits = unknownWait
    ? "Waiting"
    : state === "waiting" && run
      ? runWaits(run, env.transcript)
      : queued;
  const noBrief = routine && state === "completed" && run?.noBrief === true;
  const word = noBrief ? "No brief posted" : (waits ?? stateWord);
  const first = firstLineOf(message.text);
  const lost = env.connection.status !== "connected";
  const at = receivedLine(state, lost);
  const line = { ...at, word: waits ?? at.word };
  const landed = useLanded(line.inFlight);
  const id = `received-${message.itemId.replace(/[^\w-]/g, "_")}`;

  const exchange = (
    <ol className="exchange">
      {routine ? (
        <li className="exchange-item">
          <span />
          <div className="exchange-text">{message.text}</div>
        </li>
      ) : (
        <SentItem
          sender={sender}
          {...(message.t3Code && { lead: T3_LEAD })}
          verb="sent"
          at={message.timestamp}
          text={message.text}
          open={open}
          chips={
            <MessageFiles
              taskKey={env.taskKey}
              files={message.files}
              sender={fileSender(senderId, message.senderLabel)}
              sentAt={message.timestamp}
            />
          }
        />
      )}
      {state !== "queued" && state !== "working" && !unknownWait && (
        <NoteItem lead={env.bot ? <Avatar bot={env.bot} /> : <span />} who={me}>
          <p className="exchange-note">
            {noBrief && run
              ? noBriefNote(run)
              : receivedNote(state, me, pending?.kind ?? null, run, waits)}
          </p>
        </NoteItem>
      )}
    </ol>
  );
  const body = (
    <>
      {routine && exchange}
      <CardFoot disclosure={raw} raw={incomingRaw(message, run, message.text)}>
        {pending && (
          <button
            type="button"
            className="link-button"
            onClick={() => focusCard(cardDomId({ kind: pending.kind, id: pending.id }))}
          >
            {pending.kind === "approval" ? "Show the approval" : "Show the question"}
          </button>
        )}
        {from && senderId && env.openTask && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`Open this message in ${senderName}'s task`}
            onClick={() => {
              if (returnPoint?.taskKey !== from) {
                // Not arrived from there: open the sender's task at its end.
                returnPoint = null;
              }
              if (!goBack(env.taskKey, env.openTask!)) {
                env.openTask!(senderId, from);
              }
            }}
          >
            Open in {senderName}
          </button>
        )}
      </CardFoot>
      {/* Over the words of another bot, which may be long: a routine's stay as they were. */}
      {!routine && exchange}
    </>
  );

  // A routine's message keeps its card: "Routine" in the place of who sent it.
  if (routine)
    return (
      <details
        className="card messaged"
        data-run-id={run?.id}
        data-target="routine"
        data-state={noBrief ? "no-brief" : state}
        data-due={(queued !== undefined && due !== undefined) || undefined}
        data-connection={lost ? "lost" : undefined}
        data-testid="received-card"
        id={id}
      >
        <summary aria-label={`${ROUTINE}: ${first} ${word}.`} title={first}>
          <span className="messaged-verb">{ROUTINE}</span>
          <span className="messaged-first">{first}</span>
          <span className="state" data-tone={tone ?? undefined}>
            {!noBrief && <Glyph state={mark} />}
            {noBrief ? word : line.word}
          </span>
          <ChevronIcon className="chevron" />
        </summary>
        <div className="messaged-body">{body}</div>
      </details>
    );

  // Another bot's message: the same short line as the sender's, with the sender's Clawling, opening
  // to the exchange. The sweep runs while this run is in flight; the sender's Clawling only rests,
  // since nothing says what the sender is doing. A search hit on the message lands on it.
  return (
    <details
      className="peer-line"
      data-run-id={run?.id}
      data-received={message.itemId}
      data-target="from"
      data-state={state}
      data-connection={lost ? "lost" : undefined}
      data-live={line.live ? "" : undefined}
      data-landed={landed.on ? "" : undefined}
      data-testid="received-card"
      id={id}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <LineSummary
        bot={sender}
        {...(message.t3Code && { mark: <AgentMark /> })}
        face="idle"
        verb="Message from"
        who={senderName}
        first={first}
        word={line.word}
        tone={tone}
        name={`Message from ${senderName}: ${first} ${word}.`}
        onLanded={landed.end}
      />
      <div className="card peer-line-body">{body}</div>
    </details>
  );
}

/**
 * A message no card accounts for: a line that opens to the text and its Raw; on the engine, also
 * to the task it came from when the record names one (a reply that came back after its sender's
 * wait ended). A search hit on the message lands on it.
 */
export function IncomingLine({ message }: { message: InterSessionMessage }) {
  const env = useCardEnv();
  const raw = useRawDisclosure();
  const [open, setOpen] = useState(false);
  const { id: senderId, name: senderName } = senderOf(message, env.bots);
  // On the engine, the reply's own record of the task it was written in.
  const sentFrom = useSentFrom(message, senderId);
  const from = env.connection.engine === true ? sentFrom : null;
  return (
    <details
      className="event-details"
      data-received={message.itemId}
      data-testid="incoming-line"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line">
        Message from{" "}
        {message.t3Code ? <AgentMark /> : <Avatar bot={botFor(env.bots, senderId, senderName)} />}
        <b>{senderName}</b>
        <ChevronIcon className="chevron" />
      </summary>
      <div className="card event-body">
        <CardFoot disclosure={raw} raw={incomingRaw(message, undefined, message.text)}>
          {from && senderId && env.openTask && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={`Open this message in ${senderName}'s task`}
              onClick={() => env.openTask!(senderId, from)}
            >
              Open in {senderName}
            </button>
          )}
        </CardFoot>
        <BotWords text={message.text} open={open} />
        <MessageFiles
          taskKey={env.taskKey}
          files={message.files}
          sender={fileSender(senderId, message.senderLabel)}
          sentAt={message.timestamp}
        />
      </div>
    </details>
  );
}

// Moving between cards and tasks ---------------------------------------------------

/** Bring a card into view, open, with focus on it. */
export function focusCard(domId: string): void {
  const element = document.getElementById(domId);
  if (!element) return;
  if (element instanceof HTMLDetailsElement) element.open = true;
  scrollToMessage(element, "nearest");
  const target =
    element instanceof HTMLDetailsElement
      ? element.querySelector<HTMLElement>(":scope > summary")
      : element;
  target?.focus({ preventScroll: true });
}

/** Where the reader was when "Open in <bot>" took them away, for coming back. */
let returnPoint: {
  taskKey: string;
  botId: string | null;
  domId: string;
  /** The transcript's scroll position when the reader left. */
  scrollTop: number | null;
} | null = null;

/** Where "Open in <bot>" goes: the receiving card of the run the send's result named. */
let arrival: { taskKey: string; runId: string | null } | null = null;

function arriveAt(taskKey: string, runId: string | null): void {
  arrival = { taskKey, runId };
}

/** The receiving card to open and focus when a task opens from "Open in <bot>", once. */
export function takeArrival(taskKey: string): string | null {
  if (arrival?.taskKey !== taskKey) return null;
  const { runId } = arrival;
  arrival = null;
  return runId;
}

export function rememberReturn(
  taskKey: string,
  botId: string | null,
  domId: string,
  from: Element,
): void {
  const scroller = from.closest<HTMLElement>('[data-testid="transcript"]');
  returnPoint = { taskKey, botId, domId, scrollTop: scroller?.scrollTop ?? null };
}

/** ⌘[ and "Open in <sender>": back to where "Open in <bot>" was chosen, when that was elsewhere. */
export function goBack(fromTask: string, openTask: (botId: string, key: string) => void): boolean {
  if (!returnPoint?.botId || returnPoint.taskKey === fromTask) return false;
  openTask(returnPoint.botId, returnPoint.taskKey);
  return true;
}

/** The card to restore when a task opens again, once. */
export function takeReturnPoint(
  taskKey: string,
): { domId: string; scrollTop: number | null } | null {
  if (returnPoint?.taskKey !== taskKey) return null;
  const { domId, scrollTop } = returnPoint;
  returnPoint = null;
  return { domId, scrollTop };
}
