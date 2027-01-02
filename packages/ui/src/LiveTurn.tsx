// The parts of a turn that the engine holds before history does: your
// messages until the gateway's history has them, the run's streaming reply,
// and how a run ended (conversation.md, sections 6, 16 and 17). A run's
// actions are the action cards' (./actions); its approvals, questions and
// messages between bots are the cards' own (./cards).

import { AppTag } from "./apps/AppChat.tsx";
import { runsComputer } from "./access.ts";
import { OVER_ELSEWHERE } from "./file-limits.ts";
import { LIVE_FOLD, openLiveFold } from "./folds.ts";
import { scrollToMessage } from "./reading-line.ts";
import { SentReplyQuotes } from "./ReplyQuotes.tsx";
import { canOperate } from "./access.ts";
import { requestProvidersPage } from "./bots/providers-page.ts";
import {
  agentName,
  providerName,
  ranOn,
  RUNS_ON_WORDS,
  untilWords,
  usedUpOf,
} from "./bots/runs-on-words.ts";
import { canChangeBots } from "./bots/line-words.ts";
import { cantStart, ENGINE_AGENT_NAMES, refusedModelReason } from "./bots/words.ts";
import { useRetryUpdate } from "./bots/retry-update.tsx";
import { retryPlace, retryTarget, shouldRetryAsRun, stillAsItRan } from "./bots/retry-target.ts";
import { ranOnComputer } from "./bots/works-on-words.ts";
import { SERVICE_NAMES } from "./connections/service-words.ts";
import { NoPlan } from "./bots/NoPlan.tsx";
import { didAnything, firstFailurePlan, NO_PLAN_WORDS, wayOn } from "./bots/no-plan.ts";
import { type AtReset, SendsAll, UsedUp, useNowUntil, WaitsForReset } from "./bots/UsedUp.tsx";
import { useStillRefused, WeekLimitRefusal, type AtWeekLimit } from "./usage/WeekLimitRefusal.tsx";
import { useWeekOutlasts, WeekStopped } from "./usage/WeekRetry.tsx";
import { WEEK_LIMIT_WORDS } from "./usage/week-limit-words.ts";
import { updateForRun } from "./setup/agent-update.ts";
import { requestAgentsPage } from "./setup/agents-page.ts";
import { AgentUpdate, FirstRun } from "./setup/FirstRun.tsx";
import {
  canCheck,
  canRetry,
  canStop,
  checkRunPlan,
  closeCheck,
  noteSignIn,
  planForRun,
  signInState,
  type RunCheck,
} from "./setup/run-sign-in.ts";
import { AGENT_FACTS, FIRST_RUN_WORDS as FR } from "./setup/first-run-words.ts";
import { OpenSettings } from "./settings-close.ts";
import { GetHelpButton, useOpenHelp } from "./help-context.tsx";
import {
  chatsOwnModel,
  echoesRunError,
  gatewayStamp,
  newSendId,
  unansweredSend,
  type ComputerUseChange,
  isPersonsOwn,
  NEVER_REACHED,
  SEND_IT_AGAIN,
  isTerminal,
  parseModelRef,
  refusedWeekLimit,
  rowAt,
  SENT_AGAIN,
  type Bot,
  type OutgoingMessage,
  type Run,
  type RunErrorRaw,
  type RunRawRead,
  type Transcript,
} from "@clawtrate/core";
import {
  Fragment,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LiveCutNotice, PersonText } from "./whole-text.tsx";
import { shallowEqual, useBridge, useClawtrateSelector } from "./bridge.tsx";
import { CardEnvContext } from "./cards/context.tsx";
import { useAnnounce } from "./cards/parts.tsx";
import { selectContents } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import { ChevronIcon, CloseIcon, WarnIcon } from "./icons.tsx";
import {
  botOfSession,
  endingOf,
  folderExplains,
  folderWords,
  goesUnsaid,
  ON_ITS_WAY_WORDS,
  replyCutOff,
  GO_ON,
  restartNoteOf,
  steersMayRun,
  handoffLines,
  stoppedWithLines,
  type HandoffLine,
  turnErrorOf,
  usageLimitReason,
  REASON_UNDER_DETAILS,
  shortReason,
  STILL_SENDING_MS,
  type Resend,
} from "./live.ts";
import { useKeptCall, useReasonInView } from "./actions/feed.tsx";
import { draftHome } from "./Composer.tsx";
import { beforeAgain } from "./edit-waiting.ts";
import { NO_ROOM, useNoRoom } from "./kept-sends.ts";
import { useShowCommands } from "./preferences.ts";
import { requestBotSettings } from "./bots/settings-request.ts";
import { requestRunModel } from "./task-model-request.ts";
import { WithDrafts } from "./cards/DraftCard.tsx";
import { WithLinkSites } from "./LinkSites.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageWords } from "./MessageBoundary.tsx";
import { MessageUnit, useMessageEnv, useMessageTranscript } from "./Messages.tsx";
import { BriefReply } from "./brief/BriefReply.tsx";
import { drawnBrief } from "./brief/words.ts";
import { RunNow, type RunNowParts } from "./routines/RunNow.tsx";
import { failedRunOffer } from "./routines/runnable.ts";
import { notRunningWords } from "./background-engine.ts";
import { clockTime } from "./format.ts";
import { SentFiles } from "./SentFiles.tsx";
import { arrivesWhole, seenWriting } from "./whole-reply.ts";
import { isElses, takesChats } from "./whose.ts";
import { useStoppedWord } from "./work/live-computer.ts";
import { transcriptInSync } from "./live-flags.ts";

const NOT_SENT_AGAIN = "Couldn't send it again.";

/** Whether a message on its way to the engine has gone this long without an answer. */
function useStillSending(goes: boolean): boolean {
  const [still, setStill] = useState(false);
  useEffect(() => {
    if (!goes) return;
    const timer = setTimeout(() => setStill(true), STILL_SENDING_MS);
    return () => {
      clearTimeout(timer);
      setStill(false);
    };
  }, [goes]);
  return goes && still;
}

/** Your message while the engine holds it, with what is known about its delivery. */
export function OutgoingBubble({
  message,
  taskKey,
  connected,
}: {
  message: OutgoingMessage;
  taskKey: string;
  connected: boolean;
}) {
  const bridge = useBridge();
  const retry = () =>
    void bridge.send({ type: "retryMessage", key: taskKey, messageId: message.id });
  const remove = () =>
    void bridge.send({ type: "deleteMessage", key: taskKey, messageId: message.id });
  // It goes back to the composer, whatever became of the connection.
  const takeBack = (
    <button
      type="button"
      className="link-button"
      onClick={() =>
        void bridge.send({ type: "cancelQueued", key: taskKey, messageId: message.id })
      }
    >
      Take back
    </button>
  );
  const goes = message.onItsWay === true && message.status === "sending" && !message.unanswered;
  const still = useStillSending(goesUnsaid(message, connected));
  const noRoom = useNoRoom(message);
  // Only a message the gateway accepted takes your colour.
  const accepted = message.status === "sent" || message.status === "unconfirmed";
  const hasText = message.text.trim() !== "";
  const inBubble = (words: ReactNode) => (
    <div
      className="msg"
      data-role="user"
      data-pending={accepted ? undefined : "held"}
      role="group"
      aria-label="You"
    >
      <div className="bubble">{words}</div>
    </div>
  );
  let caption: ReactNode = null;
  switch (message.status) {
    case "sent":
      // Until the gateway's record shows it joined the run (docs/research/steer-stop.md); once it
      // did, it is the person's message like any other, with no caption.
      if (message.mode === "steer" && message.steer !== "joined")
        caption = <span>Telling it now…</span>;
      break;
    case "awaiting-access":
    case "sending":
      // One the engine took, whose own message is still to come, waits for nothing.
      if (message.unanswered) break;
      if (message.takingBack) caption = <span>{ON_ITS_WAY_WORDS.takingBack}</span>;
      else if (!connected || message.carried === "waiting")
        caption = (
          <>
            <span>
              {message.carried === "waiting"
                ? ON_ITS_WAY_WORDS.unconfirmed
                : "Sends when reconnected"}
            </span>
            {goes && takeBack}
          </>
        );
      else if (message.carried === "again") caption = <span>{ON_ITS_WAY_WORDS.again}</span>;
      else if (still)
        caption = (
          <>
            <span>{ON_ITS_WAY_WORDS.still}</span>
            {takeBack}
          </>
        );
      break;
    case "checking":
      caption = <span>No answer from the gateway yet. Checking whether it was sent…</span>;
      break;
    case "unknown":
      // No answer came and history does not hold it: never claimed as received.
      caption = (
        <>
          <span>Not known whether the gateway received it</span>
          <button type="button" className="link-button" onClick={retry}>
            Resend
          </button>
          <button type="button" className="link-button" onClick={remove}>
            Delete
          </button>
        </>
      );
      break;
    case "unconfirmed":
      caption = (
        <>
          <span>The gateway took it, but its history doesn't show it</span>
          <button type="button" className="link-button" onClick={retry}>
            Resend
          </button>
          <button type="button" className="link-button" onClick={remove}>
            Delete
          </button>
        </>
      );
      break;
    case "failed":
      caption = (
        <>
          <span title={message.error ?? undefined}>Failed to send</span>
          <button type="button" className="link-button" onClick={retry}>
            Resend
          </button>
          <button type="button" className="link-button" onClick={remove}>
            Delete
          </button>
        </>
      );
      break;
  }
  return (
    <div
      className="turn"
      data-role="user"
      data-testid="outgoing"
      data-status={message.status}
      data-mode={message.mode}
    >
      {message.app && <AppTag id={message.app} />}
      {/* Passages quoted with "Ask about this" stand above the words. */}
      {message.quotes && <SentReplyQuotes messageKey={message.id} quotes={message.quotes} />}
      {!hasText && (
        <div className="msg" data-role="user" data-pending={accepted ? undefined : "held"} />
      )}
      <SentFiles taskKey={taskKey} messageKey={message.id} files={message.attachments}>
        {hasText && (
          <MessageWords text={message.text} person bubble={inBubble}>
            <PersonText text={message.text} bubble={inBubble} />
          </MessageWords>
        )}
      </SentFiles>
      {caption && (
        <div className="msg-caption" data-tone={message.status === "failed" ? "danger" : undefined}>
          {caption}
        </div>
      )}
      {noRoom && (
        <div className="msg-caption" data-testid="no-room">
          {NO_ROOM}
        </div>
      )}
    </div>
  );
}

