// How the transcript mounts the cards. The transcript wraps its content in
// <CardScope>, draws each item through <CardSlot>, and puts <TrailingCards />
// before the streaming reply. Everything else about the cards is decided in
// this folder: what goes where (placement.ts), what each says (model.ts) and
// how each looks (cards.css).

import {
  openRequestsNow,
  selectLateQuestions,
  selectStartedTasks,
  serviceWaitId,
  tasksShownHere,
  waitsForWords,
  type LateQuestion,
  type Run,
  type StartedTaskCard,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { listenForShortcuts } from "../window-keys.ts";
import { markJump } from "../folds.ts";
import { keepShown, scrollToMessage } from "../reading-line.ts";
import { useBridge, useClawtrateState, useEngineMachine } from "../bridge.tsx";
import { modalOver } from "../bots/on-top.ts";
import { ApprovalCardView } from "./ApprovalCard.tsx";
import {
  CardEnvContext,
  OpenTaskContext,
  StepHandoverContext,
  useCardEnv,
  type CardEnv,
  type StepHandover,
  type StepState,
} from "./context.tsx";
import {
  BotMessageCardView,
  IncomingLine,
  ReceivedCardView,
  T3CodeCardView,
  goBack,
  takeArrival,
  takeReturnPoint,
} from "./MessagedCard.tsx";
import { waitingMachine } from "../bots/works-on-words.ts";
import { mayDispatch, routineMessage, sentToTask } from "./model.ts";
import { Announcer } from "./parts.tsx";
import { cardDomId, placeCards, refKey, type CardRef } from "./placement.ts";
import { LateQuestionCard } from "./LateQuestionCard.tsx";
import { QuestionCardView, UnsentAnswers } from "./QuestionCard.tsx";
import { RequestBoundary } from "./RequestBoundary.tsx";
import { StartedTaskCardView } from "./StartedTaskCard.tsx";
import { ServiceCardView } from "./ServiceCard.tsx";
import { ServiceWaitsContext, waitsHere, type ServiceWaits } from "./service-waits.ts";
import { useCards } from "./useCards.ts";
import "./cards.css";

type Scope = {
  placement: ReturnType<typeof placeCards>;
  cards: ReturnType<typeof useCards>;
  /** The tasks the bot started from this conversation (F-587), against this connection's list. */
  startedTasks: StartedTaskCard[];
  /** Questions past the gateway's wait, drawn from the conversation's record (`late-questions.ts`). */
  lateQuestions: LateQuestion[];
  /** The session the conversation's record is of: what a late card's press names. */
  sessionId: string | null;
  /** The task list of the connection this conversation is shown from (`tasksShownHere`). */
  listed: Record<string, Task[]>;
  /** What waits for the person here from Slack and Discord (#4187). */
  services: ServiceWaits;
};

const ScopeContext = createContext<Scope | null>(null);

/** Ordinary steps whose state a task's view remembers, for the cards they may become. */
const MAX_STEP_STATES = 64;

/** The cards of one open task. Mounted once per task, around its transcript. */
export function CardScope({
  taskKey,
  transcript,
  onTarget,
  children,
}: {
  taskKey: string;
  transcript: Transcript;
  /** A card is to be found as the task opens, from "Open in <bot>" or coming back from it. */
  onTarget?: () => void;
  children: ReactNode;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const openTask = useContext(OpenTaskContext);
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === taskKey);
  const bot = state.bots.find((each) => each.id === task?.botId);
  const invoke = bridge.invoke;
  const cards = useCards(taskKey, transcript, invoke);
  // Only the task list read on the gateway this conversation is shown from.
  const listed = tasksShownHere(state);
  const startedTasks = useMemo(
    () =>
      selectStartedTasks(
        { runs: transcript.runs, items: transcript.items, taskKey, tasks: listed },
        cards.rawOf,
      ),
    [transcript.runs, transcript.items, taskKey, listed, cards.rawOf],
  );
  const lateQuestions = useMemo(
    () =>
      selectLateQuestions({
        sessionKey: transcript.sessionKey,
        runs: transcript.runs,
        items: transcript.items,
        interSession: transcript.interSession,
        outbox: transcript.outbox,
        questions: transcript.questions,
      }),
    [
      transcript.sessionKey,
      transcript.runs,
      transcript.items,
      transcript.interSession,
      transcript.outbox,
      transcript.questions,
    ],
  );
  // On the engine, everything in the conversation is in time order: a card is never grouped under
  // the message that started its run.
  const inTime = useEngineMachine() !== undefined;
  const services = useContext(ServiceWaitsContext);
  const placement = useMemo(
    () =>
      placeCards(
        {
          runs: transcript.runs,
          approvals: transcript.approvals,
          questions: transcript.questions,
          items: transcript.items,
          interSession: transcript.interSession,
        },
        cards.selected,
        startedTasks,
        lateQuestions,
        { inTime, services: services.waits },
      ),
    [transcript, cards.selected, startedTasks, lateQuestions, inTime, services.waits],
  );
  // Ordinary steps' states, for the card a step becomes; the newest `MAX_STEP_STATES` kept.
  const stepStates = useRef(new Map<string, StepState>());
  const handover: StepHandover = useMemo(
    () => ({
      note: (key, value) => {
        const states = stepStates.current;
        states.delete(key);
        states.set(key, value);
        while (states.size > MAX_STEP_STATES) states.delete(states.keys().next().value as string);
      },
      stateOf: (key) => stepStates.current.get(key),
    }),
    [],
  );
  const runOf = useCallback(
    (runId: string | null): Run | undefined =>
      runId ? transcript.runs.find((run) => run.id === runId) : undefined,
    [transcript.runs],
  );
  // In another person's chat an approval is still given by those who may; what is said there is theirs.
  const othersChat = task?.cantWrite === true;
  const whose = othersChat ? task?.whose : undefined;
  const awayMachine = waitingMachine(state.workMachines, task?.waitsFor)?.name;
  // As words, so a list read again with the same times draws no card again.
  const duesNow = JSON.stringify(
    state.routines.routines.flatMap(({ waitsTurn, waitsDue }) =>
      waitsTurn === undefined || waitsDue === undefined ? [] : [[waitsTurn, waitsDue]],
    ),
  );
  const dues = useMemo(() => new Map(JSON.parse(duesNow) as [string, number][]), [duesNow]);
  const openNow = JSON.stringify((task && openRequestsNow(task, state)) ?? null);
  const openRequests = useMemo(() => JSON.parse(openNow) as string[] | null, [openNow]);
  const connection = useMemo(
    () =>
      othersChat ? { ...state.connection, canOperate: false, canAnswer: false } : state.connection,
    [othersChat, state.connection],
  );
  const env: CardEnv = useMemo(
    () => ({
      taskKey,
      bot,
      bots: state.bots,
      transcript,
      connection,
      othersChat,
      whose,
      awayMachine,
      dues,
      openRequests,
      connected: connection.status === "connected",
      // The one place cards send commands: a decision or an answer this connection may not give never leaves.
      invoke: (command) =>
        mayDispatch(command, connection)
          ? bridge.invoke(command)
          : Promise.reject(new Error("This connection may not do that.")),
      send: (command) =>
        mayDispatch(command, connection)
          ? bridge.send(command)
          : Promise.reject(new Error("This connection may not do that.")),
      runOf,
      transcripts: state.transcripts,
      openTask,
    }),
    [
      taskKey,
      bot,
      state.bots,
      transcript,
      connection,
      othersChat,
      whose,
      awayMachine,
      dues,
      openRequests,
      state.transcripts,
      bridge,
      runOf,
      openTask,
    ],
  );

  // ⌘J, Review and "Needs you" are the conversation's: it sends them to focusPending(oldestPending(…)),
  // and only while the conversation is on screen.

  // Arriving from "Open in <bot>": the receiving card of that run, open, in view and focused.
  // The task can show its runs before its history has loaded, so the card may come later:
  // the arrival waits for it until the history has loaded without it.
  const arriving = useRef<{ taskKey: string; runId: string } | null>(null);
  useLayoutEffect(() => {
    const runId = takeArrival(taskKey);
    arriving.current = runId === null ? null : { taskKey, runId };
    if (runId !== null) onTarget?.();
  }, [taskKey, onTarget]);
  useLayoutEffect(() => {
    const pending = arriving.current;
    if (!pending || pending.taskKey !== taskKey) return;
    const open = () => {
      const element = document.querySelector<HTMLDetailsElement>(
        `details[data-target="from"][data-run-id="${CSS.escape(pending.runId)}"]`,
      );
      if (!element) return false;
      // Once this commit is over, when React can draw the opened message before it is placed.
      queueMicrotask(() => {
        element.open = true;
        flushSync(() => element.dispatchEvent(new Event("toggle")));
        // A transcript that follows its end leaves the view here.
        markJump(element);
        scrollToMessage(element, "fit");
        element.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      });
      return true;
    };
    if (open()) arriving.current = null;
    else if (transcript.status !== "loading") {
      // Loaded without it as this frame is drawn: one more frame, then the arrival is over.
      arriving.current = null;
      requestAnimationFrame(() => void open());
    }
  });

  // Coming back from "Open in <bot>": the transcript where the reader left it, the card
  // open, focus on that control; in a bot team's open chat, on the very link that was pressed. It
  // runs after the transcript has settled at its end, and tells it the reader is not following, so
  // the end does not take the place back.
  useLayoutEffect(() => {
    const back = takeReturnPoint(taskKey);
    if (!back) return;
    onTarget?.();
    let frame = 0;
    const restore = (tries: number) => {
      const element = document.getElementById(back.domId);
      if (!element) {
        if (tries > 0) frame = requestAnimationFrame(() => restore(tries - 1));
        return;
      }
      const card = element.closest("details");
      if (card) {
        card.open = true;
        // Left from its end, the chat is back at the very place it follows: what the card opened to
        // would push the line away (#6626).
        markJump(card);
      }
      const scroller = element.closest<HTMLElement>('[data-testid="transcript"]');
      if (scroller && back.scrollTop !== null) {
        scroller.scrollTop = back.scrollTop;
        keepShown(element);
        scroller.dispatchEvent(new Event("scroll"));
      } else scrollToMessage(element, "fit");
      const button =
        card !== element
          ? element
          : [...element.querySelectorAll<HTMLButtonElement>(".card-actions button")].find((each) =>
              each.textContent?.startsWith("Open"),
            );
      (button ?? element.querySelector<HTMLElement>("summary"))?.focus({ preventScroll: true });
    };
    frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => restore(10))));
    return () => cancelAnimationFrame(frame);
  }, [taskKey, onTarget]);

  // ⌘[ goes back to where "Open in <bot>" was chosen.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Back through the places opened (F-625) may have taken the key first.
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key === "[" && openTask && !modalOver()) {
        if (goBack(taskKey, openTask)) event.preventDefault();
      }
    };
    return listenForShortcuts(onKey);
  }, [taskKey, openTask]);

  const scope = useMemo(
    () => ({
      placement,
      cards,
      startedTasks,
      lateQuestions,
      sessionId: transcript.sessionId ?? null,
      listed,
      services,
    }),
    [placement, cards, startedTasks, lateQuestions, transcript.sessionId, listed, services],
  );
  return (
    <ScopeContext.Provider value={scope}>
      <CardEnvContext.Provider value={env}>
        <StepHandoverContext.Provider value={handover}>
          <Announcer>{children}</Announcer>
        </StepHandoverContext.Provider>
      </CardEnvContext.Provider>
    </ScopeContext.Provider>
  );
}

