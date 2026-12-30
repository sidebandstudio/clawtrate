// A bot's reply that is a brief a brief routine published (`TranscriptItem.routineBrief`), drawn
// as the brief in its bot's chat: its head, the line saying what it read, what needs the person,
// today and overnight. Everything shown comes from the brief and the record; nothing is taken
// from the reply's words. A brief the state did not keep whole is drawn as its words instead
// (`drawnBrief`), where the reply is drawn. Each row's sources open in place, one quote at a time
// across the brief, read from the record the app already holds or from its task held open to look
// at, as Search's preview holds one. A row's words can be quoted at their place in the reply's
// stored words (`quote.ts`). A card whose row cites a question waiting on the person offers Answer:
// the question opens under it as its own card, read through the same hold, and is answered there
// with that card's one write. What shows as answered, and the count, come from the question's
// record. A card with nothing to answer opens its task.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  Bot,
  BriefAnswer,
  BriefRow,
  BriefSource,
  ClawtrateBridge,
  ClawtrateState,
  QuestionCard,
  RoutineBrief,
  Task,
  Transcript,
} from "@clawtrate/core";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  CardEnvContext,
  OpenTaskContext,
  useMinuteClock,
  type CardEnv,
} from "../cards/context.tsx";
import { readsOnly, QUESTION_WORDS, titleWords } from "../cards/question-draft.ts";
import { QuestionCardView } from "../cards/QuestionCard.tsx";
import { clockTime, longDay, rowTime, shortDay } from "../format.ts";
import { ChevronIcon, ClockIcon, DocumentIcon, FileIcon, LinkIcon, ReplyIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { cutOf, itemText } from "../message-words.ts";
import { transcriptInSync } from "../live-flags.ts";
import { readRoster, rosterScope } from "../roster.ts";
import { liveRead } from "../task-model.ts";
import { awayWords } from "../background-engine.ts";
import { missedRunWords } from "../routines/schedule.ts";
import { useWholeReadsContext } from "../whole-text.tsx";
import { quotedAs, sentBy } from "../whose.ts";
import { AT_ATTRIBUTE, indexBrief, keepStoredWords } from "./quote.ts";
import { RepeatBrief } from "./Repeat.tsx";
import { readLine } from "./words.ts";
import "./brief.css";

/**
 * What the shell gives a brief: opening a routine in Routines, and closing a task no quote needs
 * any more, unless the shell still does.
 */
export type BriefShell = {
  openRoutine: (routine: { id: string; botId: string }) => void;
  closeTask: (key: string) => void;
};
export const BriefShellContext = createContext<BriefShell | null>(null);

/** How long a closing quote stays drawn while it fades: the `--dur-quick` it fades over. */
const LEAVE_MS = 120;

/** A source's place in the brief, for the one quote open at a time. */
type Place = { row: string; index: number };
const placeKey = (place: Place) => `${place.row}:${place.index}`;

function reducedMotion(): boolean {
  return (
    document.documentElement.dataset.motion === "reduce" ||
    (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
  );
}

const botOf = (state: ClawtrateState, botId: string) => state.bots.find((bot) => bot.id === botId);

/** A routine source's time, which places its row in the day; null for a row with none. */
function dueAt(row: BriefRow): number | null {
  const times = row.sources.flatMap((source) => (source.kind === "routine" ? [source.at] : []));
  return times.length ? Math.min(...times) : null;
}

/** Today's rows in time order: a routine's at its time, then the rest as the brief gave them. */
function inTimeOrder(
  rows: readonly BriefRow[],
): { row: BriefRow; at: number | null; index: number }[] {
  const timed = rows.map((row, index) => ({ row, at: dueAt(row), index }));
  return [
    ...timed.filter((each) => each.at !== null).sort((a, b) => a.at! - b.at!),
    ...timed.filter((each) => each.at === null),
  ];
}

/** Use the first source whose bot is still here for the row's Clawling. */
function rowBot(state: ClawtrateState, row: BriefRow): Bot | undefined {
  for (const source of row.sources) {
    if (!("botId" in source)) continue;
    const bot = botOf(state, source.botId);
    if (bot) return bot;
  }
  return undefined;
}

/** A listed task by its key, from the list the rail shows. */
function listedTask(state: ClawtrateState, botId: string, key: string): Task | undefined {
  return state.tasksByBot[botId]?.find((task) => task.key === key);
}

/** What a source's chip says, from the record. */
function sourceLabel(state: ClawtrateState, source: BriefSource): string {
  if (source.kind === "unknown") return "Can't be shown here";
  if (source.kind === "routine") {
    const routine = state.routines.routines.find((each) => each.id === source.routineId);
    return routine?.name ?? "A routine";
  }
  const bot = botOf(state, source.botId)?.name ?? "A bot";
  const task = listedTask(state, source.botId, source.taskId);
  switch (source.kind) {
    case "task":
      return task?.title ?? `${bot}'s task`;
    case "message":
      return task ? `${bot} in ${task.title}` : `${bot}'s message`;
    case "request":
      return `${bot}'s question`;
    case "file":
      return task ? `File in ${task.title}` : `${bot}'s file`;
  }
}

function SourceIcon({ source }: { source: BriefSource }) {
  const state = useClawtrateState();
  switch (source.kind) {
    case "task": {
      // A whole task leads as a task's link does in a message: its bot's Clawling, else a link.
      const bot = botOf(state, source.botId);
      return bot ? (
        <Avatar bot={bot} className="rbrief-source-face" />
      ) : (
        <LinkIcon className="rbrief-source-icon" />
      );
    }
    case "routine":
      return <ClockIcon className="rbrief-source-icon" />;
    case "file":
      return <FileIcon className="rbrief-source-icon" />;
    case "message":
    case "request":
      return <ReplyIcon className="rbrief-source-icon" />;
    default:
      return <DocumentIcon className="rbrief-source-icon" />;
  }
}

/** The host counts one open per view. All quotes of a task in that view share its answer. */
type Hold = {
  readers: Set<(error: string | null) => void>;
  error: string | null;
  unsubscribe?: (() => void) | undefined;
};
const holding = new WeakMap<ClawtrateBridge, Map<string, Hold>>();

function openSource(bridge: ClawtrateBridge, key: string): Hold {
  const hold: Hold = { readers: new Set(), error: null };
  const settled = (error: string | null) => {
    hold.error = error;
    for (const reader of hold.readers) reader(error);
  };
  hold.unsubscribe = bridge.onReopen?.((task, error) => {
    if (task === key) settled(error);
  });
  void bridge
    .send({ type: "openSession", key, preview: true })
    .catch((error: unknown) => settled(error instanceof Error ? error.message : String(error)));
  return hold;
}

/** Borrow a task while another preview has it. If that preview lets go and the transcript
 * disappears, the quotes still on screen take their own hold. A refusal ends the wait. */
export function useHeldTask(taskId: string | null, missing: boolean): string | null {
  const bridge = useBridge();
  const shell = useContext(BriefShellContext);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (taskId === null) return;
    const tasks = holding.get(bridge) ?? new Map<string, Hold>();
    const previous = tasks.get(taskId);
    if (!previous && !missing) return;
    const hold = previous ?? openSource(bridge, taskId);
    holding.set(bridge, tasks);
    tasks.set(taskId, hold);
    hold.readers.add(setError);
    setError(hold.error);
    return () => {
      hold.readers.delete(setError);
      if (hold.readers.size) return;
      // Let the next chip or the chat itself take over in the same commit.
      queueMicrotask(() => {
        if (hold.readers.size || tasks.get(taskId) !== hold) return;
        tasks.delete(taskId);
        hold.unsubscribe?.();
        if (shell) shell.closeTask(taskId);
        else void bridge.send({ type: "closeSession", key: taskId }).catch(() => undefined);
      });
    };
  }, [bridge, taskId, missing, shell]);
  return missing ? error : null;
}

