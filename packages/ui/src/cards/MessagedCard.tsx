// The Messaged cards (conversation.md sections 10 and 11): one card for each
// message a bot sends to another bot or to T3 Code, drawn only from the bot's
// own tool events as the engine reads them. No state claims more than an
// event established, and the app makes no connection to T3 Code.

import type {
  Bot,
  BotMessageCard,
  InterSessionMessage,
  McpCallCard,
  Run,
  Task,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type AnimationEvent,
  type ReactNode,
} from "react";
import { scrollToMessage } from "../reading-line.ts";
import { Avatar, type FaceState } from "../Avatar.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { BotRequests, useOpenWhile, WAITING_WORD } from "./BotRequests.tsx";
import { CardThoughtContext, controlName, useCardEnv, useStepHandover } from "./context.tsx";
import {
  botFor,
  botMessageIds,
  botMessageKey,
  botLine,
  botMessageNote,
  callRaw,
  clockOf as clock,
  conversationLine,
  firstLineOf,
  incomingRaw,
  LIVE_STATES,
  mcpKey,
  mcpNote,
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
  resultLink,
  senderOf,
  sentText,
  sentVerb,
  spokenLine,
  targetChips,
  waitsHere,
  type MessagedKey,
} from "./model.ts";
import { CUT_WORDS } from "../message-words.ts";
import { typeWords } from "../work/artifact.ts";
import { WorkLinksContext } from "../work/links.tsx";
import { CardExchangeReader, type CardExchange } from "./exchange.ts";
import { MessageFiles } from "./MessageFiles.tsx";
import { cardDomId } from "./placement.ts";
import {
  AgentMark,
  CardFoot,
  ChevronIcon,
  CodeBlock,
  ExternalIcon,
  FileIcon,
  Glyph,
  useRawDisclosure,
} from "./parts.tsx";
import type { StepRawState } from "./useCards.ts";

/** The state word with its mark; "Last seen …" for live work while the connection is lost. */
function StateWord({ state, lost }: { state: MessagedKey; lost: boolean }) {
  const [mark, word, tone] = MESSAGED_STATES[state];
  const text = lost && LIVE_STATES.has(state) ? `Last seen ${word.toLowerCase()}` : word;
  return (
    <span className="state" data-state={state} data-tone={tone ?? undefined}>
      <Glyph state={mark} />
      {text}
    </span>
  );
}