export function focusPending(ref: CardRef): void {
  const element = document.getElementById(cardDomId(ref));
  if (!element) return;
  scrollToMessage(element, "start");
  // An approval's first decision, Allow, once the whole request shows; while it is cut, the
  // request, so nobody allows what they haven't seen.
  const decision =
    ref.kind === "approval" && !element.matches("[data-cut]")
      ? element.querySelector<HTMLElement>('.request-actions[data-row="main"] > button:enabled')
      : null;
  const first =
    decision ??
    element.querySelector<HTMLElement>(
      ref.kind === "question" ? '.option[tabindex="0"], textarea' : "summary, button:enabled",
    );
  // Under a question longer than the chat the answers would stay out of view.
  const chat = ref.kind === "question" ? element.closest(".transcript") : null;
  if (first && chat) {
    const room = Number.parseFloat(getComputedStyle(chat).scrollPaddingBottom) || 0;
    if (first.getBoundingClientRect().bottom > chat.getBoundingClientRect().bottom - room)
      scrollToMessage(first, "center");
  }
  (first ?? element).focus({ preventScroll: true });
}

function useScope(): Scope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("cards need a CardScope");
  return scope;
}

/** The task's cards and its calls' raw reads, for the action cards that sit beside them. */
export function useScopeCards(): Scope {
  return useScope();
}