/** A quote's head and words, from the record; `note` says why there are no words. */
type Quoted = { head: string; when: string; words: string | null; note: string | null };

const LOADING: Quoted = { head: "", when: "", words: null, note: "Loading…" };

export function quoteOf(
  state: ClawtrateState,
  source: Extract<BriefSource, { kind: "message" | "request" | "file" }>,
  transcript: Transcript | undefined,
): Quoted {
  const bot = botOf(state, source.botId)?.name ?? "A bot";
  if (!transcript || transcript.status === "loading") return LOADING;
  if (transcript.status === "error" && transcript.items.length === 0)
    return { head: bot, when: "", words: null, note: "This task is no longer there." };
  if (source.kind === "request") {
    const card: QuestionCard | undefined = transcript.questions.find(
      (each) => each.id === `${source.turnId}:${source.requestId}`,
    );
    const asked = card?.questions[0];
    const prompt = card && asked ? titleWords(card, asked) : null;
    return {
      head: `${bot} asked`,
      when: card?.createdAt ? rowTime(card.createdAt) : "",
      words: prompt,
      note: prompt === null ? "This question is no longer open." : null,
    };
  }
  if (source.kind === "message") {
    const item = transcript.items.find(
      (each) => each.messageId === source.messageId || each.id === source.messageId,
    );
    if (!item)
      return {
        head: bot,
        when: "",
        words: null,
        note: "This message is further back in its task.",
      };
    return {
      head: item.role === "user" ? quotedAs(item) : bot,
      when: rowTime(item.timestamp),
      words: itemText(item),
      note: null,
    };
  }
  for (const item of transcript.items) {
    const file =
      item.files?.find((each) => each.artifactId === source.fileId) ??
      item.pictures?.find((each) => each.artifactId === source.fileId);
    if (file)
      return {
        head: "name" in file ? file.name : (file.alt ?? "A picture"),
        when: rowTime(item.timestamp),
        words: itemText(item) || null,
        note: null,
      };
  }
  return { head: bot, when: "", words: null, note: "This file is further back in its task." };
}