function SentItem({
  sender,
  verb,
  at,
  text,
  cut,
  chips,
}: {
  sender: Bot;
  /** "sent" only where an event established the message went; otherwise what the bot did. */
  verb: string;
  at: number | null;
  text: string | null;
  /** Only the start of the message is in `text`. */
  cut?: boolean;
  chips?: ReactNode;
}) {
  return (
    <li className="exchange-item">
      <Avatar bot={sender} />
      <div>
        <div className="exchange-meta">
          <b>{sender.name}</b>
          <span>{verb}</span>
          {at !== null && <time>{clock(at)}</time>}
        </div>
        {text !== null ? (
          text !== "" && <div className="exchange-text">{text}</div>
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

/** A file chip's words: its name, else its address, else its kind in words; never a media type. */
export const fileChipName = (file: {
  name?: string | null;
  uri?: string | null;
  mimeType?: string | null;
}) => file.name ?? file.uri ?? (file.mimeType ? typeWords("", file.mimeType) : "A file");

function FileChips({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="chips" aria-label="Files">
      {names.map((name, index) => (
        <span className="chip" key={index}>
          <FileIcon />
          {name}
        </span>
      ))}
    </div>
  );
}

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
  const { ref, open, onToggle } = useOpenWhile(waiting, env.taskKey, `messaged:${card.id}`);
  const [exchange, setExchange] = useState<CardExchange | null>(null);
  const { asked, reply, more = false } = exchange ?? {};
  // Said of a folded card too, so it opens on this and not on a line the answer then replaces.
  const reading = !lost && recipient.id !== null && started !== null && !exchange;
  const text = asked?.text ?? card.text;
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
      cut={reply.cut === true}
      chips={<MessageFiles taskKey={env.taskKey} files={reply.files} sentAt={reply.at} />}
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
          <div className="exchange-text">{card.reply.text}</div>
        </div>
      </li>
    );
  } else {
    cameBack = (
      <NoteItem lead={<Avatar bot={recipientBot} />} who={recipient.name}>
        <p className="exchange-note">
          {botMessageNote(key, card, names, env.transcript.approvals, run)}
        </p>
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

  // One short line in the conversation, centred, that names the recipient; opened, the exchange.
  // While the message is in flight the recipient's Clawling works and a sweep crosses the line;
  // when an event confirms where it went, the motion ends and the Clawling lands.
  return (
    <details
      ref={ref}
      className="peer-line"
      open={open}
      data-target="bot"
      data-call={card.toolCallId ?? undefined}
      data-state={shown}
      data-connection={lost ? "lost" : undefined}
      data-live={line.live ? "" : undefined}
      data-landed={landed.on ? "" : undefined}
      id={domId}
      data-testid="messaged-card"
      onToggle={onToggle}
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
                cut={asked ? asked.cut === true : card.textCut === true}
                chips={
                  <MessageFiles
                    taskKey={env.taskKey}
                    files={asked?.files ?? card.files}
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
          {(canOpen || (task && env.openTask)) && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={
                task ? `Open ${task.title}` : `Open this message in ${recipient.name}'s task`
              }
              onClick={(event) => openTheirs(event.currentTarget)}
            >
              {task ? `Open ${task.title}` : `Open in ${recipient.name}`}
            </button>
          )}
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
                  openTask: canOpen || (task && env.openTask) ? openTheirs : null,
                  opener: event.currentTarget,
                  cardId: domId,
                })
              }
            >
              Open full exchange
            </button>
          )}
        </CardFoot>
      </div>
    </details>
  );
}