/**
 * A run's reply while the engine holds it: while it is written, three dots in its place, its words
 * kept until the gateway reports it complete; then the whole reply takes the dots' place. A reply
 * cut off keeps its text. A failure's is captioned "Couldn't finish", as its card says; a stop's note says it for a stop.
 */
export function RunReply({ run }: { run: Run }) {
  const botName = useMessageEnv()?.botName;
  const transcript = useMessageTranscript();
  if (!run.text || echoesRunError(run.text, run)) return null;
  // Written until the gateway reports the reply complete or the run is over: pressing Stop does
  // not end the reply; the confirmation does.
  const streaming = !run.textComplete && !isTerminal(run.state);
  const id = run.textItemId ?? `run:${run.id}`;
  if (streaming) return <ReplyWriting id={id} />;
  // A brief its run published is drawn as the brief, from the reply's item.
  const item = run.textItemId
    ? transcript?.items.find((each) => each.id === run.textItemId)
    : undefined;
  // Whole, it can be answered and reacted to like every other message, while the run goes on (#4730).
  const messageId = item?.messageId;
  const message = messageId ? { messageId, role: "assistant" as const, text: run.text } : null;
  const brief = item && drawnBrief(item);
  const inBubble = (words: ReactNode) => (
    <div className="msg" data-role="assistant" role="group" aria-label={botName}>
      <div className="bubble" data-live="true">
        {words}
      </div>
    </div>
  );
  if (item && brief)
    return (
      <WholeReply id={id}>
        <MessageUnit message={message}>
          <MessageWords text={run.text} bubble={inBubble}>
            <BriefReply brief={brief} sentAt={item.timestamp} />
          </MessageWords>
        </MessageUnit>
      </WholeReply>
    );
  // Cut off only if the reply was not complete when the run stopped or failed.
  const cut = replyCutOff(run);
  const gatewayCut = run.cut?.includes("text") ?? false;
  const bubble = (text: string) => inBubble(<Markdown text={text} reply />);
  return (
    <WholeReply id={id}>
      <MessageUnit message={gatewayCut ? null : message}>
        <WithLinkSites>
          {/* A finished draft is a card already; Discard waits for the saved reply. A reply the
              gateway cut short is drawn as text, as its saved row is. */}
          <MessageWords text={run.text} bubble={inBubble}>
            {gatewayCut ? (
              bubble(run.text)
            ) : (
              <WithDrafts text={run.text} messageId={null} bubble={bubble} />
            )}
          </MessageWords>
          {gatewayCut && <LiveCutNotice />}
        </WithLinkSites>
      </MessageUnit>
      {cut && <IncompleteCaption />}
    </WholeReply>
  );
}

/** The dots a reply waits behind while it is written; the status line says the bot is writing. */
function ReplyWriting({ id }: { id: string }) {
  useEffect(() => seenWriting(id), [id]);
  return (
    <div className="turn" data-role="assistant" data-testid="live-turn" data-writing="">
      <div className="msg" data-role="assistant">
        <div className="bubble reply-writing" data-testid="reply-writing" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </div>
    </div>
  );
}

/** A finished reply, arriving in one short fade when it was seen being written. */
function WholeReply({ id, children }: { id: string; children: ReactNode }) {
  const [arrived] = useState(() => arrivesWhole(id));
  return (
    <div
      className="turn"
      data-role="assistant"
      data-testid="live-turn"
      data-arrived={arrived || undefined}
    >
      {children}
    </div>
  );
}

export function IncompleteCaption() {
  return (
    <div className="msg-caption" data-testid="incomplete">
      <span>Couldn't finish</span>
    </div>
  );
}

export { stoppedWithLines };

export { messageReplyOf, messageTextOf, retryPlan } from "@clawtrate/core";

/**
 * On the engine, the runs a run's messages to other bots started, each as the engine's record says
 * what a person's Stop did to it, each keyed by the task it started.
 */
function HandoffList({ lines }: { lines: readonly HandoffLine[] }) {
  return (
    <ul className="turn-note-list" data-testid="stopped-with">
      {lines.map((line) =>
        "stopped" in line ? (
          <li key="stopped">
            Also stopped:{" "}
            {line.stopped.map((each, index) => (
              <Fragment key={each.botId}>
                {index === 0 ? "" : index === line.stopped.length - 1 ? " and " : ", "}
                <span data-testid="stop-handoff" data-bot-id={each.botId} data-outcome="stopped">
                  {each.text}
                </span>
              </Fragment>
            ))}
            .
          </li>
        ) : (
          <li
            key={line.taskId}
            data-testid="stop-handoff"
            data-bot-id={line.botId}
            data-outcome={line.stop}
          >
            {line.text}
          </li>
        ),
      )}
    </ul>
  );
}

/** A bot's name on the engine, from its exact id: none when no bot with that id has one. */
const nameOfBot =
  (bots: readonly Pick<Bot, "id" | "name">[]) =>
  (id: string): string | undefined =>
    bots.find((each) => each.id === id)?.name;

/**
 * Takes the person to where a run's work stood when the engine restarted (`target`), from its
 * note's button (`from`): the action or the reply of this run, never another's with the same id,
 * opening whatever folds it; nothing when it is not drawn. The run's own line holds it, or else the
 * run's cards drawn by its note: the nearest before it, or after.
 */