/** One source's quote, read from the record. */
function Quote({ source, leaving }: { source: BriefSource; leaving: boolean }) {
  const state = useClawtrateState();
  const now = useMinuteClock();
  const reads = source.kind === "message" || source.kind === "request" || source.kind === "file";
  const transcript = reads ? state.transcripts[source.taskId] : undefined;
  const error = useHeldTask(reads && !leaving ? source.taskId : null, !transcript);
  let quoted: Quoted;
  if (source.kind === "task") {
    const task = listedTask(state, source.botId, source.taskId);
    quoted = task
      ? {
          head: task.title,
          when: rowTime(task.updatedAt ?? null),
          words: task.missedRun
            ? missedRunWords(
                task.missedRun,
                now,
                `${state.connection.computer ?? "this computer"} ${awayWords(state.connection)}`,
              )
            : task.preview,
          note: task.preview ? null : "Nothing in it yet.",
        }
      : { head: "", when: "", words: null, note: "This task is no longer there." };
  } else if (reads) {
    quoted = error ? { ...LOADING, note: error } : quoteOf(state, source, transcript);
  } else return null;
  return (
    <div
      className="rbrief-quote"
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
      data-testid="brief-quote"
    >
      {quoted.head && (
        <div className="rbrief-quote-head">
          <b>{quoted.head}</b>
          {quoted.when && <span> · {quoted.when}</span>}
        </div>
      )}
      {quoted.words && <p className="rbrief-quote-words">{quoted.words}</p>}
      {quoted.note && <p className="rbrief-quote-note">{quoted.note}</p>}
    </div>
  );
}

type Opened = {
  open: Place | null;
  leaving: Place | null;
  toggle: (place: Place) => void;
  /** Something in the brief is about to open below where the reader is: their place stays. */
  holdPlace: () => void;
};

/** One quote open at a time across the brief; the one before it fades as the next opens. */
function useOneQuote(): Opened {
  const [open, setOpen] = useState<Place | null>(null);
  const [leaving, setLeaving] = useState<Place | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reads = useWholeReadsContext();
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  // A chat followed at its end would follow the brief's growth and push the brief up under the
  // pointer: opening something in it stops following, as Show all does.
  const holdPlace = useCallback(() => reads?.holdPlace(), [reads]);
  const toggle = (place: Place) => {
    const same = open !== null && placeKey(open) === placeKey(place);
    if (!same) holdPlace();
    if (timer.current) clearTimeout(timer.current);
    if (open && !reducedMotion()) {
      setLeaving(open);
      timer.current = setTimeout(() => setLeaving(null), LEAVE_MS);
    } else setLeaving(null);
    setOpen(same ? null : place);
  };
  return { open, leaving, toggle, holdPlace };
}