/** The folded line of a message between bots: a Clawling, the verb, who, the first line, the state. */
export function LineSummary({
  bot,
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
      <Avatar bot={bot} state={face} />
      <span className="peer-line-verb">{verb}</span>
      <span className="peer-line-who">{who}</span>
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

export function T3CodeCardView({ card, read }: { card: McpCallCard; read: StepRawState }) {
  const thought = useContext(CardThoughtContext);
  const env = useCardEnv();
  // The ordinary step this call was drawn as until its result named it, as the reader left it.
  const handover = useStepHandover();
  const [handed] = useState(() => {
    const state = card.toolCallId ? handover?.stateOf(card.toolCallId) : undefined;
    return state?.from === "step" ? state : undefined;
  });
  // Kept for the ordinary step this call becomes again if its result names another tool.
  const raw = useRawDisclosure(read.load, handed?.open === true);
  const note = (element: HTMLDetailsElement, focused: boolean, target?: Element | null) =>
    card.toolCallId &&
    handover?.note(card.toolCallId, {
      open: element.open,
      focused,
      from: "card",
      raw: raw.open,
      control: focused ? controlName(target ?? document.activeElement, element) : null,
    });
  // Opening or closing Raw is part of how the reader left the card.
  useEffect(() => {
    const element = document.getElementById(cardDomId({ kind: "t3-code", id: card.id }));
    if (element instanceof HTMLDetailsElement)
      note(element, element.contains(document.activeElement));
    // Only when Raw opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw.open]);
  const run = env.runOf(card.runId);
  const step = run?.steps.find((each) => each.id === card.stepId);
  const key = mcpKey(card, env.transcript.approvals, step?.status === "waiting");
  const sender = env.bot ?? botFor(env.bots, null, "The bot");
  const lost = env.connection.status !== "connected";
  const [, word] = MESSAGED_STATES[key];
  const text = sentText(card);
  const first = firstLineOf(text);
  const chips = targetChips(card.args);
  const link = resultLink(card);
  const domId = cardDomId({ kind: "t3-code", id: card.id });
  useLayoutEffect(() => {
    if (!handed || !(handed.open || handed.focused)) return;
    const element = document.getElementById(domId);
    if (!(element instanceof HTMLDetailsElement)) return;
    // Open only if the step was; focus moves over either way.
    if (handed.open) element.open = true;
    if (handed.focused) element.querySelector("summary")?.focus({ preventScroll: true });
  }, [handed, domId]);

  const agent = (
    <span className="exchange-agent">
      <AgentMark />
    </span>
  );
  let cameBack: ReactNode;
  if (key === "call-made") {
    const replied = !!card.result && card.result.text.trim() !== "";
    // The heading already says Call made, and the sent side may carry the card's one grey
    // sentence (docs/design/standard.md, 16 and 20): what the return can't show sits behind an "i".
    cameBack = (
      <li className="exchange-item">
        {agent}
        <div>
          <div className="exchange-meta">
            <b>T3 Code</b>
            <span>{replied ? "· the call returned" : "· the call returned no text"}</span>
            {card.resultAt !== null && <time>{clock(card.resultAt)}</time>}
            <InfoTip id={`${domId}-done`} about="the call" describes={false} />
          </div>
          <InfoCard id={`${domId}-done`}>
            Its return doesn't show that the work is finished.
          </InfoCard>
          {replied && <div className="exchange-text">{card.result!.text}</div>}
          {card.workMayContinue && (
            <p className="exchange-continue">Work handed to T3 Code may continue there.</p>
          )}
        </div>
      </li>
    );
  } else {
    cameBack = (
      <NoteItem lead={agent} who="T3 Code">
        <p className="exchange-note">
          {mcpNote(key, card, sender.name, env.transcript.approvals, run)}
        </p>
        {key === "failed" && card.error && (
          <CodeBlock label="Error" text={card.error} copy="error" tone="danger" />
        )}
      </NoteItem>
    );
  }

  return (
    <details
      className="card messaged"
      data-target="t3code"
      data-call={card.toolCallId ?? undefined}
      data-state={key}
      data-connection={lost ? "lost" : undefined}
      id={domId}
      data-testid="t3-card"
      onToggle={(event) =>
        note(event.currentTarget, event.currentTarget.contains(document.activeElement))
      }
      onFocus={(event) => note(event.currentTarget, true, event.target)}
      onBlur={(event) => {
        const next = event.relatedTarget as Element | null;
        note(event.currentTarget, event.currentTarget.contains(next), next);
      }}
    >
      <summary aria-label={`Messaged T3 Code: ${first} ${word}.`} title={first}>
        <span className="messaged-verb">Messaged</span>
        <span className="messaged-who">
          <AgentMark />
          T3 Code
        </span>
        <span className="messaged-first">{first}</span>
        <StateWord state={key} lost={lost} />
        <ChevronIcon className="chevron" />
      </summary>
      <div className="messaged-body">
        {thought && <div className="action-thought">{thought}</div>}
        <ol className="exchange">
          <SentItem
            sender={sender}
            verb={sentVerb(key)}
            at={card.requestedAt}
            text={text}
            chips={
              chips.length > 0 && (
                <div className="chips" aria-label="Where it was sent">
                  {chips.map((chip) => (
                    <span className="chip" key={chip.label}>
                      {chip.label} <span>{chip.value}</span>
                    </span>
                  ))}
                </div>
              )
            }
          />
          {cameBack}
        </ol>
        <FileChips names={card.files.map(fileChipName)} />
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
              { label: "Approval", value: card.approvalId },
            ],
            step?.status === "failed" ? card.error : null,
            key === "call-started" || key === "approval",
            step?.truncated ?? false,
          )}
        >
          {link && (
            // Opened only when chosen: a plain link, nothing is fetched before that.
            <a
              className="link-button"
              href={link.uri}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open the T3 Code thread in your browser"
            >
              Open thread
              <ExternalIcon />
            </a>
          )}
        </CardFoot>
      </div>
    </details>
  );
}

// "Message from <bot>" --------------------------------------------------------------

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
  const { id: senderId, name: senderName } = senderOf(message, env.bots);
  const sender = botFor(env.bots, senderId, senderName);
  const me = env.bot?.name ?? "This bot";
  const state = receivedState(run);
  const [mark, word, tone] = RECEIVED_STATES[state];
  const first = firstLineOf(message.text);
  const lost = env.connection.status !== "connected";
  const pending = receivedPending(state, run, env.transcript.approvals, env.transcript.questions);
  const line = receivedLine(state, lost);
  const landed = useLanded(line.inFlight);
  const id = `received-${message.itemId.replace(/[^\w-]/g, "_")}`;

  const body = (
    <>
      <ol className="exchange">
        {routine ? (
          <li className="exchange-item">
            <span />
            <div className="exchange-text">{message.text}</div>
          </li>
        ) : (
          <SentItem
            sender={sender}
            verb="sent"
            at={message.timestamp}
            text={message.text}
            chips={
              <MessageFiles
                taskKey={env.taskKey}
                files={message.files}
                sentAt={message.timestamp}
              />
            }
          />
        )}
        {state !== "queued" && state !== "working" && (
          <NoteItem lead={env.bot ? <Avatar bot={env.bot} /> : <span />} who={me}>
            <p className="exchange-note">{receivedNote(state, me, pending?.kind ?? null, run)}</p>
          </NoteItem>
        )}
      </ol>
      <CardFoot disclosure={raw} raw={incomingRaw(message, run)}>
        {pending && (
          <button
            type="button"
            className="link-button"
            onClick={() => focusCard(cardDomId({ kind: pending.kind, id: pending.id }))}
          >
            {pending.kind === "approval" ? "Show the approval" : "Show the question"}
          </button>
        )}
        {message.sourceSessionKey && senderId && env.openTask && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`Open this message in ${senderName}'s task`}
            onClick={() => {
              if (returnPoint?.taskKey !== message.sourceSessionKey) {
                // Not arrived from there: open the sender's task at its end.
                returnPoint = null;
              }
              if (!goBack(env.taskKey, env.openTask!)) {
                env.openTask!(senderId, message.sourceSessionKey!);
              }
            }}
          >
            Open in {senderName}
          </button>
        )}
      </CardFoot>
    </>
  );

  // A routine's message keeps its card: "Routine" in the place of who sent it.
  if (routine)
    return (
      <details
        className="card messaged"
        data-run-id={run?.id}
        data-target="routine"
        data-state={state}
        data-connection={lost ? "lost" : undefined}
        data-testid="received-card"
        id={id}
      >
        <summary aria-label={`${ROUTINE}: ${first} ${word}.`} title={first}>
          <span className="messaged-verb">{ROUTINE}</span>
          <span className="messaged-first">{first}</span>
          <span className="state" data-tone={tone ?? undefined}>
            <Glyph state={mark} />
            {line.word}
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
    >
      <LineSummary
        bot={sender}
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
  const { id: senderId, name: senderName } = senderOf(message, env.bots);
  // On the engine, the reply's own record of the task it was written in.
  const from = env.connection.engine === true ? message.sourceSessionKey : null;
  return (
    <details className="event-details" data-received={message.itemId} data-testid="incoming-line">
      <summary className="event-line">
        Message from <Avatar bot={botFor(env.bots, senderId, senderName)} />
        <b>{senderName}</b>
        <ChevronIcon className="chevron" />
      </summary>
      <div className="card event-body">
        <div className="exchange-text">{message.text}</div>
        <MessageFiles taskKey={env.taskKey} files={message.files} sentAt={message.timestamp} />
        <CardFoot disclosure={raw} raw={incomingRaw(message, undefined)}>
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