/**
 * Cards the transcript has placed itself, inside a run's column of action
 * cards, at their call (`kind:id`): CardSlot and TrailingCards leave them out.
 */
export const PlacedCardsContext = createContext<ReadonlySet<string>>(new Set());

export { refKey };

/** One card, in a boundary of its own: what fails in it stays there. */
export function CardFor({ cardRef }: { cardRef: CardRef }) {
  const { lateQuestions, services } = useScope();
  const { transcript, bot } = useCardEnv();
  const { kind, id } = cardRef;
  const approval = kind === "approval" ? transcript.approvals.find((each) => each.id === id) : null;
  const question = kind === "question" ? transcript.questions.find((each) => each.id === id) : null;
  const late = kind === "late-question" ? lateQuestions.find((each) => each.id === id) : null;
  const wait =
    kind === "service" ? services.waits.find((each) => serviceWaitId(each.seq) === id) : null;
  const asks =
    approval?.status === "pending" || (wait && waitsHere(wait))
      ? "approval"
      : question?.status === "pending" || late?.state === "open"
        ? "question"
        : null;
  return (
    <RequestBoundary
      shows={approval ?? question ?? late ?? wait ?? cardRef}
      asks={asks}
      bot={bot?.name ?? "The bot"}
      waits={waitsForWords(approval ?? question ?? {})}
      domId={cardDomId(cardRef)}
    >
      <CardDrawn cardRef={cardRef} />
    </RequestBoundary>
  );
}