/** A row's sources: each a chip; the open one's quote under them. */
function Sources({ rowKey, row, quotes }: { rowKey: string; row: BriefRow; quotes: Opened }) {
  const state = useClawtrateState();
  const shell = useContext(BriefShellContext);
  const here = (place: Place | null) => (place?.row === rowKey ? place.index : null);
  const open = here(quotes.open);
  const leaving = here(quotes.leaving);
  return (
    <div
      className="rbrief-sources"
      data-testid="brief-sources"
      onKeyDown={(event) => {
        // Esc closes the open quote and leaves focus on its source.
        if (event.key !== "Escape" || open === null) return;
        event.stopPropagation();
        const chip = event.currentTarget.querySelector<HTMLElement>(`[data-source="${open}"]`);
        quotes.toggle({ row: rowKey, index: open });
        chip?.focus();
      }}
    >
      <div className="rbrief-source-list">
        <span className="rbrief-sources-label">Sources</span>
        {row.sources.map((source, index) => {
          const label = sourceLabel(state, source);
          if (source.kind === "unknown")
            return (
              <span key={index} className="rbrief-source" data-kind="unknown">
                <SourceIcon source={source} />
                {label}
              </span>
            );
          if (source.kind === "routine")
            return (
              <button
                key={index}
                type="button"
                className="rbrief-source"
                data-kind="routine"
                onClick={() => shell?.openRoutine({ id: source.routineId, botId: source.botId })}
              >
                <SourceIcon source={source} />
                {label}
                <span className="rbrief-source-time"> · {clockTime(source.at)}</span>
              </button>
            );
          return (
            <button
              key={index}
              type="button"
              className="rbrief-source"
              data-kind={source.kind}
              data-source={index}
              aria-expanded={open === index}
              onClick={() => quotes.toggle({ row: rowKey, index })}
            >
              <SourceIcon source={source} />
              {label}
            </button>
          );
        })}
      </div>
      {leaving !== null && leaving !== open && row.sources[leaving] && (
        <Quote key={`leaving-${leaving}`} source={row.sources[leaving]!} leaving />
      )}
      {open !== null && row.sources[open] && (
        <Quote key={`open-${open}`} source={row.sources[open]!} leaving={false} />
      )}
    </div>
  );
}

/** Words selected in a row are being chosen to quote, not a press of the row. */
function selecting(row: HTMLElement): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.containsNode(row, true);
}

/** A cited question its task no longer holds open: withdrawn, or answered there. */
const GONE_QUESTION = "This question is no longer open.";

/** A question's card id in its own task, as the record names it (`turnId:requestId`). */
const cardIdOf = (answer: BriefAnswer) => `${answer.turnId}:${answer.requestId}`;

/** The asking task's row in the list the rail shows, where the app lists it. */
const askingRow = (state: ClawtrateState, answer: BriefAnswer): Task | undefined =>
  Object.values(state.tasksByBot)
    .flat()
    .find((task) => task.key === answer.taskId);

/**
 * The question a row cites, as its task's record has it now: not read here (the brief's word
 * stands), not read here but its task's row waits on no question (answered or withdrawn there, as
 * the rail's mark says), loading, gone with why, or its card, waiting or settled.
 */
type Asked =
  | { state: "unread" }
  | { state: "elsewhere"; row: Task }
  | { state: "loading" }
  | { state: "gone"; note: string }
  | { state: "card"; card: QuestionCard; transcript: Transcript };

function askedOf(state: ClawtrateState, answer: BriefAnswer): Asked {
  const transcript = state.transcripts[answer.taskId];
  if (!transcript || transcript.status === "loading") {
    const row = askingRow(state, answer);
    if (
      row &&
      (row.waitingFor !== "question" ||
        (row.openRequests && !row.openRequests.includes(cardIdOf(answer))))
    )
      return { state: "elsewhere", row };
    return transcript ? { state: "loading" } : { state: "unread" };
  }
  if (transcript.status === "error" && transcript.items.length === 0)
    return { state: "gone", note: "This task is no longer there." };
  const card = transcript.questions.find((each) => each.id === cardIdOf(answer));
  if (!card || (card.status === "answered" && card.questions.some((item) => item.secret)))
    return { state: "gone", note: GONE_QUESTION };
  return { state: "card", card, transcript };
}

function questionBot(row: BriefRow, answer: BriefAnswer) {
  for (const source of row.sources) {
    if (
      source.kind === "request" &&
      source.taskId === answer.taskId &&
      source.turnId === answer.turnId &&
      source.requestId === answer.requestId
    )
      return source.botId;
  }
}

/** The row has one Answer button and counts once, however many questions it cites.
 * A repeated reference to the same question must never offer a second write. */
function resolveRow(state: ClawtrateState, row: BriefRow) {
  const seen = new Set<string>();
  const questions = row.answers.flatMap((answer) => {
    const key = JSON.stringify([answer.taskId, answer.turnId, answer.requestId]);
    if (seen.has(key)) return [];
    seen.add(key);
    const asked = askedOf(state, answer);
    const waiting =
      asked.state === "unread" ||
      asked.state === "loading" ||
      (asked.state === "card" && asked.card.status === "pending");
    return [{ key, answer, asked, waiting }];
  });
  return { row, questions, waiting: questions.some((question) => question.waiting) };
}

