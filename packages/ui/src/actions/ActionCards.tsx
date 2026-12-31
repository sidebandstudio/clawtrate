// The action cards (docs/design/conversation.md, sections 7 to 9): a single
// card, a fold and its rows, the "Thought" line and the run line. What each
// says is the engine's reading (`@clawtrate/core`, `actions.ts`); these
// components only draw it and keep what the reader opened (`view-state.ts`).

import { StepFileLinks, WorkLinksContext, type CallRef } from "../work/links.tsx";
import {
  actionWords,
  botIdFromSessionKey,
  callFromStep,
  foldLineOf,
  FORGOTTEN_PUT_BACK,
  forgottenItem,
  gatewayStamp,
  HostReplyLost,
  isOpenOutcome,
  lineOf,
  makeBotMainChat,
  newSendId,
  openChatWith,
  outcomeCounts,
  insideWords,
  outcomeOf,
  readableOf,
  screenControlRefusal,
  tookOf,
  unansweredSend,
  unsureSend,
  type ActionCall,
  type ActionLine,
  type FoldLine,
  type FeedMember,
  type ReadingContext,
  type Run,
  type RunLine,
  type Step,
  type Thought,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  CardFoot,
  CodeBlock,
  CopyButton,
  Fields,
  Glyph,
  RawView,
  useRawDisclosure,
} from "../cards/parts.tsx";
import { copyWhat, RAW_WORDS, rawPlace } from "../cards/raw-format.ts";
import { CardEnvContext, OpenTaskContext, useStepHandover } from "../cards/context.tsx";
import { useBridgeIfAny, useEngineMachine } from "../bridge.tsx";
import { GetHelpButton } from "../help-context.tsx";
import { ChevronIcon, FileIcon } from "../icons.tsx";
import { asRunning, clawtrateToolName, clawtrateToolRow, elapsed, ownToolWords } from "../live.ts";
import { noteMemoryChanged } from "../memory/memory-changes.ts";
import { RememberedRow } from "../memory/RememberedRow.tsx";
import { OwnLine } from "../OwnLine.tsx";
import { useNow } from "../StatusLine.tsx";
import { ClawtrateMark } from "./ClawtrateMark.tsx";
import { KindIcon } from "./icons.tsx";
import { rawContentOf, thoughtRaw, type RawEnv } from "./raw-content.ts";
import { actionKey, readView, useView, viewKeys, writeView } from "./view-state.ts";
import "./actions.css";

const { tookWords, elapsedWords, thoughtFor, durationWords } = actionWords;

/** What every action card in one task shares. */
export type ActionEnv = {
  taskKey: string;
  sessionKey: string;
  retryApp?: { runId: string; callId: string } | undefined;
  ctx: ReadingContext;
  /** The engine's step a call was read from, and its run's id (`CallSteps.of`). */
  stepOf: RawEnv["stepOf"];
  /** A step's raw payload, of its run when named, read whole when needed. */
  rawState: RawEnv["rawState"];
  /** The connection is down: what was running is last seen. */
  lost: boolean;
  /** Approvals are not sent on this connection. */
  readOnly: boolean;
  /** Whom the card a call waits on waits for (`waitsForWords`), where the engine says. */
  waits?: (call: ActionCall) => string | undefined;
  /** The reasoning effort the task asks for, when its row records one. */
  effort: string | null;
  /** The effort each run asked for, as recorded when it was first seen under way (F-044). */
  runEfforts?: ReadonlyMap<string, string | null>;
  /**
   * How a call's card or row came to be drawn: with the feed's first drawing; `new`, arrived live
   * since, and rises in (7.4); or `again`, drawn before in this feed and only moved (a run the
   * engine drew, now drawn from history), which doesn't arrive again. By `actionKey`.
   */
  arriving: (key: string) => "first" | "new" | "again";
  /** A call's card or row is drawn: drawn again, it is `again`. */
  drew: (key: string) => void;
  /** On the engine, the machine the calls ran on. */
  on?: string | undefined;
  /** The calls that have just ended and still say they run (`useQuickSteps`). */
  quick?: ReadonlySet<string> | undefined;
};

/** How a card or row came to be drawn (`ActionEnv.arriving`), taken once, as it is first drawn. */
function useArrival(env: ActionEnv, key: string): "first" | "new" | "again" {
  const [arrival] = useState(() => env.arriving(key));
  useEffect(() => env.drew(key), [env, key]);
  return arrival;
}

/** A fold's row, rising in when it arrived live: 4 px over 200 ms. */
function FoldItem({ call, children }: { call: CallRef; children: ReactNode }) {
  const fresh = useArrival(useActionEnv(), actionKey(call)) === "new";
  return <li data-fresh={fresh || undefined}>{children}</li>;
}

export const ActionEnvContext = createContext<ActionEnv | null>(null);

export function useActionEnv(): ActionEnv {
  const env = useContext(ActionEnvContext);
  if (!env) throw new Error("action cards need an ActionEnvContext");
  return env;
}

/** The DOM id of a call's card or row, so the status line and "Show in chat" can find it. */
export const actionDomId = (call: CallRef) => `action-${actionKey(call).replace(/[^\w-]/g, "_")}`;