function CardDrawn({ cardRef }: { cardRef: CardRef }) {
  const { cards, startedTasks, lateQuestions, sessionId, listed, services } = useScope();
  const env = useCardEnv();
  const domId = cardDomId(cardRef);
  switch (cardRef.kind) {
    case "approval": {
      const card = env.transcript.approvals.find((each) => each.id === cardRef.id);
      return card ? <ApprovalCardView card={card} domId={domId} /> : null;
    }
    case "question": {
      const card = env.transcript.questions.find((each) => each.id === cardRef.id);
      return card ? <QuestionCardView card={card} domId={domId} /> : null;
    }
    case "bot-message": {
      const card = cards.selected.botMessages.find((each) => each.id === cardRef.id);
      if (!card || !cards.settledRaw(card.stepId, card.runId)) return null;
      return (
        <BotMessageCardView
          card={card}
          task={sentToTask(card, listed, env.taskKey)}
          read={cards.rawState(card.stepId, card.runId)}
        />
      );
    }
    case "t3-code": {
      const card = cards.selected.mcpCalls.find((each) => each.id === cardRef.id);
      return card ? (
        <T3CodeCardView card={card} read={cards.rawState(card.stepId, card.runId)} />
      ) : null;
    }
    case "late-question": {
      const card = lateQuestions.find((each) => each.id === cardRef.id);
      return card ? <LateQuestionCard card={card} sessionId={sessionId} domId={domId} /> : null;
    }
    case "service": {
      const wait = services.waits.find((each) => serviceWaitId(each.seq) === cardRef.id);
      return wait ? <ServiceCardView wait={wait} domId={domId} decide={services.decide} /> : null;
    }
    case "started-task": {
      // Drawn from what the step keeps of the call and its result, so it never waits on a read of
      // the whole payload, which only its Raw view needs.
      const card = startedTasks.find((each) => each.id === cardRef.id);
      if (!card) return null;
      return <StartedTaskCardView card={card} read={cards.rawState(card.stepId, card.runId)} />;
    }
  }
}

/**
 * One transcript item and the cards that follow it. An inter-session message
 * that started a run here becomes a "Message from <bot>" card; one that did
 * not becomes a "Message from" line. A routine's message on the engine becomes
 * the same card, as "Routine".
 */
export function CardSlot({ item, children }: { item: TranscriptItem; children: ReactNode }) {
  const { placement } = useScope();
  const placed = useContext(PlacedCardsContext);
  const env = useCardEnv();
  const incoming = placement.incoming.get(item.id);
  const refs = (placement.afterItem.get(item.id) ?? []).filter((ref) => !placed.has(refKey(ref)));
  let own: ReactNode = children;
  if (item.sender === "check-in") {
    const run = env.transcript.runs.find((each) => each.anchorItemId === item.id);
    own = <ReceivedCardView message={routineMessage(item)} run={run} routine />;
  } else if (incoming) {
    const run = env.transcript.runs.find((each) => each.anchorItemId === item.id);
    own = run ? (
      <ReceivedCardView message={incoming} run={run} />
    ) : (
      <IncomingLine message={incoming} />
    );
  }
  return (
    <>
      {own}
      {refs.map((ref) => (
        <CardFor key={`${ref.kind}:${ref.id}`} cardRef={ref} />
      ))}
    </>
  );
}

/**
 * Cards whose run the transcript does not show yet, before the streaming reply.
 * `except` names runs the transcript draws itself, from `placement.byRun`.
 */
export function TrailingCards({ except }: { except?: ReadonlySet<string> }) {
  const { placement } = useScope();
  const placed = useContext(PlacedCardsContext);
  const drawn = new Set(
    [...(except ?? [])].flatMap((runId) =>
      (placement.byRun.get(runId) ?? []).map((ref) => `${ref.kind}:${ref.id}`),
    ),
  );
  return (
    <>
      <UnsentAnswers />
      {placement.trailing
        .filter((ref) => !drawn.has(`${ref.kind}:${ref.id}`) && !placed.has(refKey(ref)))
        .map((ref) => (
          <CardFor key={`${ref.kind}:${ref.id}`} cardRef={ref} />
        ))}
    </>
  );
}