/**
 * The question under its card, as its own task draws it: read through the task's shared hold, and
 * answered with that card's own write to that task. There is no × here: a brief only answers.
 */
function BriefQuestion({
  answer,
  asked,
  row,
  env,
  answering,
}: {
  answer: BriefAnswer;
  asked: Asked;
  row: BriefRow;
  env: CardEnv;
  answering: boolean;
}) {
  const state = useClawtrateState();
  const error = useHeldTask(answering ? answer.taskId : null, asked.state === "unread");
  const domId = `brief-q${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  if (error !== null) return <p className="rbrief-quote-note">{error}</p>;
  if (asked.state === "unread" || asked.state === "elsewhere" || asked.state === "loading")
    return <p className="rbrief-quote-note">Loading…</p>;
  if (asked.state === "gone") return <p className="rbrief-quote-note">{asked.note}</p>;
  const asker = askingRow(state, answer);
  const botId = questionBot(row, answer) ?? asker?.botId;
  const asking: CardEnv = {
    ...env,
    // Another person's question, beside one of one's own, is only read.
    ...(asker?.cantWrite && {
      othersChat: true,
      connection: { ...env.connection, canOperate: false, canAnswer: false },
    }),
    taskKey: answer.taskId,
    bot: botId === undefined ? undefined : botOf(state, botId),
    transcript: asked.transcript,
    runOf: (runId) => asked.transcript.runs.find((run) => run.id === runId),
  };
  return (
    <CardEnvContext.Provider value={asking}>
      <QuestionCardView card={asked.card} domId={domId} answerOnly />
    </CardEnvContext.Provider>
  );
}

function replyToAnswer(state: ClawtrateState, answer: BriefAnswer, asked: Asked) {
  if (asked.state !== "card" || asked.card.status !== "answered") return null;
  const { card, transcript } = asked;
  const { turnId, taskId } = answer;
  if (card.runId !== turnId || card.cut?.length || card.questions.length !== 1) return null;
  const choices = card.answers?.[card.questions[0]!.id];
  if (choices?.length !== 1 || transcript.sessionKey !== taskId || transcript.error) return null;
  if (!transcriptInSync(state.connection, transcript)) return null;
  const run = transcript.runs.find((each) => each.id === turnId);
  if (run?.state !== "completed" || !run.outcomeKnown || !run.textComplete) return null;
  const at = transcript.items.findIndex(
    (item) => item.role === "user" && item.intoRun === turnId && item.answers?.id === card.id,
  );
  const given = transcript.items[at];
  if (!given || given.writerUnknown || sentBy(given.from) !== null) return null;
  const id = given.answers?.replyId;
  if (!id || given.cut?.length || given.truncated) return null;
  const item = transcript.items.find((each, index) => index > at && each.messageId === id);
  if (item?.role !== "assistant" || item.runId !== turnId || item.progress || item.skillNote)
    return null;
  if (item.truncated || item.cut?.length || item.blocks.length !== 1 || cutOf(item, 0)) return null;
  const block = item.blocks[0];
  return block?.kind === "text" && block.messageId === id && block.text.trim()
    ? { choice: choices[0], words: block.text }
    : null;
}

/** The task a card opens: its first source's that names one, and whether others name another. */
function cardTask(row: BriefRow): { botId: string; taskId: string; several: boolean } | null {
  const tasks = row.sources.flatMap((source) =>
    "taskId" in source ? [{ botId: source.botId, taskId: source.taskId }] : [],
  );
  const first = tasks[0];
  if (!first) return null;
  return { ...first, several: tasks.some((each) => each.taskId !== first.taskId) };
}

function EarlierReply({
  taskKey,
  disclosure,
}: {
  taskKey: string;
  disclosure: RefObject<HTMLButtonElement | null>;
}) {
  const bridge = useBridge();
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const check = useRef<HTMLButtonElement>(null);
  // What the lookup finds takes this button's place, and the focus on it.
  useLayoutEffect(() => {
    const button = check.current;
    return () => {
      if (document.activeElement === button) disclosure.current?.focus();
    };
  }, [disclosure]);
  return (
    <div className="rbrief-quote-note">
      {state === "failed"
        ? "Couldn't load earlier messages. "
        : "This question may be further back. "}
      <button
        ref={check}
        type="button"
        className="unfold"
        aria-disabled={state === "loading" || undefined}
        onClick={() => {
          if (state === "loading") return;
          setState("loading");
          void bridge.send({ type: "loadEarlier", key: taskKey }).then(
            () => setState("idle"),
            () => setState("failed"),
          );
        }}
      >
        {state === "loading" ? "Loading…" : "Check earlier messages"}
      </button>
    </div>
  );
}

function NeedsYouCard({
  resolved,
  rowKey,
  quotes,
  at,
}: {
  resolved: ReturnType<typeof resolveRow>;
  rowKey: string;
  quotes: Opened;
  at: number | undefined;
}) {
  const state = useClawtrateState();
  const env = useContext(CardEnvContext);
  const openTask = useContext(OpenTaskContext);
  const [sources, setSources] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const answerButton = useRef<HTMLButtonElement>(null);
  const disclosure = useRef<HTMLButtonElement>(null);
  const whyNot = useId();
  const { row, questions, waiting } = resolved;
  // Once none is waiting, a question settled outside the tasks held here opens its own task.
  const elsewhere = waiting
    ? undefined
    : questions.map(({ asked }) => asked).find((asked) => asked.state === "elsewhere")?.row;
  // Every question it waits on is in another person's chat, where they alone answer: it is read there.
  const theirs = questions
    .filter((question) => question.waiting)
    .map((question) => askingRow(state, question.answer));
  const others = theirs.every((asker) => asker?.cantWrite) ? theirs[0] : undefined;
  const single = !waiting && questions.length === 1 ? questions[0] : undefined;
  const task = single && askingRow(state, single.answer);
  const { connection, discovery } = state;
  const bot = task && botOf(state, task.botId);
  const check =
    single &&
    task &&
    bot &&
    !task.cantWrite &&
    !task.waitsForOthers &&
    !connection.saved &&
    !connection.onlyReads &&
    connection.canAnswer &&
    connection.scopes.includes("read") &&
    liveRead(discovery.tasksRead, connection) &&
    liveRead(discovery.botsRead ?? null, connection) &&
    discovery.status === "ready" &&
    !(state.sidebar?.prefs ?? readRoster(rosterScope(connection))).hidden.includes(bot.id) &&
    questionBot(row, single.answer) === bot.id
      ? JSON.stringify([connection.gatewayId, connection.hello, single.key])
      : null;
  const expanded = check !== null && checking === check;
  if (checking && !expanded) setChecking(null);
  const reply = check && single && replyToAnswer(state, single.answer, single.asked);
  const error = useHeldTask(
    expanded && task ? task.key : null,
    !!task && !state.transcripts[task.key],
  );
  // A closed task row alone doesn't tell us whether anyone answered.
  const chat = task && state.transcripts[task.key];
  const answerItem =
    single && chat?.items.find((item) => item.answers?.id === cardIdOf(single.answer));
  // A question can carry the choice before we have its answer message.
  const earlier =
    single &&
    (single.asked.state !== "card" || single.asked.card.status === "answered") &&
    chat?.hasMore &&
    !chat.earlierLimit &&
    !chat.startsInRun &&
    transcriptInSync(connection, chat) &&
    !chat.error &&
    !answerItem?.messageId;
  const details = check && (elsewhere || reply || earlier || expanded);
  const opened =
    elsewhere ??
    others ??
    (details || answerItem || chat?.earlierLimit || chat?.startsInRun ? task : undefined);
  const label = reply ? "reply" : "details";
  const readOnly = env !== null && readsOnly(env.connected, env.connection.canAnswer);
  const opens = opened
    ? { botId: opened.botId, taskId: opened.key, several: cardTask(row)?.several }
    : questions.length === 0
      ? cardTask(row)
      : null;
  // With sources in several tasks, the button names the one it opens, as its chip names it.
  const opensTitle =
    opens?.several === true
      ? sourceLabel(state, { kind: "task", taskId: opens.taskId, botId: opens.botId })
      : undefined;
  const answers = waiting && env !== null && others === undefined;
  // Nothing to press: no row of buttons, its sources beside the sentence's first line.
  const bare = !answers && !details && !(opens && openTask);
  return (
    <div className="rbrief-card" data-testid="brief-card" data-bare={bare || undefined}>
      <p className="rbrief-card-text" {...{ [AT_ATTRIBUTE]: at }}>
        {row.text}
      </p>
      {elsewhere && !expanded && <p className="rbrief-quote-note">{GONE_QUESTION}</p>}
      <div className="rbrief-acts">
        {answers && (
          <button
            ref={answerButton}
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            aria-expanded={readOnly ? undefined : answering}
            aria-disabled={readOnly || undefined}
            aria-describedby={readOnly ? whyNot : undefined}
            title={readOnly ? QUESTION_WORDS.readOnly : undefined}
            onClick={() => {
              if (readOnly) return;
              if (!answering) quotes.holdPlace();
              setAnswering(!answering);
            }}
          >
            Answer
            {readOnly && (
              <span id={whyNot} hidden>
                {QUESTION_WORDS.readOnly}
              </span>
            )}
          </button>
        )}
        {details && (
          <button
            ref={disclosure}
            type="button"
            className="unfold"
            aria-expanded={expanded}
            onClick={() => {
              if (!expanded) quotes.holdPlace();
              setChecking(expanded ? null : check);
            }}
          >
            {expanded ? `Hide ${label}` : reply ? "Show reply" : "Details"}
            <ChevronIcon className="unfold-chevron" />
          </button>
        )}
        {opens && openTask && (
          <button
            type="button"
            className="button"
            data-size="sm"
            {...(opensTitle
              ? { "aria-label": `Open task ${opensTitle}`, title: `Opens ${opensTitle}` }
              : {})}
            onClick={() => openTask(opens.botId, opens.taskId)}
          >
            Open task
          </button>
        )}
        <button
          type="button"
          className="unfold rbrief-more"
          aria-expanded={sources}
          onClick={() => {
            if (!sources) quotes.holdPlace();
            setSources(!sources);
          }}
        >
          {row.sources.length === 1 ? "1 source" : `${row.sources.length} sources`}
          <ChevronIcon className="unfold-chevron" />
        </button>
      </div>
      {expanded &&
        (reply && bot ? (
          <div className="rbrief-quote" data-testid="brief-reply">
            <div className="rbrief-quote-head">
              <b>{bot.name} replied</b> · You chose {reply.choice}
            </div>
            <p className="rbrief-reply-words">{reply.words}</p>
          </div>
        ) : earlier && task ? (
          <EarlierReply taskKey={task.key} disclosure={disclosure} />
        ) : (
          <p className="rbrief-quote-note">
            {error ?? (elsewhere ? "Loading…" : "No reply to show here.")}
          </p>
        ))}
      {env &&
        !expanded &&
        questions.map(({ key, answer, asked, waiting: pending }) => {
          if (asked.state === "elsewhere" || (pending && (!answering || readOnly))) return null;
          return (
            <div
              key={key}
              className="rbrief-question"
              data-testid="brief-question"
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !waiting || event.defaultPrevented) return;
                event.stopPropagation();
                answerButton.current?.focus();
                setAnswering(false);
              }}
            >
              <BriefQuestion
                answer={answer}
                asked={asked}
                row={row}
                env={env}
                answering={answering}
              />
            </div>
          );
        })}
      {sources && <Sources rowKey={rowKey} row={row} quotes={quotes} />}
    </div>
  );
}

/** A row of Today or Overnight: its lead, its words and its sources unfolding under it. */
function BriefRowView({
  row,
  rowKey,
  lead,
  quotes,
  at,
}: {
  row: BriefRow;
  rowKey: string;
  lead: ReactNode;
  quotes: Opened;
  at: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rbrief-row-item">
      <button
        type="button"
        className="rbrief-row"
        aria-expanded={open}
        onClick={(event) => {
          if (selecting(event.currentTarget)) return;
          if (!open) quotes.holdPlace();
          setOpen(!open);
        }}
        data-testid="brief-row"
      >
        <span className="rbrief-lead">{lead}</span>
        <span className="rbrief-row-text" {...{ [AT_ATTRIBUTE]: at }}>
          {row.text}
        </span>
        <ChevronIcon className="rbrief-row-chevron" />
      </button>
      {open && <Sources rowKey={rowKey} row={row} quotes={quotes} />}
    </li>
  );
}

function Section({
  name,
  count = 0,
  children,
}: {
  name: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="rbrief-section" aria-label={name}>
      <h3 className="rbrief-section-name">
        {name}
        {count > 0 && <span className="rbrief-count">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/**
 * When a brief was sent, as its byline says it: "Saturday, Dec 19 · 12:01 AM". At phone width it is
 * drawn as "Dec 19 · 12:01 AM" (brief.css), while what is read out, found, copied and the tooltip
 * keep the whole date.
 */
function SentAt({ at }: { at: number }) {
  const whole = `${longDay(at)} · ${clockTime(at)}`;
  return (
    <span className="rbrief-sent" title={whole} data-short={`${shortDay(at)} · ${clockTime(at)}`}>
      <span className="rbrief-sent-whole">{whole}</span>
    </span>
  );
}

export function BriefReply({
  brief,
  sentAt,
  words = null,
}: {
  brief: RoutineBrief;
  sentAt: number | null;
  /** The reply's stored Markdown, whose words a quote of the brief is measured in. */
  words?: string | null;
}) {
  const state = useClawtrateState();
  const env = useContext(CardEnvContext);
  const shell = useContext(BriefShellContext);
  const quotes = useOneQuote();
  const infoId = useId();
  // The chat's own bot; else the bot whose routine published it.
  const bot: Bot | undefined =
    env?.bot ??
    botOf(state, state.routines.routines.find((each) => each.id === brief.routineId)?.botId ?? "");
  const needsYou = brief.needsYou.map((row) => resolveRow(state, row));
  const today = useMemo(() => inTimeOrder(brief.today), [brief.today]);
  const stored = useMemo(() => (words === null ? null : indexBrief(brief, words)), [brief, words]);
  const places = stored?.places;
  const keep = useCallback(
    (element: HTMLElement | null) => {
      if (element && stored !== null) keepStoredWords(element, stored.words);
    },
    [stored],
  );
  const since =
    brief.read.since > 0
      ? `Since ${longDay(brief.read.since)}, ${clockTime(brief.read.since)}.`
      : null;
  return (
    <article className="rbrief" data-testid="brief" aria-label={brief.title} ref={keep}>
      <header className="rbrief-head">
        <div className="rbrief-from" data-byline={bot || sentAt !== null ? "" : undefined}>
          {bot && <Avatar bot={bot} className="rbrief-avatar" />}
          <span>
            {bot && <b>{bot.name}</b>}
            {sentAt !== null && (
              <>
                {bot && " · "}
                <SentAt at={sentAt} />
              </>
            )}
          </span>
        </div>
        <h2 className="rbrief-title" {...{ [AT_ATTRIBUTE]: places?.get("title") }}>
          {brief.title}
        </h2>
        <p
          className="rbrief-read"
          data-testid="brief-read"
          {...{ [AT_ATTRIBUTE]: places?.get("read") }}
        >
          {readLine(brief.read)}
          {since && <InfoTip id={infoId} about="what it read" describes={false} />}
        </p>
        {since && <InfoCard id={infoId}>{since}</InfoCard>}
      </header>
      <Section
        name="Needs you"
        count={
          needsYou.filter(({ questions, waiting }) => questions.length === 0 || waiting).length
        }
      >
        {brief.needsYou.length === 0 ? (
          <p className="rbrief-empty">Nothing needs you.</p>
        ) : (
          <div className="rbrief-cards">
            {needsYou.map((resolved, index) => (
              <NeedsYouCard
                key={index}
                resolved={resolved}
                rowKey={`needs-${index}`}
                quotes={quotes}
                at={places?.get(`needsYou:${index}`)}
              />
            ))}
          </div>
        )}
      </Section>
      {today.length > 0 && (
        <Section name="Today">
          <ul className="rbrief-rows">
            {today.map(({ row, at, index }) => (
              <BriefRowView
                key={index}
                row={row}
                rowKey={`today-${index}`}
                lead={at === null ? null : clockTime(at)}
                quotes={quotes}
                at={places?.get(`today:${index}`)}
              />
            ))}
          </ul>
        </Section>
      )}
      {brief.overnight.length > 0 && (
        <Section name="Overnight">
          <ul className="rbrief-rows">
            {brief.overnight.map((row, index) => {
              const by = rowBot(state, row);
              return (
                <BriefRowView
                  key={index}
                  row={row}
                  rowKey={`overnight-${index}`}
                  lead={by ? <Avatar bot={by} className="rbrief-avatar" /> : null}
                  quotes={quotes}
                  at={places?.get(`overnight:${index}`)}
                />
              );
            })}
          </ul>
        </Section>
      )}
      <RepeatBrief brief={brief} bot={bot} sentAt={sentAt} shell={shell} />
    </article>
  );
}