/** The call as this connection sees it: last seen while the connection is lost, the read tier's waiting words. */
function seen(call: ActionCall, env: ActionEnv): ActionCall {
  const waits = env.waits?.(call);
  return {
    ...call,
    lastSeen: env.lost,
    readOnly: env.readOnly,
    ...(waits !== undefined && { waits }),
  };
}

// The line --------------------------------------------------------------------------

/** `described`: what a Clawtrate tool row says after its name, its detail and state (#3376). */
type RowLine = ActionLine & {
  clawtrate?: boolean;
  stateInLabel?: boolean;
  described?: string | undefined;
};

/**
 * Keep the call's detail, status and duration. Only its name, its recorded state and, on a
 * Clawtrate tool row, the title the engine's record kept for the call give the label. A call that
 * ended at once still reads as running for a moment (`useQuickSteps`).
 */
function rowLine(given: ActionCall, env: ActionEnv): RowLine {
  const call = env.quick?.has(given.id) ? asRunning(given) : given;
  const line = lineOf(call, env.ctx);
  const words = ownToolWords(call, env.ctx, env.on !== undefined);
  if (!words) return line;
  const row = clawtrateToolRow(call, env.ctx, env.on !== undefined);
  const [action, running, done] = row ? [row.action, row.running, row.done] : words;
  // Read the call's codes alone. The output can look like a refusal, and a later stop
  // of the whole run cannot turn an earlier failed call into a stopped one.
  const outcome = outcomeOf({ ...call, text: null, runStopped: false }, env.ctx).outcome;
  const took = tookOf(call);
  const state =
    line.state.type === "word"
      ? line.outcome === "waiting"
        ? insideWords(line.state.word)
        : line.state.word.toLowerCase()
      : line.state.type === "elapsed"
        ? "running"
        : took === null
          ? "done"
          : actionWords.spokenSeconds(took);
  let label: string;
  switch (outcome) {
    case "running":
      label = running;
      break;
    case "done":
    case "made":
      label = done;
      break;
    case "waiting":
      label = `Waiting to ${action}`;
      break;
    case "refused":
      label = `Declined to ${action}`;
      break;
    case "stopped":
      label = `Stopped ${running[0]!.toLowerCase()}${running.slice(1)}`;
      break;
    case "failed":
      // A click may have been sent even when the Mac couldn't say where it landed.
      label =
        call.engineTool === "computer"
          ? "Tried to use the computer"
          : (row?.failed ?? `Couldn't ${action}`);
      break;
    default:
      // A call with no known result must never claim to have finished. Its own words, named the
      // same way as the others (#3376).
      return {
        ...line,
        clawtrate: true,
        spoken: `${[line.verb, line.object].filter(Boolean).join(" ")} · Clawtrate`,
        described: [line.detail, line.exit, state].filter(Boolean).join(", ") || undefined,
      };
  }
  const stateInLabel = outcome === "failed" || outcome === "stopped";
  const name = `${label} · Clawtrate`;
  return {
    ...line,
    clawtrate: true,
    stateInLabel,
    verb: "",
    object: label,
    title: [name, line.detail].filter(Boolean).join(" · "),
    // Its name is one status, "{label} · Clawtrate"; its detail and state follow as its
    // description (#3376).
    spoken: name,
    described: [line.detail, stateInLabel ? null : state].filter(Boolean).join(", ") || undefined,
  };
}

function ActionIcon({
  clawtrate,
  working,
  icon,
}: {
  clawtrate?: boolean | undefined;
  working: boolean;
  icon: ActionLine["icon"];
}) {
  if (clawtrate) return <ClawtrateMark />;
  return working ? <Glyph state="working" /> : <KindIcon icon={icon} />;
}

/** "0:42" once something has run for more than 2 seconds. */
function Elapsed({ since }: { since: number | null }) {
  const now = useNow(since !== null);
  if (since === null || now - since < 2000) return null;
  return <span className="action-elapsed">{elapsedWords(now - since)}</span>;
}

function StateOf({ line, call }: { line: RowLine; call: ActionCall }) {
  if (line.stateInLabel) return null;
  const s = line.state;
  if (s.type === "time") {
    const took = tookOf(call);
    return took !== null ? <time className="action-time">{tookWords(took)}</time> : null;
  }
  if (s.type === "elapsed") return <Elapsed since={call.startedAt} />;
  return (
    <>
      <Glyph state={s.glyph} />
      {s.word}
    </>
  );
}

function Detail({
  text,
  mono,
  exit,
  tone,
}: {
  text: string;
  mono: boolean;
  exit?: string;
  tone?: string | null;
}) {
  return (
    <span className="action-detail" data-tone={tone ?? undefined}>
      {text ? <span className={mono ? "mono" : undefined}>{text}</span> : null}
      {text && exit ? " " : null}
      {exit ? <span className="action-exit">{exit}</span> : null}
    </span>
  );
}

/**
 * A card's line, single or folded: the verb, the icon and what it acted on as
 * one sentence; the detail; the state (7.2). One component for both, so the
 * line keeps its element when a card becomes a fold.
 */