function reviewWork(run: Run, from: HTMLElement): void {
  const target = run.recovery?.target;
  if (target === undefined) return;
  const by = target.kind === "step" ? "data-call" : "data-item";
  const drawn = [
    ...document.querySelectorAll<HTMLElement>(`.transcript [${by}="${CSS.escape(target.id)}"]`),
  ];
  const lineOf = (element: HTMLElement) =>
    element.closest<HTMLElement>(".run-line[data-run]")?.dataset.run;
  const loose = drawn.filter((element) => lineOf(element) === undefined);
  const before = (element: HTMLElement) =>
    (element.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const found =
    drawn.find((element) => lineOf(element) === run.id) ??
    loose.filter(before).at(-1) ??
    loose.find((element) => !before(element));
  if (found === undefined) return;
  const panel = found.closest<HTMLElement>(LIVE_FOLD);
  if (panel) openLiveFold(panel);
  // Every fold it is in, the run's line and a group of its actions alike.
  for (let holder = found.parentElement; holder !== null; holder = holder.parentElement) {
    if (holder instanceof HTMLDetailsElement && !holder.open) holder.open = true;
  }
  scrollToMessage(found, "center");
  found.dataset.flash = "true";
  found.addEventListener("animationend", () => delete found.dataset.flash, { once: true });
}

/** A run a restart put back, once its agent took it again: one quiet line, from the record. */
export function ResumedNote({ run, bot }: { run: Run; bot: Pick<Bot, "name"> }) {
  const note = restartNoteOf(run, bot.name);
  if (note?.kind !== "resumed") return null;
  return (
    <div className="turn-note" data-testid="restart-note" data-run={run.id}>
      <span aria-hidden="true" />
      <p>{note.title}</p>
    </div>
  );
}

/**
 * How a run ended, and, on the engine, for one that completed or failed with the runs its messages
 * started recorded, those runs once beside it: its reply or its card stay as they are.
 */
export const RunEnding = memo(function RunEnding(props: {
  history?: boolean;
  run: Run;
  bot: Bot;
  transcript: Transcript;
  taskKey: string;
}) {
  const bots = useClawtrateSelector((s) => s.bots);
  const { run, transcript } = props;
  const routineId = transcript.items[rowAt(transcript.items, run.anchorItemId)]?.routineId;
  const week = run.atReset?.week;
  const card =
    routineId === undefined ? (
      week === undefined ? (
        <RunEndingCard {...props} />
      ) : (
        <WeekStoppedRunEnding {...props} week={week} />
      )
    ) : (
      <RoutineRunEnding {...props} routineId={routineId} />
    );
  const ended =
    (run.state === "completed" || run.state === "failed") && (run.handoffs?.length ?? 0) > 0;
  if (!ended) return card;
  return (
    <>
      {card}
      <div className="turn-note" data-testid="handoff-note" data-run={run.id}>
        <span aria-hidden="true" />
        <HandoffList lines={handoffLines(run.handoffs!, nameOfBot(bots), "ended")} />
      </div>
    </>
  );
});

/** How a routine's run ended: it offers Run now, where a person's message is sent again. */
function RoutineRunEnding({
  routineId,
  ...props
}: Omit<Parameters<typeof RunEndingCard>[0], "runNow"> & { routineId: string }) {
  const announce = useAnnounce();
  const env = useContext(CardEnvContext);
  const { run, transcript } = props;
  // The line of a later run that didn't happen, in the same chat, has the button.
  const { items } = transcript;
  const later = useMemo(
    () =>
      items
        .slice(rowAt(items, run.anchorItemId) + 1)
        .some((item) => item.missedRun?.routineId === routineId),
    [items, run.anchorItemId, routineId],
  );
  return (
    <RunNow
      routineId={routineId}
      offers={(routines, connection) =>
        later
          ? null
          : failedRunOffer(routineId, run.startedAt ?? run.endedAt ?? 0, routines, connection)
      }
      announce={announce}
      taskKey={props.taskKey}
      connected={env?.connected === true}
      onOpenTask={env?.openTask ?? undefined}
      look="primary"
    >
      {(runNow) => <RunEndingCard {...props} runNow={runNow} />}
    </RunNow>
  );
}

/** How a run ended whose message its bot's weekly limit stopped at the plan's reset (#6472). */
function WeekStoppedRunEnding({
  week,
  ...props
}: Omit<Parameters<typeof RunEndingCard>[0], "runNow" | "weekHolds"> & {
  week: Parameters<typeof WeekStopped>[0]["week"];
}) {
  const now = useNowUntil([week.resetsAt]);
  return (
    <WeekStopped bot={props.bot} week={week} now={now}>
      {(holds) => <RunEndingCard {...props} weekHolds={holds} />}
    </WeekStopped>
  );
}

/** Under a card whose message waits for the reset: that its bot's weekly pause outlasts it. */
function WeekOutlasts({
  botId,
  atReset,
  now,
  announce,
}: {
  botId: string;
  atReset: AtReset;
  now: number;
  announce: (text: string) => void;
}) {
  const { words, button, after } = useWeekOutlasts({
    ...{ botId, at: atReset.at, now, announce },
    fallbackFocus: atReset.button,
  });
  return (
    <div className="turn-error-reason">
      {words && (
        <div className="reset-wait" data-testid="week-outlasts">
          <span>{words}</span>
          {button}
        </div>
      )}
      {after}
    </div>
  );
}

/**
 * How a run ended, where the transcript says more than its text: the stop
 * note, a finish that beat Stop, a time limit, or a failed turn's card.
 */
function RunEndingCard({
  history,
  run,
  bot,
  transcript,
  taskKey,
  runNow,
  weekHolds = false,
}: {
  history?: boolean;
  run: Run;
  bot: Bot;
  transcript: Transcript;
  taskKey: string;
  /** On a routine's run, in place of every way to send its message again. */
  runNow?: RunNowParts;
  /** The weekly limit that stopped its message at the plan's reset holds its bot still. */
  weekHolds?: boolean;
}) {
  const bridge = useBridge();
  const announce = useAnnounce();
  const openHelp = useOpenHelp();
  const openSettings = useContext(OpenSettings);
  const continuing = useRef(false);
  const [continued, setContinued] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const { bots, connection, computerUseUndo, accounts, apps, ...programs } = useClawtrateSelector(
    (s) => ({
      bots: s.bots,
      connection: s.connection,
      computerUseUndo: s.computerUseUndo,
      apps: s.apps,
      accounts: s.accounts,
      engineAgents: s.engineAgents,
      workMachines: s.workMachines,
    }),
    shallowEqual,
  );
  const update = useRetryUpdate(connection, programs.workMachines);
  // Another person's chat: nothing is sent again there, nor put away for everyone.
  const othersChat = useClawtrateSelector(
    (s) => s.tasksByBot[bot.id]?.find((task) => task.key === taskKey)?.cantWrite === true,
  );
  // The model this chat has of its own, before its bot's.
  const chatsModel = useClawtrateSelector(
    (s) => s.tasksByBot[bot.id]?.find((task) => task.key === taskKey)?.modelOverride,
  );
  // The failed call the turn ended on stands above the card with its reason (#3339).
  const reasonInView = useReasonInView(run.id);
  // Review work goes only where there is something to go to (#3888): a step the conversation draws,
  // which with Show commands off is only the failed call a run stays in view with, and a reply
  // the conversation holds.
  const [commandsShown] = useShowCommands();
  const keptCall = useKeptCall(run.id);
  const target = run.recovery?.target;
  const reviewable =
    target?.kind === "step"
      ? commandsShown ||
        (keptCall !== undefined &&
          run.steps.some(
            (step) =>
              (step.id === target.id || step.toolCallId === target.id) &&
              step.toolCallId === keptCall,
          ))
      : target?.kind === "reply" && transcript.items.some((item) => item.id === target.id);
  const [dismissed, setDismissed] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  /** Try again refused at the bot's weekly limit. */
  const [atLimit, setAtLimit] = useState<(AtWeekLimit & { withoutApp?: string }) | null>(null);
  const retrySaid = retryError?.includes(SENT_AGAIN)
    ? retryError
    : `Couldn't send it again: ${retryError}`;
  const beforeRetry = () => {
    setRetryError(null);
    setAtLimit(null);
    setRetrying(true);
  };
  const retryRefused = (error: unknown, withoutApp?: string) => {
    const reason = error instanceof Error ? error.message : String(error);
    const refused = refusedWeekLimit(error);
    if (refused) setAtLimit({ refused, reason, ...(withoutApp && { withoutApp }) });
    else setRetryError(reason);
  };
  /** Sends the message `messageId` again: a private file in it is known in the new one too. */
  const goAgain = (messageId: string | null, go: () => Promise<unknown>, omitApp?: string) => {
    const key = draftHome(`engine:${connection?.gatewayId}|${taskKey}`);
    const together = run.sendsAgain !== undefined;
    const first =
      messageId === null ? undefined : beforeAgain(bridge, key, taskKey, messageId, together);
    void (first ? first.then(go) : go())
      .catch((error: unknown) => retryRefused(error, omitApp))
      .finally(() => setRetrying(false));
  };
  const [retrying, setRetrying] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [settingReset, setSettingReset] = useState(false);
  // A used-up card stands only until its reset: then the not-run card shows, with Try again. Its
  // clock wakes at that reset, the turn's or its subscription's own mark's, whichever comes first,
  // and as the week a weekly limit refused it in ends.
  const usageLimited = run.error?.kind === "usage-limit";
  const now = useNowUntil([
    ...(usageLimited ? [run.error?.resetsAt, ranOn(run, accounts.accounts)?.out?.until] : []),
    atLimit?.refused.resetsAt,
  ]);
  // While the limit refuses it, Try again would only be refused again: the refusal's own buttons
  // stand in its place.
  const refusing = useStillRefused(atLimit?.refused, bots, now) || weekHolds;
  const [computerUseResult, setComputerUseResult] = useState<ComputerUseChange | null>(null);
  const [changingComputerUse, setChangingComputerUse] = useState(false);
  // The latest Computer Use press: a failed Put back or Turn it back on says so while still off.
  const [pressed, setPressed] = useState<"off" | "put-back" | "on" | null>(null);
  // What this card's own presses last established; a press that failed leaves it as it was.
  const [known, setKnown] = useState<"off" | "on" | null>(null);
  const [undoClock, setUndoClock] = useState(Date.now);
  const undoExpiresAt =
    computerUseUndo?.taskKey === taskKey && computerUseUndo.runId === run.id
      ? computerUseUndo.expiresAt
      : null;
  useEffect(() => {
    if (undoExpiresAt === null) return;
    const timer = setTimeout(() => setUndoClock(Date.now()), undoExpiresAt - Date.now());
    return () => clearTimeout(timer);
  }, [undoExpiresAt]);
  const [rawOpen, setRawOpen] = useState(false);
  const [rawRead, setRawRead] = useState<RunRawRead | null>(null);
  const { copied: requestCopied, copy: copyRequestId } = useCopied();
  const requestRef = useRef<HTMLPreElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const [check, setCheck] = useState<RunCheck | null>(null);
  // A new viewer can have the same machine, welcome and task as the one that opened this.
  const [viewer, setViewer] = useState(bridge);
  if (viewer !== bridge) {
    setViewer(bridge);
    setCheck(null);
  }
  const activeCheck = useRef<RunCheck | null>(null);
  useLayoutEffect(() => {
    activeCheck.current = check?.closed ? null : check;
    return () => {
      activeCheck.current = null;
    };
  }, [check]);
  const source = { connection, accounts, bots, engineAgents: programs.engineAgents };
  if (
    check &&
    (check.plan.runId !== run.id ||
      check.plan.botId !== bot.id ||
      check.plan.subscription !== run.error?.subscription ||
      !canCheck(source, check.plan))
  )
    setCheck(null);
  const recoveryRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  // "Try again at …" and Cancel take each other's place: focus follows once the press is through.
  const resetRef = useRef<HTMLButtonElement>(null);
  const resetPressed = useRef<"wait" | "cancel" | null>(null);
  const waitsForReset = run.atReset?.state === "waiting";
  useEffect(() => {
    if (resetPressed.current === null || settingReset) return;
    if (resetError === null && waitsForReset !== (resetPressed.current === "wait")) return;
    resetPressed.current = null;
    (resetRef.current ?? retryRef.current)?.focus();
  }, [waitsForReset, settingReset, resetError]);
  const turnOnRef = useRef<HTMLButtonElement>(null);
  const repairHadFocus = useRef(false);
  useEffect(() => {
    if (!repairHadFocus.current || !computerUseResult || changingComputerUse) return;
    repairHadFocus.current = false;
    if (computerUseResult === "off" || computerUseResult === "already-off")
      (retryRef.current ?? undoRef.current)?.focus();
    else (recoveryRef.current ?? turnOnRef.current ?? undoRef.current ?? retryRef.current)?.focus();
  }, [computerUseResult, changingComputerUse]);
  // Dismiss and the line swap places; focus follows to what replaced it.
  const moved = useRef(false);
  const lineRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (dismissed ? lineRef : closeRef).current?.focus();
  }, [dismissed]);
  const toggle = (next: boolean) => {
    moved.current = true;
    setDismissed(next);
  };
  const ending = endingOf(run, transcript);
  // Its row on the Mac says "Stopped" for a moment, in this line's place.
  const saysStopped = useStoppedWord(run.id);
  if (!ending || saysStopped) return null;
  // With a team, a message is sent again only by the one who sent it, in a chat of theirs, to a bot
  // that takes theirs.
  const elses = othersChat || isElses(transcript, run.anchorItemId) || !takesChats(bot);
  // Whoever has the chat's message box, as the conversation decides it (`interactive`).
  const writes =
    connection !== undefined &&
    canOperate(connection) &&
    connection.onlyReads !== true &&
    !othersChat &&
    takesChats(bot);
  // Only the person's own message goes again: never another bot's, nor its bot's own brief.
  const asked = transcript.items[rowAt(transcript.items, run.anchorItemId)];
  // A service question belongs to its original thread. Resending here would start a separate run.
  const askThere = asked?.via && `Ask again in ${SERVICE_NAMES[asked.via]}.`;
  const persons = asked && !askThere && isPersonsOwn(asked, []) ? asked.id : null;
  const about = asked?.app;
  const withoutApp = about && apps && !apps.some((app) => app.id === about) ? about : undefined;
  // On the engine nothing is sent again while the connection is away or this chat hasn't caught up
  // on it: a press then would be kept and go later, without a press.
  const behind =
    connection?.engine === true &&
    (connection.status !== "connected" || !transcriptInSync(connection, transcript));
  const binding = connection?.engine
    ? accounts.bindings.find((each) => each.botId === bot.id)
    : undefined;
  const retryOn = retryTarget(connection, bot, binding, programs.workMachines);
  const movedAfterFailure =
    run.error?.kind === "other" &&
    run.failedOn === undefined &&
    run.error.worksOn === undefined &&
    retryOn?.worksOn === null &&
    binding?.provider !== "claude" &&
    ranOn(run, accounts.accounts)?.provider === "claude";
  const retryHere =
    (retryError || movedAfterFailure) &&
    connection &&
    retryPlace(retryOn, binding, accounts.accounts, programs.workMachines, connection);
  // What a restart did to the run, from the record; an earlier engine's restart stop says only
  // `restarted`, and is drawn as it was.
  const restart = restartNoteOf(run, bot.name);
  // An engine from before sends the first message alone, so no number is named for it.
  const sends = connection?.sendsRunAgain === true ? run.sendsAgain : undefined;
  // A run waiting on its question says nothing here: its card, which stays answerable, and the
  // bar that says it asked, say it.
  if (ending.kind === "stopped" && restart?.kind === "waiting") return null;
  // Stopped before its bot had the message: it says so, and offers to send it, as a restart's does.
  const notGiven = ending.kind === "stopped" && run.notGiven === true;
  if (
    ending.kind === "stopped" &&
    (notGiven || ((run.restarted || restart) && restart?.kind !== "resumed"))
  ) {
    // A run with no message of its own here (one a history window began inside) has nothing to send.
    // Only a run whose message never reached its agent offers to send it again.
    const again = restart === undefined || restart.sendAgain;
    const may = again && !elses && !runNow && !run.sentAgain && (!notGiven || writes);
    const available = may ? persons : null;
    const messageId = connection?.engine && !retryOn ? null : available;
    const handoffs = run.handoffs ? handoffLines(run.handoffs, nameOfBot(bots)) : [];
    const sendAgain = (pastWeek = false) => {
      if (behind || !messageId) return;
      beforeRetry();
      const past = pastWeek && { pastWeekLimit: true as const };
      goAgain(messageId, () =>
        bridge.invoke({
          type: "sendAgain",
          key: taskKey,
          messageId,
          ...past,
          ...(retryOn && { retryOn }),
        }),
      );
    };
    return (
      <div className="turn-note" data-testid="stop-note" data-run={run.id}>
        <span className="glyph" data-state="stopped" aria-hidden="true" />
        <div>
          <p>
            <b>
              {notGiven
                ? NEVER_REACHED
                : (restart?.title ?? `${bot.name} stopped when Clawtrate restarted.`)}
            </b>
            {messageId && !refusing && (
              <>
                {" "}
                {notGiven && `${SEND_IT_AGAIN} `}
                <button
                  ref={retryRef}
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={retrying || behind}
                  onClick={() => sendAgain()}
                >
                  {notGiven ? "Send again" : "Try again"}
                </button>
              </>
            )}
            {again && !notGiven && runNow?.plain && <> {runNow.plain}</>}
          </p>
          {messageId && !refusing && (
            <SendsAll count={sends} {...(notGiven && { press: "Send again" })} />
          )}
          {again && askThere && <p>{askThere}</p>}
          {available && update && <p>{update}</p>}
          {again && !notGiven && runNow?.under}
          {restart?.lines.map((line) => (
            <p key={line} data-testid="restart-line">
              {line}
            </p>
          ))}
          {restart?.goesOn && writes && <p data-testid="restart-line">{GO_ON}</p>}
          {/* Review work only where it has somewhere to go. */}
          {restart?.review && reviewable && (
            <p>
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={(event) => reviewWork(run, event.currentTarget)}
              >
                Review work
              </button>
            </p>
          )}
          {handoffs.length > 0 && <HandoffList lines={handoffs} />}
          {retryError && (
            <p data-testid="retry-error">
              {retrySaid} {messageId && retryHere}
            </p>
          )}
          {atLimit && (
            <WeekLimitRefusal
              at={atLimit}
              title={NOT_SENT_AGAIN}
              replaces
              // Over once there is nothing to send, as when another device sent it.
              {...(!messageId && { stands: false })}
              announce={announce}
              fallbackFocus={retryRef}
              disabled={retrying || behind}
              onSend={() => sendAgain(true)}
              onOver={() => setAtLimit(null)}
            />
          )}
        </div>
      </div>
    );
  }
  if (ending.kind === "stopped") {
    // On the engine, from the record: each run by its task, a bot with no name "another bot".
    const handoffs = run.handoffs ? handoffLines(run.handoffs, nameOfBot(bots)) : null;
    const also = handoffs ? [] : stoppedWithLines(run, (key) => botOfSession(bots, key));
    return (
      <div className="turn-note" data-testid="stop-note" data-run={run.id}>
        <span className="glyph" data-state="stopped" aria-hidden="true" />
        <div>
          {ending.timeouts !== null ? (
            <p>
              <b>Stopped: {ending.timeouts} steps in a row got no answer.</b> The computer{" "}
              {bot.name} works on may not be responding. Completed actions are not undone.
            </p>
          ) : ending.followUp ? (
            <p>
              <b>{ending.after ? `Stopped after ${ending.after}.` : "Stopped."}</b> The gateway
              started this turn on its own after your Stop of the one before, so Clawtrate stopped
              it too. Completed actions are not undone.
            </p>
          ) : (
            <p>
              <b>
                {ending.after ? `Stopped after ${ending.after}` : "Stopped"}
                {ending.elsewhere ? "," : "."}
              </b>{" "}
              {ending.elsewhere ? "with no local Stop confirmed. " : ""}
              Completed actions are not undone.
            </p>
          )}
          {ending.timeouts === null && steersMayRun(run, transcript) && (
            <p>The gateway may still run messages it already accepted.</p>
          )}
          {(run.omittedTools ?? 0) > 0 && (
            <p>Some actions are no longer shown. Other bots' work may continue.</p>
          )}
          {handoffs
            ? handoffs.length > 0 && <HandoffList lines={handoffs} />
            : also.length > 0 && (
                <ul className="turn-note-list" data-testid="stopped-with">
                  {also.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
        </div>
      </div>
    );
  }
  if (ending.kind === "stop-unknown") {
    return (
      <div className="turn-note" data-testid="stop-note" data-run={run.id}>
        <span className="glyph" data-state="stopped" aria-hidden="true" />
        <p>
          <b>Stop requested.</b> The gateway has not confirmed that the turn stopped.
        </p>
      </div>
    );
  }
  if (ending.kind === "finished-before-stop") {
    return (
      <div className="turn-note" data-testid="stop-note" data-run={run.id}>
        <span className="glyph" data-state="done" aria-hidden="true" />
        <p>
          <b>Finished before Stop took effect.</b> The turn completed normally.
        </p>
      </div>
    );
  }
  // On the engine, a run its machine dropped before its end was known: the engine's own line, and
  // nothing offered, since it never restarts by itself.
  if (connection?.engine === true && run.error?.kind === "machine-away") {
    return (
      <div className="turn-note" data-testid="cut-off-note" data-run={run.id}>
        <span aria-hidden="true" />
        <p>{run.error.message}</p>
      </div>
    );
  }
  if (folderExplains(folderWords(bot), run.error?.message)) return null;
  // A send the gateway refused already says so under your message.
  if (run.error?.kind === "not-started") return null;
  // On the engine, a turn its subscription's moved or changed folder stopped, as the record says:
  // the engine's own line, which opens the subscription the turn was to run on under Providers.
  const homeChanged =
    connection?.engine === true && run.error?.kind === "home-changed"
      ? ranOn(run, accounts.accounts)
      : undefined;
  // A message the gateway couldn't run: why, and the ways forward (#663).
  const there = run.failedOn ?? run.error?.worksOn;
  // Another computer runs only its program's default sign-in. Its subscription id names
  // the program, even if the bot now uses another one and this computer has no such account.
  const runSubscription = run.error?.subscription;
  const remoteAgent =
    there !== undefined && runSubscription && Object.hasOwn(ENGINE_AGENT_NAMES, runSubscription)
      ? runSubscription
      : undefined;
  const remoteName = remoteAgent && ENGINE_AGENT_NAMES[remoteAgent];
  const ranAt =
    there === undefined ? connection?.computer : ranOnComputer(programs.workMachines, there);
  const error = turnErrorOf(
    run,
    ending,
    transcript,
    taskKey,
    bot.name,
    there === undefined ? (connection ?? undefined) : { engine: true, computer: ranAt },
  );
  // A turn the engine's agent wouldn't run on its model, effort or speed: the model it asked for by
  // the name its agent gives it, else the engine's words, and its program's own under Details.
  const refused = connection?.engine === true && run.error?.kind === "model-refused";
  const { notRun, repeated, cause, title, reason, resentAway, ...planned } = refused
    ? {
        ...error,
        reason: refusedModelReason(
          run.error?.choice,
          run.error?.message ?? error.reason,
          { accounts, botId: bot.id, workMachines: programs.workMachines },
          there,
          there === undefined ? ranOn(run, accounts.accounts)?.id : undefined,
          remoteAgent,
        ),
        details: run.error?.detail ?? null,
      }
    : error;
  // On the engine, a usage-limited turn the used-up card doesn't take (its reset reached or passed,
  // or its subscription gone or moved): the reason the record types, never a reading of the
  // provider's words, whose own detail stays under Details. Nothing is named, moved or run from it.
  const limited = connection?.engine === true && run.error?.kind === "usage-limit";
  // On the engine, a reason short enough is said on the card.
  const short =
    connection?.engine === true &&
    reason === REASON_UNDER_DETAILS &&
    !(limited || homeChanged || reasonInView)
      ? shortReason(planned.details)
      : null;
  // What the card says whole isn't said again under Details.
  const repeats = connection?.engine === true && !homeChanged && planned.details?.trim();
  const details = repeats === (short ?? reason) ? null : planned.details;
  // One recorded before turns named their subscription also says the reset time it reported, while
  // that is still ahead.
  const limitResets =
    limited &&
    run.error?.subscription === undefined &&
    run.error?.resetsAt !== undefined &&
    run.error.resetsAt > now
      ? run.error.resetsAt
      : null;
  // On the engine, Try again sends the run's own message again, with its links and files, from
  // what the engine holds: what this device still holds of it doesn't matter there. Once the copy
  // is in the chat, it isn't offered again (`Run.sentAgain`).
  const again = connection?.engine === true ? persons : null;
  // The same files are over the limit again while the bot works on another computer.
  const overElsewhere = bot.worksOn !== undefined && run.error?.message === OVER_ELSEWHERE;
  const available: Resend | null =
    askThere || elses || runNow || run.sentAgain || overElsewhere
      ? null
      : again === null
        ? planned.resend
        : { kind: "again", messageId: again };
  const retry = !askThere && again === null && !othersChat && !runNow ? planned.retry : null;
  if (resentAway) return null;
  // The clock alone on the day it failed, however much later it is read.
  const resetTime = run.atReset && untilWords(run.atReset.at, run.endedAt ?? now);
  const computer = connection?.computer ?? "this computer";
  // Its message went again at the plan's reset: said here, as the same words stand below it.
  if (run.atReset?.state === "sent") {
    const { at, triedAt } = run.atReset;
    return (
      <div className="turn-note" data-testid="tried-at-reset" data-run={run.id}>
        <span aria-hidden="true" />
        <p>
          {triedAt === undefined
            ? RUNS_ON_WORDS.triedAt(resetTime!)
            : RUNS_ON_WORDS.triedLate(
                clockTime(triedAt),
                clockTime(at),
                notRunningWords(connection),
              )}
        </p>
      </div>
    );
  }
  // The person's own message, the last thing in this chat, can go again at the reset the run gave.
  const waits = run.atReset?.state === "waiting" ? run.atReset.at : null;
  const resets = waits ?? run.error?.resetsAt ?? null;
  const mayWait =
    limited &&
    connection?.sendsAtReset === true &&
    connection.canOperate &&
    available !== null &&
    !asked?.notAtReset &&
    transcript.runs.at(-1)?.id === run.id;
  // One that waits stands until the engine says what became of it: by this clock its time may have
  // come while the engine still sends it.
  const atReset: AtReset | null =
    resets !== null && (waits !== null || (mayWait && resets > now))
      ? {
          at: resets,
          waiting: waits !== null,
          busy: settingReset || behind || elses,
          error: resetError,
          button: resetRef,
          set: (cancel) => {
            resetPressed.current = cancel ? "cancel" : "wait";
            setResetError(null);
            setSettingReset(true);
            void bridge
              .invoke({
                type: "sendAtReset",
                key: taskKey,
                runId: run.id,
                ...(cancel && { cancel: true as const }),
              })
              .catch((error: unknown) =>
                setResetError(error instanceof Error ? error.message : String(error)),
              )
              .finally(() => setSettingReset(false));
          },
        }
      : null;
  const replied = transcript.items.some(
    (item) => item.role === "assistant" && item.runId === run.id,
  );
  const firstPlan =
    binding?.account && bot.worksOn === undefined && run.failedOn === undefined && connection
      ? firstFailurePlan(run, replied, binding.account, { ...source, connection })
      : undefined;
  const movedOn = firstPlan !== undefined && binding?.account !== firstPlan.id;
  const unpaid = movedOn ? undefined : firstPlan;
  // Try again: the run's message sent again, as this card's button and the used-up card's send it.
  // One whose agent was missing or wanted a sign-in goes only while the bot works as the run did, on
  // its plan and computer: its words and files go nowhere else. This app may not have heard of a
  // move, or not be told, so the engine checks. One that can't is sent nothing.
  const asRan =
    !movedOn &&
    connection?.engine === true &&
    shouldRetryAsRun(connection, bot, binding, programs.workMachines, run);
  // On the engine an immediate retry always names where it runs. One at a reset has its own check.
  const resend =
    connection?.engine && ((!asRan && !retryOn) || available?.kind === "text") ? null : available;
  const retryUpdate =
    available && (!resend || (!connection?.sendsAsRun && !retryError)) ? update : null;
  const tryAgain = (pastWeek = false, omitApp?: string, destination = retryOn) => {
    if (!resend || behind) return;
    beforeRetry();
    const past = {
      ...(pastWeek && { pastWeekLimit: true as const }),
      ...(asRan ? { asRun: run.id } : destination && { retryOn: destination }),
      ...(omitApp && { withoutApp: omitApp }),
    };
    const go = (): Promise<unknown> =>
      notRun
        ? bridge.invoke({
            type: "retryNotRun",
            key: taskKey,
            runId: run.id,
            stamp: gatewayStamp(connection),
            ...past,
          })
        : resend.kind === "again"
          ? bridge.invoke({
              type: "sendAgain",
              key: taskKey,
              messageId: resend.messageId,
              ...past,
            })
          : resend.kind === "retained"
            ? bridge.invoke({ type: "retryNotRun", key: taskKey, runId: resend.runId, ...past })
            : bridge.invoke({
                type: "sendMessage",
                key: taskKey,
                text: resend.text,
                mode: "auto",
                attachmentIds: [],
                ...(resend.replyToId ? { replyToId: resend.replyToId } : {}),
              });
    goAgain(run.anchorItemId, go, omitApp);
  };
  const refusedOver = (send: typeof tryAgain) =>
    atLimit && (
      <WeekLimitRefusal
        at={atLimit}
        title={NOT_SENT_AGAIN}
        replaces
        announce={announce}
        fallbackFocus={retryRef}
        disabled={retrying || behind}
        onSend={() => send(true, atLimit.withoutApp)}
        onOver={() => setAtLimit(null)}
      />
    );
  const refusedAtLimit = refusedOver(tryAgain);
  // Stopped at the plan's reset by its bot's weekly limit: why, until when, and what gets past it,
  // as a press of Try again would say. It stays drawn once that is over, for the notice of a change.
  const stoppedAt = resend === null || atLimit ? undefined : run.atReset?.week;
  const mayChange = connection !== undefined && canChangeBots(connection);
  const stoppedAtReset = stoppedAt && (
    <WeekLimitRefusal
      at={{
        refused: { botId: bot.id, botName: bot.name, ...stoppedAt, mayChange },
        reason: `${WEEK_LIMIT_WORDS.reached(
          bot.name,
          bot.weekLimit?.tokens ?? stoppedAt.tokens,
          stoppedAt.resetsAt,
        )}${mayChange ? "" : ` ${WEEK_LIMIT_WORDS.managers}`}`,
      }}
      title={RUNS_ON_WORDS.notTried(resetTime!)}
      stands={weekHolds}
      announce={announce}
      fallbackFocus={retryRef}
      disabled={retrying || behind}
      onSend={() => tryAgain(true)}
      onOver={() => {}}
    />
  );
  // The try promised for the reset that the engine gave up, and why: then the press is Try now.
  const gaveUp = ["missed", "not-sent", "moved"].includes(run.atReset?.state ?? "");
  // The record doesn't keep when: with that time still to come, it can't have been then.
  const early = run.atReset?.state === "not-sent" && now < run.atReset.at;
  const notTried =
    !gaveUp || (stoppedAt && weekHolds)
      ? null
      : run.atReset?.state === "moved"
        ? RUNS_ON_WORDS.tryCancelled(resetTime!, `${bot.name} moved`)
        : early
          ? RUNS_ON_WORDS.tryCancelled(resetTime!, `${bot.name} couldn't run`)
          : RUNS_ON_WORDS.notTriedAt(
              resetTime!,
              run.atReset?.state === "missed"
                ? notRunningWords(connection)
                : withoutApp
                  ? "the app was removed"
                  : run.atReset?.week
                    ? WEEK_LIMIT_WORDS.hadReached(bot.name)
                    : `${bot.name} couldn't run`,
            );
  const againWord = withoutApp ? "Send without app" : gaveUp ? RUNS_ON_WORDS.tryNow : "Try again";
  const pressAgain = () => tryAgain(false, withoutApp);
  const sendsAll = resend !== null && !refusing ? sends : undefined;
  /** The card's own Try again, for a card that draws it itself; null where nothing can be sent. */
  const retryOf = () =>
    resend
      ? {
          word: againWord,
          send: pressAgain,
          busy: retrying,
          error: retryError,
          atLimit: refusedAtLimit,
          refusing,
          button: retryRef,
          held: behind,
        }
      : null;
  // Get help on the failure itself (#1649, F-654): what the bot's account, sign-in and model look
  // like, and how the gateway ended this run, with the same repairs.
  const askHelp = openHelp && (
    <GetHelpButton
      subject={{ botId: bot.id, run: { key: taskKey, runId: run.id } }}
      quiet={false}
    />
  );
  // On the engine, a first message that needs a paid plan its account hasn't got: another program.
  const way =
    unpaid && connection?.status === "connected" && connection.canManage
      ? wayOn(bot, unpaid, source, now)
      : null;
  if (firstPlan && connection && binding && (movedOn || way))
    return (
      <NoPlan
        runId={run.id}
        chat={transcript.items.length > 0 ? taskKey : undefined}
        botName={bot.name}
        from={firstPlan}
        binding={binding}
        accounts={accounts}
        connection={connection}
        way={way}
        retryUpdate={askThere ?? retryUpdate}
        runNow={runNow}
        help={askHelp}
        retry={retryOf()}
      />
    );
  // On the engine, a turn its agent couldn't run, not there or signed out: why, and the one way on,
  // setup for a missing program, or a fresh check of the failed run's own plan. Try again stays
  // on the card. That page and record are the engine's computer's alone: of a turn on another
  // one, only Try again is offered, for once it is put right there.
  const agent = binding?.provider;
  const missing = run.error?.kind === "not-found";
  if (
    missing &&
    binding &&
    run.error?.subscription !== undefined &&
    binding.account !== `${agent}:${run.error.subscription}`
  ) {
    // Setup and Try again belong to the plan the run used. The new plan's
    // readiness says nothing about that run, even on the same computer.
    const previous = ranOn(run, accounts.accounts);
    const current = accounts.accounts.find((each) => each.id === binding.account);
    return (
      <div className="card fr-notice" data-testid="agent-missing" data-run={run.id}>
        <p className="fr-name">
          {previous ? agentName(previous) : (remoteName ?? "The agent program")} was missing on{" "}
          {ranAt ?? "this computer"} when this run started.
        </p>
        {current && (
          <p className="fr-line">
            Your next message uses {providerName(current, accounts.accounts)}.
          </p>
        )}
        {askThere && <p className="fr-line">{askThere}</p>}
        {retryUpdate && <p className="fr-line">{retryUpdate}</p>}
      </div>
    );
  }
  // One plan is all its sign-in is for: refused for want of a sign-in, it is signed out.
  const onePlan =
    (agent === "opencode" && run.error?.message?.startsWith("OpenCode isn't signed in.")) ||
    ((agent === "kiro" || agent === "copilot") &&
      programs.engineAgents?.some((each) => each.agent === agent && each.signsInBy !== undefined));
  if (
    connection?.engine === true &&
    (agent === "claude" ||
      agent === "codex" ||
      ((agent === "opencode" || agent === "kiro" || agent === "copilot") && onePlan)) &&
    (missing ||
      unpaid ||
      run.error?.kind === "not-signed-in" ||
      (onePlan && run.error?.kind === "auth-required"))
  ) {
    const where = ranAt ?? "this computer";
    // A sign-in is one subscription's: named as Settings names it, for the one the run ran on.
    const ran = missing || there !== undefined ? undefined : ranOn(run, accounts.accounts);
    const name = ran
      ? providerName(ran, accounts.accounts)
      : (remoteName ?? AGENT_FACTS[agent].name);
    // Ready only by a look that ended after the turn did: an earlier one said ready before it failed.
    const look = programs.engineAgents?.find((each) => each.agent === agent);
    const plan =
      missing || there !== undefined
        ? null
        : planForRun(source, bot.id, run.id, run.endedAt, run.error?.subscription);
    const account = plan && accounts.accounts.find((each) => each.id === plan.profileId);
    const checked = plan && account && look && signInState(plan, look, account, check);
    const status = unpaid && checked === "ready" ? "needs-plan" : checked;
    const ready = missing
      ? there === undefined &&
        look?.state === "ready" &&
        look.checkFailed === undefined &&
        typeof look.lookedAt === "number" &&
        run.endedAt !== null &&
        look.lookedAt > run.endedAt
      : status === "ready";
    const canRepair =
      connection.canManage && runsComputer(connection) && (missing || plan !== null);
    const checkAgain = () => {
      activeCheck.current = null;
      if (plan)
        void checkRunPlan(
          plan,
          () => bridge.getState(),
          (command) => bridge.invoke(command),
          setCheck,
        );
    };
    // A press goes by the record as it is then: the bot can have moved to another computer or plan
    // since the card was drawn.
    const tryHere = (pastWeek?: boolean) => {
      if (!plan || canRetry(bridge.getState(), plan, check)) tryAgain(pastWeek);
    };
    const retries = ready || there !== undefined;
    // Only where a press goes there again: its bot may be on another computer or plan since.
    const goesThere = stillAsItRan(bot, binding, programs.workMachines, run);
    const putRightThere =
      there !== undefined && goesThere && !unpaid && resend !== null && !refusing
        ? (missing ? FR.installThenTry : FR.signInThenTry)(name, where)
        : null;
    // An account that named no paid plan may have one: its message can go again beside the check.
    const goesAgain = retries || unpaid !== undefined;
    const unpaidAgain = unpaid && resend && !refusing && runNow === undefined && (
      <button
        ref={retryRef}
        type="button"
        className="button"
        data-size="sm"
        disabled={retrying || behind}
        onClick={pressAgain}
      >
        {againWord}
      </button>
    );
    return (
      <div className="card fr-notice" data-testid="agent-missing" data-run={run.id}>
        <p className="fr-name">{ready ? FR.readyOn(name, where) : FR.cantAnswer(bot.name)}</p>
        {!ready && (
          <p className="fr-line">
            {unpaid
              ? NO_PLAN_WORDS.line
              : missing
                ? there === undefined && cantStart(accounts.accounts, agent)
                  ? FR.cantStartOn(name, where)
                  : FR.notOn(name, where)
                : FR.notSignedInOn(name, where)}
          </p>
        )}
        {putRightThere && <p className="fr-line">{putRightThere}</p>}
        {askThere && <p className="fr-line">{askThere}</p>}
        {goesAgain && retryError && (
          <p className="fr-line" role="alert">
            {retryError}
          </p>
        )}
        {goesAgain && refusedOver(unpaid ? tryAgain : tryHere)}
        {goesAgain && <SendsAll count={sendsAll} className="fr-line" />}
        {goesAgain && runNow?.button && <div className="fr-acts">{runNow.button}</div>}
        {goesAgain && runNow?.under}
        {(retries ? resend !== null && !refusing : canRepair || askHelp || unpaidAgain) && (
          <div className="fr-acts">
            {(retries || canRepair) && (
              <button
                ref={unpaidAgain ? undefined : retryRef}
                type="button"
                className="button"
                data-size="sm"
                // On another computer it would fail again until someone was there.
                {...(there === undefined && { "data-variant": "primary" })}
                disabled={retries && (retrying || behind)}
                onClick={
                  retries ? () => tryHere() : missing ? () => requestAgentsPage(agent) : checkAgain
                }
              >
                {retries ? "Try again" : missing ? FR.setUp : unpaid ? FR.checkAgain : FR.signIn}
              </button>
            )}
            {unpaidAgain}
            {/* Also for someone who can't sign it in: Get help says who can. */}
            {!retries && askHelp}
          </div>
        )}
        {retryUpdate && <p className="fr-line">{retryUpdate}</p>}
        {check && !check.closed && canRepair && plan && look && account && status && (
          <FirstRun
            agents={[look]}
            accounts={accounts.accounts}
            computer={where}
            away={!connection.scopes.includes("owner")}
            hello={connection.hello}
            stamp={gatewayStamp(connection)}
            first={false}
            opened={look.agent}
            repair={{
              account,
              status,
              answered: check.phase === "checked",
              checkAgain,
              current: () =>
                activeCheck.current?.plan === check.plan && canCheck(bridge.getState(), check.plan),
              canStop: () => canStop(bridge.getState(), check.plan),
              note: (answer) => setCheck((was) => noteSignIn(was, check, answer)),
            }}
            onStart={() => {}}
            onClose={() => {
              activeCheck.current = null;
              setCheck(closeCheck);
            }}
          />
        )}
      </div>
    );
  }
  // On the engine, a turn its subscription's usage limit stopped, as the record says: which one is
  // used up and until when, then a move to another of the agent's, then Try again.
  const used = binding ? usedUpOf(run, accounts.accounts, now, { modelLimits: true }) : null;
  if (connection && binding && used) {
    // Only the person's unanswered message goes with a choice in this sheet. After any
    // action or partial reply, leave the decision to Try again on the moved card.
    const worked = didAnything(run, replied) || run.handoffs?.length || run.closedCards.length;
    const retryAfterMove =
      retryOn?.worksOn === null &&
      canOperate(connection) &&
      connection.onlyReads !== true &&
      !behind &&
      !retrying &&
      !refusing &&
      resend?.kind === "again" &&
      !bot.arriving &&
      binding.account === used.account.id
        ? worked
          ? "manual"
          : (subscription: string) => tryAgain(false, undefined, { ...retryOn, subscription })
        : undefined;
    return (
      <UsedUp
        runId={run.id}
        chat={transcript.items.length > 0 ? taskKey : undefined}
        botName={bot.name}
        used={used}
        retryAfterMove={retryAfterMove}
        retryUpdate={retryUpdate}
        binding={binding}
        model={parseModelRef(chatsModel)?.model ?? binding.model}
        accounts={accounts}
        connection={connection}
        help={askHelp}
        askThere={askThere}
        runNow={runNow}
        atReset={atReset}
        notTried={notTried}
        sendsAll={sendsAll}
        announce={announce}
        retry={retryOf()}
      />
    );
  }
  const computerUse = cause?.kind === "computer-use-timeout";
  const canManage = connection?.status === "connected" && connection.canManage;
  // A rule its agent can't be held to stopped it: its Rules page, for whom the page lets change them.
  const openRules = connection?.engine === true && connection.canManage && run.error?.rules;
  const undo = undoExpiresAt !== null && undoExpiresAt > undoClock;
  const readback =
    !computerUseResult || computerUseResult === "unconfirmed"
      ? (run.computerUseReadback ?? computerUseResult)
      : computerUseResult;
  const computerUseOff =
    !run.retryGatewayChanged &&
    (undoExpiresAt !== null ||
      (known ?? (run.computerUseReadback === "already-off" ? "off" : null)) === "off");
  // Turning Computer Use off is the gateway's setting: the engine has none to change.
  const repair =
    computerUse && repeated && !computerUseOff && !run.retryGatewayChanged && !connection?.engine;
  // Off with no Put back left (its receipt was lost, another writer turned it off, or its week
  // ended): a new change can turn it on again.
  const turnBackOn = computerUse && computerUseOff && !undo;
  const changeComputerUse = (press: "off" | "put-back" | "on") => {
    repairHadFocus.current =
      document.activeElement ===
      (press === "put-back"
        ? undoRef.current
        : press === "on"
          ? turnOnRef.current
          : recoveryRef.current);
    setChangingComputerUse(true);
    setComputerUseResult(null);
    setPressed(press);
    const settle = (result: ComputerUseChange) => {
      setComputerUseResult(result);
      setKnown((was) =>
        result === "off" || result === "already-off"
          ? "off"
          : result === "restored" || result === "on"
            ? "on"
            : result === "changed"
              ? null
              : was,
      );
    };
    void bridge
      .invoke({
        type: "changeNotRunComputerUse",
        key: taskKey,
        runId: run.id,
        restore: press === "put-back",
        stamp: gatewayStamp(connection),
        ...(press === "on" ? { turnOn: true } : {}),
      })
      .then(settle, () => settle("not-sent"))
      .finally(() => setChangingComputerUse(false));
  };
  // What the last press came to; a turn-off's own read-back stands in for its unconfirmed answer.
  const said = pressed === "off" || pressed === null ? readback : computerUseResult;
  // Like the card's other ways, never on a card whose gateway has since been replaced.
  const connectAccount =
    !run.retryGatewayChanged &&
    connection?.canManage &&
    connection.status === "connected" &&
    ending.kind === "not-run" &&
    (ending.cause?.kind === "no-account" || ending.cause?.kind === "account-missing");
  if (dismissed) {
    return (
      <button
        ref={lineRef}
        type="button"
        className="event-line turn-error-line"
        data-testid="turn-error-line"
        onClick={() => toggle(false)}
      >
        {title}
        {/* Put away, its message still goes at the reset. */}
        {waits !== null &&
          ` · ${RUNS_ON_WORDS.tryingAtIfAwake(untilWords(waits, Math.min(waits, now)), computer)}`}
      </button>
    );
  }
  // A stop at the turn limit stops the other bots' runs it started too, as Stop does (F-296).
  const also =
    ending.kind === "turn-limit" ? stoppedWithLines(run, (key) => botOfSession(bots, key)) : [];
  // A refused model: the menu of the model the run went by, as a model the gateway couldn't run offers it.
  // On the engine, each only where the menu it leads to can be used: a chat's own model by who may
  // change that chat, and what is the bot's by who may change bots.
  const usable = (way: "model" | "account") => {
    if (connection?.engine !== true) return true;
    const state = bridge.getState();
    if (way !== "model" || !chatsOwnModel(state, bot.id, taskKey)) return connection.canManage;
    const task = state.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
    return canOperate(connection) && !task?.cantChange;
  };
  const offered = refused ? (["model"] as const) : (notRun?.ways ?? []);
  const ways = run.retryGatewayChanged ? [] : offered.filter(usable);
  const helpable =
    Boolean(openHelp) &&
    !run.retryGatewayChanged &&
    (ending.kind === "not-run" || ending.kind === "failed" || ending.kind === "gateway-timeout");
  const helpButton = helpable && askHelp;
  // A refused model leads with Change model: the same one sent again is refused again.
  const tryFirst =
    !refused && !repeated && (cause?.kind === "other" || cause?.kind === "computer-use-timeout");
  const timedOut = ending.kind === "turn-limit" && !run.retryGatewayChanged;
  const mayChangeLimit = (now: typeof connection) =>
    now.status === "connected" &&
    !now.onlyReads &&
    !now.cantSetTurnLimit &&
    (!now.engine || now.canManage) &&
    now.gatewayId === connection.gatewayId &&
    now.target === connection.target;
  const changeLimit = timedOut && openSettings && mayChangeLimit(connection);
  // Continue is a new message, never a replay of the request or its attachments.
  const goOn =
    timedOut &&
    connection?.engine === true &&
    connection.canOperate &&
    !connection.onlyReads &&
    !elses &&
    !askThere &&
    !runNow &&
    persons !== null &&
    !run.sentAgain &&
    !bot.missingFolder &&
    !bot.needsSubscription &&
    transcript.runs.at(-1)?.id === run.id;
  const continueReply = async () => {
    if (!goOn || continuing.current || retrying || behind || refusing) return;
    const now = bridge.getState();
    const live = now.transcripts[taskKey];
    const latest = live?.runs.at(-1);
    const task = now.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
    if (
      !now.connection.engine ||
      now.connection.gatewayId !== connection.gatewayId ||
      now.connection.target !== connection.target ||
      now.connection.status !== "connected" ||
      !now.connection.canOperate ||
      now.connection.onlyReads ||
      !task ||
      task.cantWrite ||
      task.running ||
      !now.bots.some(
        (each) =>
          each.id === bot.id &&
          each.createdAt === bot.createdAt &&
          !each.missingFolder &&
          !each.needsSubscription &&
          takesChats(each),
      ) ||
      !transcriptInSync(now.connection, live) ||
      !latest ||
      latest.id !== run.id ||
      latest.sentAgain
    ) {
      setContinueError("This chat changed. Check the latest message before continuing.");
      return;
    }
    continuing.current = true;
    setContinueError(null);
    setContinued(true);
    try {
      await bridge.invoke({
        type: "sendMessage",
        key: taskKey,
        text: "Go on",
        mode: "auto",
        attachmentIds: [],
        sendId: newSendId(),
      });
    } catch (error) {
      // An unanswered send has its own row and may still arrive.
      if (unansweredSend(error)) return;
      continuing.current = false;
      setContinued(false);
      setContinueError(error instanceof Error ? error.message : String(error));
    }
  };
  // A specific action leads the card when there is one.
  const retryIsFirst = !goOn && error.retryLeads && (tryFirst || ways.length === 0);
  const wayButton = (way: (typeof ways)[number]) => (
    <button
      key={way}
      type="button"
      className="button"
      data-size="sm"
      onClick={() =>
        way === "model"
          ? requestRunModel(bridge.getState(), bot.id, taskKey)
          : requestBotSettings(bot.id, way)
      }
    >
      {way === "model" ? "Change model" : "Change account"}
    </button>
  );
  // On the engine, its program there is too old for this bot, as the record says now: no run of it
  // starts until that is updated, which the last run's card offers.
  const program = programs.engineAgents?.find((each) => each.agent === binding?.provider);
  const updates = updateForRun(program, bot, run, transcript.runs.at(-1));
  const requestId = run.requestId ?? null;
  // The engine keeps a failed turn's sentence, never its program's raw output: no Raw there.
  const raw = connection?.engine === true ? undefined : run.error?.raw;
  const showDetails = Boolean(requestId || raw || details);
  const tries = resend !== null && !refusing && !(waits !== null && waits <= now);
  const showRaw = (open: boolean) => {
    setRawOpen(open);
    // Read when it is opened, as a step's raw is; it is not in the state.
    if (open && raw && !rawRead)
      void bridge.invoke({ type: "readRunRaw", key: taskKey, runId: run.id }).then(
        (read) => setRawRead(read ?? { status: "not-kept", holds: null }),
        () => setRawRead({ status: "not-kept", holds: raw.holds }),
      );
  };
  const copyRequest = async () => {
    if (!requestId) return;
    if ((await copyRequestId(requestId)) === "copied") announce("Copied request ID");
    else {
      // The clipboard refused: the id above the button is selected for a manual copy.
      requestAnimationFrame(() => {
        if (requestRef.current) selectContents(requestRef.current);
      });
      announce("Couldn't copy. The text is selected.");
    }
  };
  return (
    <div
      className="card turn-error"
      role={history ? "group" : "alert"}
      data-testid="turn-error"
      data-run={run.id}
      {...(notRun
        ? {
            "data-not-run": ending.kind === "not-run" ? (ending.cause?.kind ?? "unsaid") : "silent",
          }
        : {})}
    >
      <WarnIcon />
      <p className="turn-error-title">{title}</p>
      <button
        ref={closeRef}
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Dismiss this error"
        title="Dismiss this error"
        // Only the card is put away: its message stays in the chat, also one that never ran.
        onClick={() => toggle(true)}
      >
        <CloseIcon />
      </button>
      {homeChanged && run.error?.message ? (
        <p className="turn-error-reason">
          <button
            type="button"
            className="link-button"
            data-testid="home-changed-line"
            onClick={() => requestProvidersPage(homeChanged.id)}
          >
            {run.error.message}
          </button>
        </p>
      ) : limited ? (
        <p className="turn-error-reason">{usageLimitReason(run.error!)}</p>
      ) : reasonInView && reason === REASON_UNDER_DETAILS ? null : (
        <p className="turn-error-reason">{short ?? reason}</p>
      )}
      {askThere && <p className="turn-error-reason">{askThere}</p>}
      {limitResets !== null && (
        <p className="turn-error-reason">
          {RUNS_ON_WORDS.reportedReset(untilWords(limitResets, now))}
        </p>
      )}
      {atReset && (
        <WaitsForReset
          atReset={atReset}
          now={now}
          computer={computer}
          className="turn-error-reason"
        />
      )}
      {atReset?.waiting && (
        <WeekOutlasts botId={bot.id} atReset={atReset} now={now} announce={announce} />
      )}
      {notTried && (
        <p className="turn-error-reason" data-testid="not-tried-at-reset">
          {notTried}
        </p>
      )}
      {repeated && !computerUseOff && (
        <p className="turn-error-reason">
          This happened on the previous attempt too. Sending again is unlikely to help.
        </p>
      )}
      {computerUse && !repeated && (
        <p className="turn-error-reason">This sometimes clears by itself.</p>
      )}
      {repair && (
        <p className="turn-error-reason">
          {canManage
            ? "This skips the Computer Use check at startup and automatic installation. Native tools set up separately can still work."
            : "Turning off Computer Use needs full control of the gateway."}
        </p>
      )}
      {computerUse && computerUseOff && (
        <p className="turn-error-reason" role="status">
          The Computer Use startup check is off on this gateway.
        </p>
      )}
      {turnBackOn && !canManage && (
        <p className="turn-error-reason">
          A device with full control of the gateway can turn it back on.
        </p>
      )}
      {computerUse &&
        !run.retryGatewayChanged &&
        (!computerUseOff || (pressed === "put-back" && undo) || pressed === "on") &&
        said &&
        COMPUTER_USE_RESULT[said] && (
          <p className="turn-error-reason" role="status">
            {COMPUTER_USE_RESULT[said]}
          </p>
        )}
      {ending.kind === "turn-limit" && (run.omittedTools ?? 0) > 0 && (
        <p className="turn-error-reason">
          Some actions are no longer shown. Other bots' work may continue.
        </p>
      )}
      {also.length > 0 && (
        <ul className="turn-note-list turn-error-reason" data-testid="stopped-with">
          {also.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {!retryError && resend && !asRan && retryHere && (
        <p className="turn-error-reason">{retryHere}</p>
      )}
      {retryError && (
        <p className="turn-error-reason" data-testid="retry-error">
          {retrySaid} {resend && !asRan && retryHere}
        </p>
      )}
      {retryUpdate && <p className="turn-error-reason">{retryUpdate}</p>}
      {run.retryGatewayChanged && (
        <p className="turn-error-reason">
          {run.retryFiles === "gone"
            ? "This message went to a different gateway. Its files are no longer available to retry."
            : "This message went to a different gateway, so it can't be retried here."}
        </p>
      )}
      {run.computerUseGatewayChanged && (
        <p className="turn-error-reason">
          The Computer Use setting belongs to the previous gateway.
        </p>
      )}
      {retry?.kind === "files-gone" && (
        <p className="turn-error-reason" data-testid="retry-files-gone">
          This device can no longer resend the files. To try again, attach them to a new message.
        </p>
      )}
      {retry?.kind === "files-unknown" && (
        <p className="turn-error-reason" data-testid="retry-files-unknown">
          This device can't tell whether this message had files. To try again, send it again with
          any files it had.
        </p>
      )}
      {(retry?.kind === "words-cut" ||
        ((retry?.kind === "files-gone" || retry?.kind === "files-unknown") && retry.wordsCut)) && (
        <p className="turn-error-reason" data-testid="retry-words-cut">
          The full text of this message isn't available here. To try again, send it again in full.
        </p>
      )}
      {/* Kept through a look, where it shows nothing: it knows its Check again was answered. */}
      {(updates || program?.state === "looking") && (
        <AgentUpdate agent={binding?.provider} className="turn-error-reason" />
      )}
      {tries && <SendsAll count={sendsAll} className="turn-error-reason" />}
      {runNow?.under}
      {continueError && (
        <p className="turn-error-reason" role="alert">
          {continueError}
        </p>
      )}
      {(goOn ||
        changeLimit ||
        resend ||
        runNow?.button ||
        openRules ||
        showDetails ||
        helpable ||
        connectAccount ||
        ways.length > 0 ||
        repair ||
        undo ||
        (turnBackOn && canManage)) && (
        <div className="turn-error-actions">
          {refusedAtLimit}
          {stoppedAtReset}
          {goOn && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="primary"
              disabled={continued || retrying || behind || refusing}
              onClick={() => void continueReply()}
            >
              Go on
            </button>
          )}
          {changeLimit && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                if (mayChangeLimit(bridge.getState().connection))
                  openSettings?.("general", false, "turn-limit");
              }}
            >
              Change the limit
            </button>
          )}
          {connectAccount && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => requestBotSettings(bot.id, "connect")}
            >
              Connect an account
            </button>
          )}
          {repair && canManage && (
            <button
              ref={recoveryRef}
              type="button"
              className="button turn-error-recovery"
              data-size="sm"
              disabled={changingComputerUse}
              onClick={() => changeComputerUse("off")}
            >
              Turn off Computer Use on this gateway
            </button>
          )}
          {!tryFirst && (repeated ? ways.slice(0, 1) : ways).map(wayButton)}
          {tries && (
            <button
              ref={retryRef}
              type="button"
              className="button"
              data-size="sm"
              data-variant={retryIsFirst ? "primary" : undefined}
              disabled={
                changingComputerUse ||
                (goOn && continued) ||
                retrying ||
                behind ||
                (Boolean(notRun) && (connection?.status !== "connected" || !connection.gatewayId))
              }
              onClick={pressAgain}
            >
              {againWord}
            </button>
          )}
          {retryIsFirst ? runNow?.button : runNow?.plain}
          {openRules && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => requestBotSettings(bot.id, "rules")}
            >
              Open Rules
            </button>
          )}
          {(tryFirst ? ways : repeated ? ways.slice(1) : []).map(wayButton)}
          {undo && canManage && (
            <button
              ref={undoRef}
              type="button"
              className="button"
              data-size="sm"
              disabled={changingComputerUse}
              onClick={() => changeComputerUse("put-back")}
            >
              Put back
            </button>
          )}
          {turnBackOn && canManage && (
            <button
              ref={turnOnRef}
              type="button"
              className="button"
              data-size="sm"
              disabled={changingComputerUse}
              onClick={() => changeComputerUse("on")}
            >
              Turn it back on
            </button>
          )}
          {(helpable || showDetails) && (
            <span className="turn-error-actions-group">
              {helpButton}
              {showDetails && (
                <button
                  type="button"
                  className="unfold"
                  aria-expanded={rawOpen}
                  onClick={() => showRaw(!rawOpen)}
                >
                  {details ? "Details" : "Raw"}
                  <ChevronIcon className="unfold-chevron" />
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {rawOpen && (
        <div className="raw-panel turn-error-raw" data-testid="turn-error-raw">
          {requestId && (
            <>
              <p className="code-label">Request ID</p>
              <pre className="code-block" ref={requestRef} data-testid="request-id" tabIndex={0}>
                {requestId}
              </pre>
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => void copyRequest()}
              >
                <CopyFace copied={requestCopied}>Copy request ID</CopyFace>
              </button>
            </>
          )}
          {details && <p className="code-block">{details}</p>}
          {(raw || !details) && (
            <RunRawView read={raw ? rawRead : { status: "not-kept", holds: null }} />
          )}
        </div>
      )}
    </div>
  );
}

const COMPUTER_USE_RESULT: Partial<Record<ComputerUseChange, string>> = {
  restored: "The previous Computer Use setting is back.",
  on: "The Computer Use startup check is back on.",
  changed: "The gateway settings changed since this card last read them.",
  refused: "The gateway refused the Computer Use change.",
  unconfirmed: "Clawtrate couldn't confirm whether the Computer Use setting changed.",
  "not-sent": "Clawtrate couldn't send the Computer Use change.",
};

/** What a failed run's Raw holds, after credential scrubbing. */
const RAW_HOLDS: Record<RunErrorRaw["holds"], string> = {
  "chat-event": "The chat event that ended the turn",
  "lifecycle-data": "The data of the agent lifecycle event that ended the turn",
  "send-answer": "The gateway's answer to the send that started the turn",
};

/** A failed run's Raw, once read (F-301): what it holds, or why it is not here. */
function RunRawView({ read }: { read: RunRawRead | null }) {
  if (!read) return <p className="raw-state">Reading…</p>;
  if (read.status === "available")
    return (
      <>
        <p className="code-label">{RAW_HOLDS[read.holds]}</p>
        <pre className="code-block" tabIndex={0} data-testid="run-raw">
          {JSON.stringify(read.payload, null, 2)}
        </pre>
      </>
    );
  if (read.status === "too-large")
    return (
      <p className="raw-state" data-testid="run-raw-state">
        {RAW_HOLDS[read.holds]} was too large to keep here: {read.chars.toLocaleString("en-US")}{" "}
        characters, past the {read.limit.toLocaleString("en-US")} Clawtrate keeps.
      </p>
    );
  return (
    <p className="raw-state" data-testid="run-raw-state">
      {read.holds
        ? `${RAW_HOLDS[read.holds]} is no longer kept here.`
        : "Clawtrate kept nothing the gateway sent for this failure."}
    </p>
  );
}