function LineSummary({
  clawtrate,
  verb,
  object,
  icon,
  working,
  detail,
  mono,
  exit,
  detailTone,
  stateTone,
  state,
  spoken,
  described,
  title,
}: {
  clawtrate?: boolean | undefined;
  verb: string;
  object: string;
  icon: ActionLine["icon"];
  working: boolean;
  detail: string;
  mono: boolean;
  exit?: string;
  detailTone?: string | null;
  stateTone?: string | undefined;
  state: ReactNode;
  spoken: string;
  /** Said after the name, as its description: a Clawtrate tool row's detail and state. */
  described?: string | undefined;
  title: string;
}) {
  return (
    <summary
      aria-label={spoken}
      aria-description={described}
      title={title}
      onClick={keepWhenSelecting}
    >
      {/* One run of text in a narrow command card, "Ran cat AGENTS.md"; elsewhere two cells. */}
      <span className="action-line">
        <span className="action-sentence">
          {verb && <span className="action-verb">{verb}</span>}{" "}
          <span className="action-what">
            <ActionIcon clawtrate={clawtrate} working={working} icon={icon} />
            {object ? <span className="action-object">{object}</span> : null}
          </span>
        </span>{" "}
        <Detail text={detail} mono={mono} {...(exit ? { exit } : {})} tone={detailTone ?? null} />
      </span>
      <span className="action-state" data-tone={stateTone}>
        {state}
      </span>
      <ChevronIcon className="chevron" />
    </summary>
  );
}

// Opened: Readable and Raw ------------------------------------------------------------

function Readable({ call, env }: { call: ActionCall; env: ActionEnv }) {
  const view = readableOf(call, env.ctx);
  const links = useContext(WorkLinksContext);
  const truncated = env.stepOf(call)?.step.truncated ? "text" : undefined;
  // The line says the gateway can't control a screen (#1780); Help checks what it has that could.
  const refused = screenControlRefusal(call);
  const botId = refused ? botIdFromSessionKey(env.sessionKey) : null;
  return (
    <>
      {botId && (
        <p className="action-help">
          <GetHelpButton
            subject={{ botId, desktop: refused === "node" ? "node" : true }}
            quiet={false}
          />
        </p>
      )}
      <Fields
        rows={view.rows.filter(
          (row) =>
            row.label !== actionWords.LABELS.file ||
            !links?.filesOf(call)?.paths.includes(row.value),
        )}
      />
      {view.sentence && <p className="action-note">{view.sentence}</p>}
      {view.note && (
        <p className="action-note" data-tone="warn">
          {view.note}
        </p>
      )}
      {view.links.length > 0 && (
        <ul className="action-links">
          {view.links.map((link) => (
            <li key={link.url}>
              <a href={link.url} target="_blank" rel="noreferrer noopener">
                {link.title}
              </a>
              <span>{link.host}</span>
            </li>
          ))}
        </ul>
      )}
      {view.plan.length > 0 && (
        <ul className="action-plan">
          {view.plan.map((step, i) => (
            <li key={i} data-status={step.status}>
              {step.status === "completed" ? (
                <Glyph state="check" />
              ) : step.status === "in_progress" ? (
                <Glyph state="working" />
              ) : (
                <span className="plan-dot" aria-hidden="true" />
              )}
              {step.step}
              <span className="visually-hidden">, {step.status.replace("_", " ")}</span>
            </li>
          ))}
        </ul>
      )}
      {view.files.length > 0 && (
        <div className="chips">
          {view.files.map((file) => (
            <span className="chip" key={file}>
              <FileIcon />
              <span>{file.split("/").at(-1)}</span>
            </span>
          ))}
        </div>
      )}
      {view.block && (
        <CodeBlock
          label={view.block.label}
          text={view.block.text}
          copy={view.block.live ? "output" : copyWhat(view.block.label)}
          {...(view.block.error ? { tone: "danger" as const } : {})}
          {...(truncated && !view.block.live ? { truncated } : {})}
        />
      )}
      {view.empty && <p className="action-note">{view.empty}</p>}
      {view.exitCode !== null && (
        <Fields rows={[{ label: RAW_WORDS.exitCode, value: String(view.exitCode) }]} />
      )}
    </>
  );
}

/** A fresh request in this chat. Replaying the whole turn could repeat unrelated changes. */
function TryAppAgain({ env }: { env: ActionEnv }) {
  const chat = useContext(CardEnvContext);
  const [sent, setSent] = useState(false);
  const sendId = useRef<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  if (!chat || env.readOnly || chat.othersChat) return null;
  const ask = async () => {
    if (sent || env.lost || !chat.connected) return;
    setSent(true);
    setFailure(null);
    try {
      await chat.invoke({
        type: "sendMessage",
        key: env.taskKey,
        text: "Try publishing the app again",
        mode: "queue",
        sendId: (sendId.current ??= newSendId()),
        attachmentIds: [],
      });
    } catch (error) {
      // An unanswered message already has an outbox row. If only the reply was lost,
      // another press must use the same id so the engine can recognize it.
      if (unansweredSend(error)) return;
      if (!unsureSend(error) && !(error instanceof HostReplyLost)) sendId.current = null;
      setFailure(error instanceof Error ? error.message : String(error));
      setSent(false);
    }
  };
  return (
    <div className="action-help">
      <button
        type="button"
        className="button"
        data-size="sm"
        data-variant="primary"
        disabled={sent || env.lost || !chat.connected}
        onClick={() => void ask()}
      >
        Try again
      </button>
      {failure && <p role="alert">{failure}</p>}
    </div>
  );
}

/** A `make_bot` call that failed outside its bot's main chat: the one way there, under the line. */
function MainChatButton({ call, env }: { call: ActionCall; env: ActionEnv }) {
  const openTask = useContext(OpenTaskContext);
  const state = useBridgeIfAny()?.getState?.();
  const mainChat = state ? makeBotMainChat(env.stepOf(call)?.step, env.taskKey, state) : null;
  if (!mainChat || !openTask) return null;
  return (
    <p className="action-help">
      <button
        type="button"
        className="button"
        data-size="sm"
        data-testid="open-main-chat"
        onClick={() => openTask(mainChat.bot.id, mainChat.key)}
      >
        {openChatWith(mainChat.bot.name)}
      </button>
    </p>
  );
}

/** Undo on a bot's "Forgot" row: the item back from its archive, where it was (#3563). */
function ForgotUndo({ call, env }: { call: ActionCall; env: ActionEnv }) {
  const bridge = useBridgeIfAny();
  const state = bridge?.getState?.();
  const held = env.stepOf(call);
  const item =
    state && !env.readOnly ? forgottenItem(held?.step, held?.runId, env.taskKey, state) : null;
  // Closing the row unmounts it. Only a confirmed restore outlives that view.
  const [restored, setRestored] = useView<boolean>(
    env.taskKey,
    viewKeys.restored(state?.connection.gatewayId ?? null, actionKey(call)),
    false,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const said = restored ? FORGOTTEN_PUT_BACK : failure;
  const [busy, setBusy] = useState(false);
  if (!bridge || !state || !item) return null;
  const undo = () => {
    setBusy(true);
    bridge
      .invoke({ type: "undoForgottenMemory", ...item, stamp: gatewayStamp(state.connection) })
      .then(
        () => setRestored(true),
        (error: unknown) => setFailure(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        setBusy(false);
        noteMemoryChanged();
      });
  };
  return (
    <p className="action-help">
      {said === null ? (
        <button
          type="button"
          className="button"
          data-size="sm"
          data-testid="undo-forget"
          aria-label={`Undo: forgot ${item.text}`}
          disabled={busy}
          onClick={undo}
        >
          Undo
        </button>
      ) : (
        <span role="status">{said}</span>
      )}
    </p>
  );
}

/** Whether a finished run's step changed something that stays changed and has no line elsewhere. */
function changedAlone(step: Step): boolean {
  if (step.status !== "done") return false;
  switch (step.engineTool) {
    case "remember":
      return !!step.engineTitle && step.existed !== true;
    case "forget":
      return !!step.engineTitle;
    case "schedule_check_in":
    case "change_app_records":
    case "make_widget":
    case "update_widget":
    case "revise_app":
      return step.existed !== true;
    case "set_bot_picture":
    case "save_gmail_draft":
      return true;
    default:
      return false;
  }
}

/**
 * A finished run's changes that stay changed after it and have no line of the engine's or card of
 * their own, while commands are not shown (#3888): each memory it saved or forgot ("Remembered
 * “…”", "Forgot “…”"), each routine it scheduled, each change of an app's entries or design, its new picture and each draft it saved in Gmail
 * (#4471) is a Clawtrate line of its own, in the row's words, as a skill note's is, opening as a note
 * does to what the bot said it did and its Forget or Undo where it has one. With commands shown, the
 * run's line holds their rows instead, so each shows once. A remember or a schedule has its line
 * unless the engine recorded that it found the item already there (`existed: true`, kept since
 * schema 62), as Forget reads it. A routine the engine's own line tells of (`RoutineMadeLine`) has
 * that line alone.
 */
export function ChangeLines({ run }: { run: Run }) {
  const env = useActionEnv();
  const told = useContext(CardEnvContext)?.transcript.items.some(
    (item) => item.routineMade !== undefined && item.routineMade.runId === run.id,
  );
  const alone = (step: Step) =>
    changedAlone(step) && !(told && step.engineTool === "schedule_check_in");
  return (
    <>
      {run.steps.filter(alone).map((step) => {
        const call = seen(callFromStep(step, run), env);
        const memory = step.engineTool === "remember" || step.engineTool === "forget";
        return (
          <OwnLine
            key={step.id}
            words={rowLine(call, env).object}
            testId={memory ? "memory-line" : "change-line"}
            // How many others a draft is to comes last: never cut off.
            wraps={step.engineTool === "save_gmail_draft"}
            holds={step.engineTool !== "schedule_check_in" || !!call.text}
          >
            {(open) =>
              open && (
                <div className="skill-notes">
                  <div className="skill-note">
                    {call.text && <p className="skill-note-text">{call.text}</p>}
                    <ForgotUndo call={call} env={env} />
                    <RememberedRow call={call} env={env} />
                  </div>
                </div>
              )
            }
          </OwnLine>
        );
      })}
    </>
  );
}

/** The Readable and Raw tabs of one call (8.6). One tab stop; the arrows move between them. */
function ActionDetail({ call }: { call: ActionCall }) {
  const env = useActionEnv();
  const [view, setView] = useView<string>(env.taskKey, viewKeys.view(actionKey(call)), "readable");
  const id = actionDomId(call);
  const raw = rawContentOf(call, env);
  // The machine that sent it on the engine, the gateway otherwise, as Raw's own words name it.
  const region = rawPlace(useEngineMachine()).region;
  const loaded = useRef(false);
  useEffect(() => {
    if (view === "raw" && !loaded.current) {
      loaded.current = true;
      raw.load();
    }
  }, [view, raw]);
  const onKey = (event: KeyboardEvent) => {
    const order = ["readable", "raw"];
    const at = order.indexOf(view);
    const next =
      event.key === "ArrowRight"
        ? order[(at + 1) % 2]
        : event.key === "ArrowLeft"
          ? order[(at + 1) % 2]
          : event.key === "Home"
            ? "readable"
            : event.key === "End"
              ? "raw"
              : null;
    if (!next) return;
    event.preventDefault();
    setView(next);
    // Both tabs are already here. A Tab pressed straight after moves on from the chosen one.
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };
  // Without commands shown there is no Raw: the readable view alone (7.11).
  if (env.ctx.quiet)
    return (
      <div className="step-body" data-view="readable">
        <MainChatButton call={call} env={env} />
        <ForgotUndo call={call} env={env} />
        <RememberedRow call={call} env={env} />
        <StepFileLinks call={call} />
        <Readable call={call} env={env} />
      </div>
    );
  const tab = (key: string, label: string) => (
    <button
      type="button"
      role="tab"
      id={`${id}-tab-${key}`}
      aria-controls={`${id}-${key}`}
      aria-selected={view === key}
      tabIndex={view === key ? 0 : -1}
      data-view-button={key}
      onClick={() => setView(key)}
    >
      {label}
    </button>
  );
  return (
    <div className="step-body">
      <MainChatButton call={call} env={env} />
      <ForgotUndo call={call} env={env} />
      <RememberedRow call={call} env={env} />
      <div className="step-tools">
        <div className="seg" role="tablist" aria-label={RAW_WORDS.views} onKeyDown={onKey}>
          {tab("readable", RAW_WORDS.readable)}
          {tab("raw", RAW_WORDS.raw)}
        </div>
      </div>
      <div
        role="tabpanel"
        id={`${id}-readable`}
        aria-labelledby={`${id}-tab-readable`}
        data-view="readable"
        hidden={view !== "readable"}
      >
        {/* The files this action named, linked to the Work pane's Files tab, and back to them. */}
        <StepFileLinks call={call} />
        <Readable call={call} env={env} />
      </div>
      <div
        role="tabpanel"
        id={`${id}-raw`}
        aria-labelledby={`${id}-tab-raw`}
        data-view="raw"
        hidden={view !== "raw"}
      >
        {view === "raw" && (
          <div className="raw-panel" role="region" aria-label={region}>
            <RawView raw={raw.content} />
          </div>
        )}
      </div>
    </div>
  );
}

function ActionBody({
  call,
  thought,
  revision,
}: {
  call: ActionCall;
  thought: Thought | null;
  revision: number;
}) {
  return (
    <div className="action-body">
      {thought && (
        <div className="action-thought">
          <ThoughtLine thought={thought} place="card" revision={revision} />
        </div>
      )}
      <ActionDetail call={call} />
    </div>
  );
}

/** What an opened live row says of its action when the action's record gives no sentence. */
const NOW_SENTENCE: Partial<Record<string, string>> = {
  running: "Still running.",
  review: "Still running.",
  waiting: "Waiting for you.",
  done: "Done.",
  made: "Done.",
  failed: "It didn't finish.",
  stopped: "Stopped before it finished.",
};

/**
 * The action a live row is on, as the row opens to it: what it acts on in bold, then one plain
 * sentence, the card's detail when it has one. One press further, the card's full body.
 */
export function CurrentAction({ member, revision }: { member: FeedMember; revision: number }) {
  const env = useActionEnv();
  const call = seen(member.call, env);
  const line = rowLine(call, env);
  const row = clawtrateToolRow(call, env.ctx, env.on !== undefined);
  // A command keeps its whole line in bold; any other action its words, its detail the sentence.
  const words = [line.verb, line.object, line.mono ? line.detail : ""].filter(Boolean).join(" ");
  const name = row ? clawtrateToolName(row, call) : words;
  const waits = line.outcome === "waiting" && call.waits !== undefined && `${call.waits}.`;
  const sentence = (!line.mono && line.detail) || waits || NOW_SENTENCE[line.outcome] || "";
  const [open, setOpen] = useView<boolean>(env.taskKey, viewKeys.call(actionKey(call)), false);
  return (
    <details
      className="action-now"
      data-call={call.id}
      data-call-run={call.runId}
      data-status={line.outcome}
      id={actionDomId(call)}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label={[name, sentence].filter(Boolean).join(". ")} onClick={keepWhenSelecting}>
        <span className="action-now-text">
          <b className="action-now-name">{name}</b>
          {sentence && <span className="action-now-sentence">{sentence}</span>}
        </span>
        <ChevronIcon className="chevron" />
      </summary>
      {open && <ActionBody call={call} thought={member.thought} revision={revision} />}
    </details>
  );
}

// A fold -----------------------------------------------------------------------------

const ROW_STATUS: Record<string, string> = {
  running: "running",
  review: "running",
  waiting: "waiting",
  failed: "failed",
  blocked: "failed",
  unavailable: "failed",
  notfound: "skipped",
  refused: "skipped",
  denied: "skipped",
  suppressed: "skipped",
  stopped: "skipped",
  unknown: "skipped",
};

/**
 * A drag that selects a line's text (an opened command, which Readable doesn't repeat) copies it;
 * the click that ends it doesn't close the card or row.
 */
function keepWhenSelecting(event: MouseEvent<HTMLElement>) {
  const selected = window.getSelection();
  if (selected && !selected.isCollapsed && event.currentTarget.contains(selected.anchorNode))
    event.preventDefault();
}

/** A row inside an opened fold: the action in the singular (7.4). */
function FoldRow({ member, revision }: { member: FeedMember; revision: number }) {
  const env = useActionEnv();
  const call = seen(member.call, env);
  const line = rowLine(call, env);
  const [open, setOpen] = useView<boolean>(env.taskKey, viewKeys.call(actionKey(call)), false);
  const working = (line.outcome === "running" || line.outcome === "review") && !line.leaves;
  return (
    <details
      className="step"
      data-testid="tool-call"
      data-call={call.id}
      data-call-run={call.runId}
      id={actionDomId(call)}
      data-status={ROW_STATUS[line.outcome] ?? "done"}
      data-command={line.command !== undefined ? "" : undefined}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        aria-label={line.spoken}
        aria-description={line.described}
        title={line.title}
        onClick={keepWhenSelecting}
      >
        <span className="step-node">
          <ActionIcon clawtrate={line.clawtrate} working={working} icon={line.icon} />
        </span>
        <span className="step-title">{[line.verb, line.object].filter(Boolean).join(" ")}</span>
        <span className="step-detail">
          {line.detail ? (
            <span className={line.mono ? "mono" : undefined}>{line.detail}</span>
          ) : null}
        </span>
        <span className="step-status">
          <StateOf line={line} call={call} />
        </span>
        <ChevronIcon className="chevron" />
      </summary>
      {/* Its readable view is drawn, and formatted, only once the row is opened. */}
      {open && member.thought && (
        <div className="action-thought">
          <ThoughtLine thought={member.thought} place="card" revision={revision} />
        </div>
      )}
      {open && <ActionDetail call={call} />}
    </details>
  );
}

function FoldState({ fold }: { fold: FoldLine }) {
  const s = fold.state;
  switch (s.type) {
    case "waiting":
      return (
        <>
          <Glyph state="waiting" />
          {s.waits ?? (s.readOnly ? "Waiting for approval" : "Waiting for you")}
        </>
      );
    case "running":
      return s.lastSeen ? (
        <>
          <Glyph state="working" />
          Last seen running
        </>
      ) : (
        <Elapsed since={s.since} />
      );
    case "counts":
      return (
        <>
          <Glyph state={s.glyph} />
          {s.words}
        </>
      );
    case "time":
      return s.ms !== null ? <time className="action-time">{tookWords(s.ms)}</time> : null;
  }
}

/**
 * One card for one call (7.2), or one card for several calls with one key in a
 * row (7.4). One component draws both, so that when a card becomes a fold its
 * line, the same element, keeps its place and its focus.
 */
export function ActionGroup({ members, revision }: { members: FeedMember[]; revision: number }) {
  const env = useActionEnv();
  const calls = members.map((m) => seen(m.call, env));
  const first = actionKey(calls[0]!);
  const single = calls.length === 1;
  const line = single ? rowLine(calls[0]!, env) : null;
  const fold = single ? null : foldLineOf(calls, env.ctx);
  // A card that was open becomes a fold that is open, with that card as its open first row.
  const [cardOpen, setCardOpen] = useView<boolean>(env.taskKey, viewKeys.call(first), false);
  // A fold split by a reconciliation: the part after it opens if the fold it came from was open.
  // Taken once, when this group first becomes a fold: later its members name it as their own fold.
  const opensAsFold = () => {
    const from = readView(env.taskKey, viewKeys.member(first));
    return (
      readView(env.taskKey, viewKeys.call(first)) === true ||
      (typeof from === "string" && readView(env.taskKey, viewKeys.fold(from)) === true)
    );
  };
  const [startsOpen, setStartsOpen] = useState<boolean | null>(() =>
    single ? null : opensAsFold(),
  );
  if (!single && startsOpen === null) setStartsOpen(opensAsFold());
  const [foldOpen, setFoldOpen] = useView<boolean>(
    env.taskKey,
    viewKeys.fold(first),
    startsOpen ?? (!single && opensAsFold()),
  );
  // Remember which fold each member is in, once drawn.
  const memberKey = calls.map(actionKey).join("\n");
  useEffect(() => {
    if (single) return;
    for (const id of memberKey.split("\n")) writeView(env.taskKey, viewKeys.member(id), first);
  }, [env.taskKey, first, memberKey, single]);
  const open = single ? cardOpen : foldOpen;
  const setOpen = single ? setCardOpen : setFoldOpen;
  // A call that becomes the T3 Code card once the engine has its record hands that card how the
  // reader left it: open or closed, and whether focus was in it.
  const handover = useStepHandover();
  const note = (element: HTMLDetailsElement, focused: boolean) => {
    if (single) handover?.note(first, { open: element.open, focused });
  };
  const arrival = useArrival(env, first);
  // A card that only moved, open, shows its body as it was; opened again, the body fades in.
  const [kept, setKept] = useState(arrival === "again" && open);
  const common = {
    className: "card action",
    "data-fresh": arrival === "new" || undefined,
    "data-kept": kept || undefined,
    open,
    onToggle: (event: { currentTarget: HTMLDetailsElement }) => {
      if (event.currentTarget.open !== open) setKept(false);
      if (event.currentTarget.open !== open) setOpen(event.currentTarget.open);
      note(event.currentTarget, event.currentTarget.contains(document.activeElement));
    },
    onFocus: (event: { currentTarget: HTMLDetailsElement }) => note(event.currentTarget, true),
    onBlur: (event: { currentTarget: HTMLDetailsElement; relatedTarget: EventTarget | null }) =>
      note(event.currentTarget, event.currentTarget.contains(event.relatedTarget as Node | null)),
  };
  if (line) {
    const member = members[0]!;
    const card = (
      <details
        {...common}
        data-kind={line.kind}
        data-status={line.outcome}
        data-problem={line.problem ?? undefined}
        data-call={calls[0]!.id}
        data-call-run={calls[0]!.runId}
        data-command={line.command !== undefined ? "" : undefined}
        id={actionDomId(calls[0]!)}
        data-testid="tool-call"
      >
        <LineSummary
          clawtrate={line.clawtrate}
          verb={line.verb}
          object={line.object}
          icon={line.icon}
          working={isOpenOutcome(line.outcome) && line.outcome !== "waiting" && !line.leaves}
          detail={line.detail}
          mono={line.mono}
          exit={line.exit}
          stateTone={line.state.type === "word" ? line.state.tone : undefined}
          state={<StateOf line={line} call={calls[0]!} />}
          spoken={line.spoken}
          described={line.described}
          title={line.title}
        />
        {/* Its readable view is drawn, and formatted, only once the card is opened. */}
        {open && <ActionBody call={calls[0]!} thought={member.thought} revision={revision} />}
      </details>
    );
    const retry = env.retryApp;
    if (
      retry &&
      retry.runId === member.call.runId &&
      retry.callId === member.call.id &&
      line.outcome === "failed"
    )
      return (
        <div className="app-retry">
          {card}
          <TryAppAgain env={env} />
        </div>
      );
    return card;
  }
  const f = fold!;
  const label = `${f.verb} ${f.object}`.trim();
  const working =
    f.state.type === "running" && f.running !== null && !f.running.leaves && f.tone === null;
  return (
    <details
      {...common}
      data-fold={calls.length}
      data-kind={f.kind}
      data-status={f.status}
      data-first={calls[0]!.id}
      data-call-run={calls[0]!.runId}
      id={`fold-${actionDomId(calls[0]!)}`}
    >
      <LineSummary
        verb={f.verb}
        object={f.object}
        icon={f.icon}
        working={working}
        detail={f.detail}
        mono={false}
        detailTone={f.tone}
        stateTone={
          f.state.type === "waiting"
            ? "warn"
            : f.state.type === "counts" && f.state.danger
              ? "danger"
              : undefined
        }
        state={<FoldState fold={f} />}
        spoken={f.spoken}
        title={f.title}
      />
      <div className="action-body">
        <ol className="fold-rows" aria-label={label}>
          {members.map((member) => (
            <FoldItem key={member.call.id} call={member.call}>
              <FoldRow member={member} revision={revision} />
            </FoldItem>
          ))}
        </ol>
      </div>
    </details>
  );
}

// Reasoning ----------------------------------------------------------------------------

/**
 * "Thought for 4s": inside the card it led to, over the reply, or at the end
 * of a run. Folded always until opened; its open state lasts only while its
 * run's reasoning revision is unchanged (7.5).
 */
export function ThoughtLine({
  thought,
  place,
  revision,
}: {
  thought: Thought;
  place: "card" | "reply" | "end";
  revision: number;
}) {
  const env = useActionEnv();
  const [open, setOpen] = useView<boolean>(
    env.taskKey,
    viewKeys.thought(actionKey(thought.segments[0]!), revision),
    false,
  );
  const raw = thoughtRaw(thought, env);
  const disclosure = useRawDisclosure(raw.load);
  return (
    <details
      className="thought"
      data-place={place}
      data-thought={thought.id}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line">
        {thoughtFor(thought.ms !== null ? durationWords(thought.ms) : null)}
        <ChevronIcon className="chevron" />
      </summary>
      <div className="thought-body">
        {thought.segments.map((segment) => (
          <p className="step-thought" key={segment.id}>
            {segment.text}
          </p>
        ))}
        <CardFoot disclosure={disclosure} raw={raw.content} />
      </div>
    </details>
  );
}

// The run line -------------------------------------------------------------------------

/**
 * "4 actions": the folded cards of a run with no run line, such as a cancelled one, behind a line of
 * their own, counted as a run line counts them, with no failed count (#3888). Kept open as a run
 * line is.
 */
export function ActionsLine({
  id,
  calls,
  children,
}: {
  id: string;
  calls: ActionCall[];
  children: ReactNode;
}) {
  const env = useActionEnv();
  const [open, setOpen] = useView<boolean>(env.taskKey, viewKeys.run(id), false);
  const words = [
    actionWords.RUN_LINE.actions(calls.length),
    ...outcomeCounts(calls, env.ctx).problems,
  ].join(" · ");
  return (
    <details
      className="run-line"
      data-testid="run-line"
      data-run={id}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line" aria-label={words}>
        <span className="run-count">{words}</span>
        <ChevronIcon className="chevron" />
      </summary>
      <div className="run-actions">{children}</div>
    </details>
  );
}

/**
 * "Worked for 1m 12s · 14 actions", after everything the run put in the transcript (7.7), while
 * commands are shown. It never counts the actions that failed (#3888).
 */
export function RunLineView({
  runId,
  line,
  model,
  reportedEffort,
  asked,
  children,
  fold = false,
  single,
}: {
  runId: string;
  line: RunLine;
  model: string | null;
  reportedEffort?: string | null | undefined;
  asked?: Run["asked"] | undefined;
  /**
   * The run called a Clawtrate tool: the line is its fold, the actions and the time it worked in a
   * pill with the chevron (the count from the second action), opening to the run's actions.
   */
  fold?: boolean;
  /** A fold's only action: the line is then that action's finished row, its time and chevron. */
  single?: ActionCall | undefined;
  /** The run's block: its actions, in order. */
  children?: ReactNode;
}) {
  const env = useActionEnv();
  const [open, setOpen] = useView<boolean>(env.taskKey, viewKeys.run(runId), false);
  const named = [
    line.label,
    actionWords.RUN_LINE.actions(line.actions),
    line.shown < line.actions ? actionWords.RUN_LINE.shown(line.shown) : null,
    ...line.problems,
  ]
    .filter(Boolean)
    .join(" · ");
  const time = line.worked !== null && line.worked >= 1000 ? elapsed(line.worked) : null;
  const extras = line.problems.map((problem) => (
    <span key={problem} className="run-problem">
      {problem}
    </span>
  ));
  // One action, done: the fold is its finished row, the mark and its words, then the time.
  const one = fold && single && line.actions === 1 ? rowLine(seen(single, env), env) : null;
  const row = one?.clawtrate && !one.stateInLabel ? one : null;
  const summary = row ? (
    <summary
      className="event-line tool-fold"
      data-single=""
      aria-label={[`${row.object} · Clawtrate`, time, ...line.problems].filter(Boolean).join(" · ")}
    >
      <ClawtrateMark hidden />
      <span className="run-single">{row.object}</span>
      <span className="tool-pill">
        {time && <span className="run-time">{time}</span>}
        <ChevronIcon className="chevron" />
      </span>
      {extras}
    </summary>
  ) : fold ? (
    <summary
      className="event-line tool-fold"
      aria-label={[
        `${line.actions} ${line.actions === 1 ? "action" : "actions"}`,
        time,
        ...line.problems,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <span className="tool-pill">
        {line.actions > 1 && (
          <>
            <span className="run-count">{line.actions} actions</span>
            {time && <i aria-hidden="true" />}
          </>
        )}
        {time && <span className="run-time">{time}</span>}
        <ChevronIcon className="chevron" />
      </span>
      {extras}
    </summary>
  ) : null;
  return (
    <details
      className="run-line"
      data-testid="run-line"
      data-run={runId}
      data-fold={fold ? "clawtrate" : undefined}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {summary ?? (
        <summary className="event-line" aria-label={named}>
          <span className="run-label">{line.label}</span>
          <span aria-hidden="true">·</span>
          <span className="run-count">
            {line.actions} {line.actions === 1 ? "action" : "actions"}
          </span>
          {line.shown < line.actions && (
            <>
              <span aria-hidden="true">·</span>
              <span className="run-shown">{line.shown} shown</span>
            </>
          )}
          {line.problems.map((problem) => (
            <span key={problem}>
              <span aria-hidden="true">· </span>
              <span className="run-problem">{problem}</span>
            </span>
          ))}
          <ChevronIcon className="chevron" />
        </summary>
      )}
      {children && <div className="run-actions">{children}</div>}
      <RunRecord runId={runId} model={model} reportedEffort={reportedEffort} asked={asked} />
    </details>
  );
}

/** Older transcripts keep the effort the task asked for separately. */
function legacyRecordOf(env: ActionEnv, runId: string, model: string | null) {
  // A turn's own record where the view keeps them, never the task's level now; elsewhere the task's.
  const effort = env.runEfforts ? (env.runEfforts.get(runId) ?? null) : env.effort;
  return model && actionWords.RUN_LINE.record(model, effort);
}

/** What an opened run line ends with: the run's model and effort, the model it asked for, its id. */
export function RunRecord({
  runId,
  model,
  reportedEffort,
  asked,
}: {
  runId: string;
  model: string | null;
  reportedEffort?: string | null | undefined;
  asked?: Run["asked"] | undefined;
}) {
  const env = useActionEnv();
  const record =
    reportedEffort === undefined
      ? legacyRecordOf(env, runId, model)
      : [
          model,
          reportedEffort && `${reportedEffort} effort`,
          asked && actionWords.RUN_LINE.asked(asked),
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    // The id is copied whole and kept on the line for what reads it, never drawn.
    <p className="run-record" data-run-id={runId}>
      {/* The dot stays with the record's last word, so a long model never leaves it alone. */}
      {record && (
        <span>
          {record}
          <span aria-hidden="true">{"\u00a0·"}</span>
        </span>
      )}
      <CopyButton what="run id" text={runId} words />
    </p>
  );
}
