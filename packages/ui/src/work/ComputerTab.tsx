// The Computer tab (work-pane.md, sections 15 to 19): the bot's browser,
// watched only when the person asks, taken over and handed back, where the
// task's work runs, and what it did there. The engine keeps the pane
// (`state.computer.panes[viewer]`); this draws it and sends the person's
// commands. Words come from the engine's catalogue (`computerWords`).

import {
  approvalTarget,
  browserUse,
  browserFailure,
  callFromStep,
  commandRows,
  commandsRanOn,
  computerWords as words,
  foldFailures,
  lineOf,
  pictureAge,
  stopProgress,
  recentActions,
  type Bot,
  type ClawtrateBridge,
  type ComputerPane,
  type ComputerState,
  type ConnectionState,
  type MachineFacts,
  type NodeRecord,
  type QuestionCard,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { KindIcon } from "../actions/icons.tsx";
import { useBridge } from "../bridge.tsx";
import { clockTime } from "../format.ts";
import { EyeIcon, EyeOffIcon, ExpandIcon, HandIcon, MachineIcon, ScreenIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { hostWords } from "../machines/words.ts";
import { readPreference, useShowCommands, writePreference } from "../preferences.ts";
import { commandRowWords } from "./command-row.ts";
import {
  afterRead,
  browserReason,
  desktopLine,
  prepareResult,
  machineRows,
  withoutPlugin,
  type PrepareTried,
} from "./computer-plain.ts";
import { pictureWords, useFrames, useNow, type FrameCanvases, type Picture } from "./frames.ts";
import { machineReader } from "./machine-reads.ts";
import { ScreenView } from "./ScreenView.tsx";
import "./computer.css";

const glyph = (state: string) => <span className="glyph" data-state={state} aria-hidden="true" />;

const domainOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

/** The tab is in front of the person: shown, and the window not hidden. */
function useShown(visible: boolean): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible && !hidden;
}

export type ComputerTabProps = {
  bridge: ClawtrateBridge;
  bot: Bot;
  /** Every bot, for control kept on another bot's browser after switching (`outOfSight`). */
  bots?: readonly Bot[];
  taskKey: string;
  transcript: Transcript | undefined;
  computer: ComputerState | undefined;
  connection: ConnectionState;
  /** This connection may send (and the host is not pinned read-only). */
  interactive: boolean;
  visible: boolean;
  announce: (text: string) => void;
  onShowInChat: (stepId: string) => void;
  /** Bring that question's card into view in the chat. */
  onShowQuestion: (questionId?: string) => void;
  /** Absent on a host pinned to the read tier: it never asks for more access. */
  onRequestAccess: (() => void) | null;
  /** Settings, on Machines, where a node's settings are; absent where there is no Settings. */
  onOpenMachines?: (() => void) | undefined;
};

export function ComputerTab(props: ComputerTabProps) {
  const { bridge, bot, taskKey, transcript, computer, connection, interactive, announce } = props;
  const name = bot.name;
  const shown = useShown(props.visible);
  const [viewer, setViewer] = useState<string | null>(null);
  /** Each showing of the tab has its number: the full view belongs to one showing. */
  const [showing, setShowing] = useState(0);
  const showings = useRef(0);
  const pane: ComputerPane | null = (viewer && computer?.panes[viewer]) || null;
  const send = useCallback(
    (command: Parameters<ClawtrateBridge["send"]>[0]) => void bridge.send(command).catch(() => {}),
    [bridge],
  );

  // The pane is this viewer's while the tab is in front of the person; leaving ends the view.
  const online = connection.status === "connected";
  useEffect(() => {
    if (!shown || !online) return;
    let gone = false;
    const number = ++showings.current;
    bridge
      .invoke({ type: "computerShow", key: taskKey })
      .then((answer) => {
        if (gone) return;
        setViewer(answer.viewer);
        setShowing(number);
      })
      .catch(() => {});
    return () => {
      gone = true;
      void bridge.send({ type: "computerLeave" }).catch(() => {});
    };
  }, [bridge, shown, online, taskKey]);

  const use = browserUse(transcript);
  const steps = transcript?.runs.reduce((sum, run) => sum + run.steps.length, 0) ?? 0;
  // A browser call's end can open or close a tab: the list is read again.
  const browserEnds = useMemo(
    () =>
      transcript?.runs
        .flatMap((run) => run.steps)
        .filter(
          (step) =>
            step.toolName === "browser" && step.status !== "running" && step.status !== "waiting",
        ).length ?? 0,
    [transcript],
  );
  useEffect(() => {
    if (pane && browserEnds > 0) send({ type: "computerTabs" });
    // Only a new browser result asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browserEnds]);

  // "Show live when I open Computer", kept per bot on this device.
  const [showLive, setShowLive] = useState(() => readPreference(`computerLive.${bot.id}`) === "1");
  const [noteSeen, setNoteSeen] = useState(() => readPreference(`computerNote.${bot.id}`) === "1");
  const autoStarted = useRef(false);
  useEffect(() => {
    autoStarted.current = false;
  }, [viewer, taskKey, shown]);
  useEffect(() => {
    // Only while the tab is in front of the person and its pane is about this task: leaving
    // clears the pane's view, and that never starts watching again.
    if (!pane || !shown || pane.key !== taskKey || !showLive || autoStarted.current) return;
    if (pane.availability !== "ready" || !pane.shown || pane.view || !use.used) return;
    autoStarted.current = true;
    send({ type: "computerWatch" });
  }, [pane, shown, taskKey, showLive, send, use.used]);

  const [fullFor, setFullFor] = useState<number | null>(null);
  const full = shown && fullFor === showing;
  const setFull = (open: boolean) => setFullFor(open ? showing : null);
  const openRef = useRef<HTMLButtonElement | null>(null);
  const control = pane?.control;
  // A read-only connection never opens the full view, whatever it is asked to show.
  // A lookup that failed while a view is open leaves the view, and the full view, as they are.
  const fullShown =
    full &&
    interactive &&
    pane !== null &&
    (pane.availability === "ready" ||
      (pane.availability === "error" && pane.view !== null && pane.view.status !== "ended"));

  const question: QuestionCard | null =
    transcript?.questions.find((each) => each.status === "pending") ?? null;
  const { canvases: frames, drawn } = useFrames(bridge, pane?.view ?? null);
  // "Live" only while a usable frame was drawn recently; the words change by themselves.
  const now = useNow(pane?.view?.status === "live");
  const picture = pictureAge(drawn, now);

  // After a release that was to answer in the chat: the full view closes and focus goes to the card.
  // The question it was offered for, kept from the click: a card rendered since is not it.
  const answerInChat = useRef<{ questionId: string | undefined } | null>(null);
  // Leaving Computer retires it: a confirmation after the person left moves nothing.
  useEffect(() => {
    if (!shown) answerInChat.current = null;
  }, [shown]);
  useEffect(() => {
    if (!control) return;
    const asked = answerInChat.current;
    // Only its own hand-back, confirmed, opens the question. Try again from a refusal is the same
    // hand-back; anything else (Check finding control held, an end, a drop) retires it, so a
    // later, separate hand-back never closes the full view or moves focus.
    if (asked && control.status === "none" && control.released) {
      answerInChat.current = null;
      setFullFor(null);
      props.onShowQuestion(asked.questionId);
    } else if (asked && control.status !== "releasing" && control.status !== "unconfirmed")
      answerInChat.current = null;
    if (control.status === "granted")
      announce(`You have control of ${name}'s browser. ${words.pausedLine(name)}`);
    if (control.status === "none" && control.released) announce(`Control given back to ${name}`);
    // Announce each change of control once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [control?.status]);
  const released = control?.released === true;

  const take = () => {
    if (!interactive) return;
    setFull(true);
    send({ type: "computerTake" });
  };
  const watch = () => {
    if (!noteSeen) {
      writePreference(`computerNote.${bot.id}`, "1");
      setNoteSeen(true);
    }
    send({ type: "computerWatch" });
  };

  // Control kept on another bot's browser names that browser, not this task's bot.
  const heldName =
    (control?.botId && props.bots?.find((each) => each.id === control.botId)?.name) || name;
  const held = heldLine(heldName, pane, full);
  // What "Stop <Bot> in this task" did, read from the runs it named: Stopped only from their end.
  const stopped = stopProgress(pane?.stop ?? null, transcript?.runs ?? []);
  const status = control?.status ?? "none";
  // Take control is offered only while the shown tab can be asked for: no request or control
  // of someone else's on it, and nothing of this viewer's under way.
  const shownLease = pane?.tabs.find((each) => each.targetId === pane.shown)?.lease ?? null;
  const canAsk =
    !(shownLease && shownLease.holder !== "this-viewer") &&
    ["none", "ended", "busy", "unsettled"].includes(status);
  const banner =
    question &&
    pane?.key === taskKey &&
    pane?.availability === "ready" &&
    pane.tabs.length > 0 &&
    interactive &&
    connection.canAnswer &&
    !["sending", "stopping", "stopped"].includes(stopped.kind) &&
    !["maybe-held", "checking", "unverified", "releasing", "unconfirmed"].includes(status) ? (
      <div
        className="computer-banner"
        role="region"
        aria-label={words.waitingBanner(name, released)}
        data-testid="computer-banner"
      >
        {glyph("waiting")}
        <div>
          <strong>{words.waitingBanner(name, released)}</strong>
          <p>{question.questions[0]?.question ?? question.questions[0]?.header}</p>
          <div className="computer-banner-actions">
            {canAsk && (
              <button
                type="button"
                className="button"
                data-size="sm"
                data-variant="primary"
                onClick={take}
              >
                <HandIcon />
                Take control
              </button>
            )}
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => props.onShowQuestion(question.id)}
            >
              Show the question
            </button>
          </div>
        </div>
      </div>
    ) : null;

  // Three refusals in a row for the same known cause; Stop only while a run of the task goes on.
  const running = (transcript?.runs ?? []).some(
    (run) => run.state === "running" || run.state === "waiting",
  );
  const stuck =
    pane && control && control.busyCount >= 3 && interactive ? (
      <StuckLine
        name={name}
        progress={stopped}
        canStop={running}
        onStop={() => send({ type: "computerStopTask" })}
      />
    ) : null;

  // Without the computer plugin watching can't be offered: the tab shows what the gateway reports.
  const noPlugin = withoutPlugin(computer);
  // "Nothing to show yet" only when nothing at all is shown, the machine's facts included.
  const [machineEmpty, setMachineEmpty] = useState(true);
  const actionCount = useMemo(
    () => (transcript ? recentActions(transcript, () => "").length : 0),
    // Steps change with every event; their count and the transcript are enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transcript, steps],
  );

  return (
    <div className="computer" data-testid="computer">
      {held}
      {banner}
      {stuck}
      {noPlugin ? (
        <NoPluginScreen
          name={name}
          transcript={transcript}
          nothing={actionCount === 0 && machineEmpty}
        />
      ) : (
        <section className="work-section computer-section" aria-labelledby="computer-screen">
          <h3 id="computer-screen">Screen</h3>
          <ScreenSection
            name={name}
            pane={pane}
            computer={computer}
            used={use.used}
            interactive={interactive}
            online={online}
            frames={frames}
            picture={picture}
            noteSeen={noteSeen}
            showLive={showLive}
            full={fullShown}
            onOpenButton={(element) => {
              openRef.current = element;
            }}
            onNoteSeen={() => {
              writePreference(`computerNote.${bot.id}`, "1");
              setNoteSeen(true);
            }}
            onShowLive={(on) => {
              writePreference(`computerLive.${bot.id}`, on ? "1" : null);
              setShowLive(on);
            }}
            onWatch={watch}
            onStop={() => send({ type: "computerStopWatching" })}
            onOpen={() => setFull(true)}
            onChoose={(targetId) => send({ type: "computerChoose", targetId })}
            onRelease={() => send({ type: "computerRelease", answer: null })}
            onCheck={() => send({ type: "computerCheck" })}
            onRetry={() => send({ type: "computerTabs" })}
            onRequestAccess={props.onRequestAccess}
          />
        </section>
      )}
      <MachineSection
        bridge={bridge}
        name={name}
        taskKey={taskKey}
        transcript={transcript}
        withoutPlugin={noPlugin}
        // Read only while the tab is in front of the person: nothing is asked of the gateway
        // for a tab no one is looking at.
        online={online && shown}
        connected={online}
        connectedAt={connection.connectedAt}
        onOpenMachines={props.onOpenMachines}
        browser={
          pane?.availability === "ready" ? `The gateway's machine, in ${name}'s own browser` : null
        }
        onEmpty={setMachineEmpty}
      />
      <RecentSections transcript={transcript} steps={steps} onShowInChat={props.onShowInChat} />
      {fullShown && pane && (
        <ScreenView
          bot={bot}
          pane={pane}
          question={question}
          canAnswer={connection.canAnswer}
          frames={frames}
          age={picture}
          onClose={() => {
            setFull(false);
            requestAnimationFrame(() =>
              (openRef.current?.isConnected
                ? openRef.current
                : document.getElementById("work-tab-computer")
              )?.focus(),
            );
          }}
          onTake={take}
          onWatch={watch}
          onCancel={() => send({ type: "computerCancelTake" })}
          onRelease={(answer) => send({ type: "computerRelease", answer })}
          onAnswerInChat={() => {
            answerInChat.current = { questionId: question?.id };
            send({ type: "computerRelease", answer: null });
          }}
          onCheck={() => send({ type: "computerCheck" })}
          onChoose={(targetId) => send({ type: "computerChoose", targetId })}
          onShowQuestion={() => {
            setFull(false);
            props.onShowQuestion(question?.id);
          }}
          onInput={(input) =>
            bridge.invoke({ type: "computerInput", input }).then(
              (answer) => answer.sent,
              () => false,
            )
          }
        />
      )}
    </div>
  );
}

/** Control this device may still hold, out of sight, or after a drop (section 18). */
function heldLine(name: string, pane: ComputerPane | null, full: boolean): ReactNode {
  const control = pane?.control;
  if (!control || full) return null;
  const bot = name;
  if (control.outOfSight && (control.status === "releasing" || control.status === "unconfirmed"))
    return (
      <p className="files-alert computer-held" role="alert" data-testid="computer-held">
        {words.outOfSightLine(bot, control.renewWithinMs)}
        <ReleaseAgain />
      </p>
    );
  if (control.status === "maybe-held")
    return (
      <p className="files-alert computer-held" role="alert" data-testid="computer-held">
        {words.droppedLine}
      </p>
    );
  if (control.status === "checking")
    return (
      <p className="files-alert computer-held" data-tone="quiet" role="status">
        {glyph("working")}
        {words.checkingLine(bot)}
      </p>
    );
  if (control.status === "ended" && !(pane.view && pane.view.status !== "ended"))
    return (
      <p className="files-alert computer-held" data-tone="quiet" role="status">
        {words.controlEndedLine(control.endCause)}
      </p>
    );
  return null;
}

function ReleaseAgain() {
  const bridge = useBridge();
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      onClick={() => void bridge.send({ type: "computerRelease", answer: null }).catch(() => {})}
    >
      Give it back
    </button>
  );
}

function StuckLine({
  name,
  progress,
  canStop,
  onStop,
}: {
  name: string;
  progress: ReturnType<typeof stopProgress>;
  /** A run of the task is in progress: only then is there something to stop. */
  canStop: boolean;
  onStop: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  // Nothing to stop: the confirmation closes, and a run started later needs it opened again.
  if (confirming && !canStop) setConfirming(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);
  const said =
    progress.kind === "sending" || progress.kind === "stopping"
      ? words.stoppingLine(name)
      : progress.kind === "stopped"
        ? words.stoppedLine(name)
        : progress.kind === "ended"
          ? words.endedBeforeStopLine(name)
          : progress.kind === "accepted"
            ? words.stopAcceptedLine(name)
            : progress.kind === "nothing"
              ? words.nothingToStopLine(name)
              : progress.kind === "unconfirmed"
                ? words.stopUnconfirmedLine
                : null;
  if (said)
    return (
      <p
        className="files-alert"
        data-tone="quiet"
        role="status"
        data-testid="computer-stopped"
        data-stop={progress.kind}
      >
        {progress.kind === "sending" || progress.kind === "stopping" ? glyph("working") : null}
        {said}
      </p>
    );
  return (
    <>
      <p className="files-alert" role="alert" data-testid="computer-stuck">
        {progress.kind === "refused" && <>{words.stopRefusedLine(name, progress.error)} </>}
        {words.stuckLine(name)}
        {canStop && (
          <button
            ref={openerRef}
            type="button"
            className="button"
            data-size="sm"
            onClick={() => setConfirming(true)}
          >
            Stop {name} in this task
          </button>
        )}
      </p>
      {confirming && (
        <div
          className="menu stop-confirm"
          role="alertdialog"
          aria-label={`Stop ${name} in this task?`}
        >
          <p>
            <strong>Stop {name}'s runs in this task?</strong> Steps already done stay done. The
            request affects only this task.
          </p>
          <div className="stop-actions">
            <button
              ref={cancelRef}
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                setConfirming(false);
                openerRef.current?.focus();
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-tone="danger"
              onClick={() => {
                setConfirming(false);
                onStop();
              }}
            >
              Stop
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// Without the computer plugin ---------------------------------------------------------------

/** One plain statement of what is wrong, the gateway's reason behind an "i", and what to do. */
function Failure({
  id,
  testId,
  line,
  detail,
  children,
}: {
  id: string;
  testId: string;
  line: string;
  /** The gateway's reason, scrubbed (`reasonDetail`); null shows no "i". */
  detail: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="computer-failure" data-testid={testId}>
      <p className="files-alert" role="alert">
        <span>
          {line}
          {detail && (
            <>
              {" "}
              <InfoTip id={`${id}-why`} about="the gateway's reason" />
            </>
          )}
        </span>
        {children}
      </p>
      {detail && <InfoCard id={`${id}-why`}>{detail}</InfoCard>}
    </div>
  );
}

/**
 * Where watching can't be offered, the screen isn't offered: only that the browser couldn't be
 * used, when the task's newest browser call failed, or that there is nothing yet.
 */
function NoPluginScreen({
  name,
  transcript,
  nothing,
}: {
  name: string;
  transcript: Transcript | undefined;
  /** The task has no browser or command action. */
  nothing: boolean;
}) {
  const failure = browserFailure(transcript, browserReason);
  if (failure)
    return (
      <Failure
        id="computer-browser"
        testId="computer-browser-failed"
        line={words.browserFailedLine(name)}
        detail={words.reasonDetail(failure.reason)}
      />
    );
  if (nothing)
    return (
      <div data-testid="computer-nothing">
        <Empty icon={<ScreenIcon />} title={words.nothingTitle}>
          <p>{words.nothingBody(name)}</p>
        </Empty>
      </div>
    );
  return null;
}

// The screen section ---------------------------------------------------------------------------

type ScreenProps = {
  name: string;
  pane: ComputerPane | null;
  computer: ComputerState | undefined;
  used: boolean;
  interactive: boolean;
  online: boolean;
  frames: FrameCanvases;
  picture: Picture;
  noteSeen: boolean;
  showLive: boolean;
  full: boolean;
  onOpenButton: (element: HTMLButtonElement | null) => void;
  onNoteSeen: () => void;
  onShowLive: (on: boolean) => void;
  onWatch: () => void;
  onStop: () => void;
  onOpen: () => void;
  onChoose: (targetId: string) => void;
  onRelease: () => void;
  onCheck: () => void;
  onRetry: () => void;
  /** Absent on a host pinned to the read tier: it never asks for more access. */
  onRequestAccess: (() => void) | null;
};

function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="work-empty computer-empty">
      <span className="empty-mark">{icon}</span>
      <h4>{title}</h4>
      {children}
    </div>
  );
}

/** Someone holds the bot's browser: every reader sees the gateway's control events. */
function elsewhereOf(
  name: string,
  pane: ComputerPane | null,
  computer: ComputerState | undefined,
  botId: string | null,
): string | null {
  const tab = pane?.tabs.find((each) => each.targetId === pane.shown);
  if (tab?.lease) {
    // A take still draining is not control: nobody holds it yet.
    const taking = tab.lease.state === "draining";
    if (tab.lease.holder === "elsewhere")
      return taking ? words.takingElsewhereLine(name) : words.elsewhereLine(name);
    if (tab.lease.holder === "this-device")
      return taking ? words.takingOtherWindowLine(name) : words.otherWindowLine(name);
    return null;
  }
  if (pane?.availability === "ready") return null;
  const record = computer?.control.find(
    (each) => each.agentId === botId && (each.state === "granted" || each.state === "draining"),
  );
  return record
    ? record.state === "draining"
      ? words.takingElsewhereLine(name)
      : words.elsewhereLine(name)
    : null;
}

function ScreenSection(props: ScreenProps) {
  const { name, pane, computer, used } = props;
  const botId = pane?.botId ?? null;
  if (pane?.availability === "not-configured")
    return (
      <div data-testid="computer-unconfigured">
        <Empty icon={<ScreenIcon />} title={words.unconfiguredTitle(name)}>
          <p>{words.unconfiguredBody(name)}</p>
        </Empty>
        <p className="computer-shared">{words.unconfiguredShared(name)}</p>
      </div>
    );
  if (!used)
    return (
      <div data-testid="computer-unused">
        <Empty icon={<ScreenIcon />} title={words.unusedTitle}>
          <p>{words.unusedBody(name)}</p>
        </Empty>
      </div>
    );
  if (pane?.availability === "not-allowed")
    return (
      <div data-testid="computer-not-allowed">
        <Empty icon={<ScreenIcon />} title={words.notAllowedTitle(name)}>
          <p>{words.notAllowedBody}</p>
        </Empty>
      </div>
    );
  if (!props.interactive || pane?.availability === "read-only") {
    const elsewhere = elsewhereOf(name, pane, computer, botId);
    return (
      <div data-testid="computer-readonly">
        <div className="screen computer-dark" data-state="blocked">
          <div className="screen-blank">
            <EyeIcon />
            <p>{words.readOnlyLine}</p>
            {props.onRequestAccess && (
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={props.onRequestAccess}
              >
                Request access
              </button>
            )}
          </div>
        </div>
        {elsewhere && (
          <p className="screen-caption" role="status">
            {elsewhere}
          </p>
        )}
      </div>
    );
  }
  const readError =
    pane?.availability === "error" ? (
      <p className="files-alert" role="alert" data-testid="computer-ask-failed">
        {words.askFailedLine(name)} {pane.error}
        <button type="button" className="button" data-size="sm" onClick={props.onRetry}>
          Try again
        </button>
      </p>
    ) : null;
  const unknownTabs =
    pane?.browser === "unknown" ? (
      <p className="files-alert" role="alert" data-testid="computer-tabs-unknown">
        {words.tabsUnknownLine(name)}
        <button type="button" className="button" data-size="sm" onClick={props.onRetry}>
          Retry
        </button>
      </p>
    ) : null;
  // An open view keeps its picture and its controls when a tab lookup fails.
  if (pane?.view && pane.view.status !== "ended")
    return (
      <>
        {readError ?? unknownTabs}
        <Tile {...props} pane={pane} />
      </>
    );
  if (readError) return readError;
  // Offline before any pane: nothing is being read, so nothing says it is.
  if (!pane && !props.online)
    return (
      <p className="files-alert" data-tone="quiet" role="status" data-testid="computer-offline">
        Not connected to the gateway.
      </p>
    );
  if (!pane || pane.availability === "unknown" || pane.availability === "checking")
    return (
      <div className="screen computer-dark" data-state="checking" aria-busy="true">
        <div className="screen-blank">{glyph("working")}</div>
      </div>
    );
  if (pane.tabs.length === 0 && unknownTabs) return unknownTabs;
  if (pane.tabs.length === 0)
    return (
      <div className="screen computer-dark" data-state="closed" data-testid="computer-no-tabs">
        <div className="screen-blank">
          <ScreenIcon />
          <p>{words.noTabsLine(name)}</p>
        </div>
      </div>
    );
  return <Tile {...props} pane={pane} />;
}

function Tile({
  name,
  pane,
  frames,
  picture,
  computer,
  full,
  noteSeen,
  showLive,
  onOpenButton,
  onOpen,
  onStop,
  onWatch,
  onNoteSeen,
  onRelease,
  onCheck,
  onChoose,
  onShowLive,
}: ScreenProps & { pane: ComputerPane }) {
  const view = pane.view;
  // An open view keeps its picture when no listed tab matches it: its own title and address.
  const tab = pane.tabs.find((each) => each.targetId === pane.shown) ?? pane.tabs[0];
  const title = view?.title || tab?.title || "";
  const url = view?.url || tab?.url || "";
  const control = pane.control;
  const elsewhere = elsewhereOf(name, pane, computer, pane.botId);
  const showOn = useCallback(
    (canvas: HTMLCanvasElement | null) => (canvas ? frames.attach(canvas) : undefined),
    [frames],
  );

  let tile: ReactNode;
  if (view && view.status === "live") {
    tile = (
      <div
        className="screen computer-dark"
        data-state="live"
        data-picture={picture.kind}
        data-testid="computer-tile"
      >
        {/* The picture alone is the image: its buttons stay buttons for assistive technology. */}
        <canvas
          ref={showOn}
          className="screen-canvas"
          data-frame={view.frame}
          role="img"
          aria-label={`${name}'s browser, ${pictureWords(picture).toLowerCase()}: ${title}`}
        />
        <span className="screen-live" data-picture={picture.kind}>
          {pictureWords(picture)}
        </span>
        {!full && (
          <span className="screen-actions">
            <button
              ref={onOpenButton}
              type="button"
              className="icon-button"
              aria-label={`Open ${name}'s browser full window`}
              title="Open"
              onClick={onOpen}
            >
              <ExpandIcon />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Stop watching"
              title="Stop watching"
              onClick={onStop}
            >
              <EyeOffIcon />
            </button>
          </span>
        )}
      </div>
    );
  } else if (view && view.status === "connecting") {
    tile = (
      <div
        className="screen computer-dark"
        data-state="connecting"
        aria-busy="true"
        data-testid="computer-tile"
      >
        <div className="screen-blank">
          {glyph("working")}
          <p>{words.connectingLine(name)}</p>
        </div>
      </div>
    );
  } else if (view && view.status === "ended") {
    tile = (
      <div className="screen computer-dark" data-state="ended" data-testid="computer-tile">
        <div className="screen-blank">
          <p role="status">{words.viewEndLine(name, view.end ?? "gateway-ended", view.error)}</p>
          <button type="button" className="screen-watch" onClick={onWatch}>
            <EyeIcon />
            Watch again
          </button>
        </div>
      </div>
    );
  } else {
    tile = (
      <div className="screen computer-dark" data-state="idle" data-testid="computer-tile">
        <div className="screen-blank">
          <ScreenIcon />
          <button
            type="button"
            className="screen-watch"
            aria-label={`Watch ${name}'s browser`}
            onClick={onWatch}
          >
            <EyeIcon />
            Watch
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      {!noteSeen && !view && (
        <p className="files-alert" data-tone="quiet" role="note" data-testid="computer-first-watch">
          {words.firstWatchLine(name)}
          <button type="button" className="button" data-size="sm" onClick={onNoteSeen}>
            Got it
          </button>
        </p>
      )}
      {tile}
      <p className="screen-caption" data-testid="computer-caption">
        {words.captionLine(name)}
        <br />
        <span>
          {title || "Untitled"}
          {url ? ` · ${domainOf(url)}` : ""}
        </span>
      </p>
      {control.status === "granted" && !full && (
        <p className="screen-caption" data-testid="computer-tile-control">
          <strong>You have control.</strong>{" "}
          <span className="control-paused">{words.pausedLine(name)}</span>{" "}
          <button type="button" className="link-button" onClick={onRelease}>
            Give back control
          </button>
        </p>
      )}
      {control.status === "unverified" && !full && (
        <p className="screen-caption" role="alert" data-testid="computer-tile-control">
          {words.unverifiedLine(name)}{" "}
          <button type="button" className="link-button" onClick={onCheck}>
            Check
          </button>
        </p>
      )}
      {elsewhere && control.status !== "granted" && control.status !== "unverified" && (
        <p className="screen-caption" role="status" data-testid="computer-elsewhere">
          {elsewhere}
        </p>
      )}
      {pane.tabs.length > 1 && (
        <ul className="screen-tabs" aria-label={`${name}'s tabs`}>
          {pane.tabs.map((each) => (
            <li key={each.targetId}>
              <button
                type="button"
                className="screen-tab"
                aria-current={each.targetId === pane.shown}
                onClick={() => onChoose(each.targetId)}
              >
                <span>{each.title || "Untitled"}</span>
                <span>{domainOf(each.url)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="screen-auto">
        <input
          type="checkbox"
          checked={showLive}
          onChange={(event) => onShowLive(event.target.checked)}
        />{" "}
        Show live when I open Computer
      </label>
    </>
  );
}

// The machine ------------------------------------------------------------------------------------

const GB = 1024 ** 3;
const size = (bytes: number) =>
  bytes >= 1024 * GB
    ? `${Math.round((bytes / (1024 * GB)) * 10) / 10} TB`
    : `${Math.round((bytes / GB) * 10) / 10} GB`;
const ago = (at: number, now: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 90 ? `${s} s ago` : clockTime(at);
};

function MachineSection({
  bridge,
  name,
  taskKey,
  transcript,
  withoutPlugin: noPlugin,
  online,
  connected,
  connectedAt,
  onOpenMachines,
  browser,
  onEmpty,
}: {
  bridge: ClawtrateBridge;
  name: string;
  taskKey: string;
  transcript: Transcript | undefined;
  /** The gateway has no computer plugin: rows with nothing to report are left out. */
  withoutPlugin: boolean;
  /** Read only while shown and connected. */
  online: boolean;
  /** The gateway connection is up: after a drop the facts are the last read, at their time. */
  connected: boolean;
  connectedAt: number | null;
  onOpenMachines?: (() => void) | undefined;
  browser: string | null;
  /** Whether the section shows nothing: "Nothing to show yet" needs that. */
  onEmpty?: ((empty: boolean) => void) | undefined;
}) {
  const target = transcript ? approvalTarget(transcript) : null;
  const ran = transcript ? commandsRanOn(transcript) : null;
  const named = [target?.nodeId, ran?.nodeId].filter((each): each is string => !!each);
  // Kept by a key the memo can compare: one id a line, as an id may hold a comma but no line break.
  const namedKey = named.join("\n");
  const [facts, setFacts] = useState<MachineFacts | null>(null);
  const [lastGood, setLastGood] = useState<Record<string, { record: NodeRecord; at: number }>>({});
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<number | null>(null);
  const [readStatus, setReadStatus] = useState<"waiting" | "current" | "failed">("waiting");
  const ask = useCallback(
    (probe: boolean) =>
      bridge.invoke({
        type: "readMachine",
        key: taskKey,
        nodes: namedKey ? namedKey.split("\n") : [],
        probe,
      }),
    [bridge, taskKey, namedKey],
  );
  // What "Prepare it again" found, and whether one is out. Reads are numbered as they start: a
  // kept failure is ended only by a read begun after the prepare answered. The failure is kept
  // while the tab lives, since the gateway gives its reason only to the prepare; each showing of
  // the tab has its number, and a failure from an earlier showing offers Prepare it again.
  const [tried, setTried] = useState<PrepareTried | null>(null);
  const [triedIn, setTriedIn] = useState(0);
  const [showing, setShowing] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const preparingNow = useRef(false);
  const started = useRef(0);
  const triedAt = useRef(0);
  const shownFor = useRef(0);
  // Leaving the tab (or the connection) ends a prepare still out; a failure it found stays, and
  // opened again, the tab offers Prepare it again beside it.
  useEffect(() => {
    if (!online) return;
    return () => {
      shownFor.current += 1;
      preparingNow.current = false;
      setPreparing(false);
      setShowing(shownFor.current);
    };
  }, [online]);
  const keep = useCallback((answer: MachineFacts, seq: number) => {
    setTried((before) => afterRead(before, answer.desktop, seq > triedAt.current));
    setFacts(answer);
    setReadStatus("current");
    // Only the nodes named now: a node no longer named leaves with its last record.
    setLastGood((before) => {
      const next: typeof before = {};
      for (const [id, record] of Object.entries(answer.nodes)) {
        if (typeof record === "object") next[id] = { record, at: answer.readAt };
        else if (before[id]) next[id] = before[id];
      }
      return next;
    });
  }, []);
  // Only the newest read's answer or failure is kept, by either path (`machine-reads.ts`). A
  // failed read keeps what was shown, as the last read: never "not connected".
  const [reader] = useState(() =>
    machineReader<{ answer: MachineFacts; seq: number }>({
      keep: ({ answer, seq }, manual) => {
        keep(answer, seq);
        if (manual) setChecked(answer.readAt);
      },
      fail: () => setReadStatus("failed"),
      checking: setChecking,
    }),
  );
  // A read asks for the nodes named now: the refresh after a prepare too, though the prepare began
  // when other nodes were named.
  const askNow = useRef(ask);
  useLayoutEffect(() => {
    askNow.current = ask;
  }, [ask]);
  const readNumbered = () => {
    const seq = ++started.current;
    return askNow.current(false).then((answer) => ({ answer, seq }));
  };
  // "Check again": the same read, and when it was made.
  const read = (manual: boolean) => {
    if (!online) return;
    reader.read(readNumbered, manual);
  };
  // "Prepare it again": its own request, one at a time, whose own answer is what it found,
  // whatever else is read while it is out. A refused or failed request is a failed prepare.
  const prepare = () => {
    if (!online || preparingNow.current) return;
    preparingNow.current = true;
    setPreparing(true);
    const shown = shownFor.current;
    const seq = ++started.current;
    const found = (result: PrepareTried | null, answer: MachineFacts | null) => {
      if (shown !== shownFor.current) return;
      triedAt.current = started.current;
      setTried(result);
      setTriedIn(shown);
      preparingNow.current = false;
      setPreparing(false);
      // Its facts are the newest when nothing was asked since. A read begun while it was out may
      // have found the desktop as it was before: a fresh read, begun now, says how it is.
      if (answer && seq === started.current)
        reader.read(() => Promise.resolve({ answer, seq }), false);
      else if (answer) reader.read(readNumbered, false);
    };
    ask(true).then(
      (answer) => found(prepareResult(answer.desktop), answer),
      (error: unknown) => found({ reason: error instanceof Error ? error.message : null }, null),
    );
  };
  useEffect(() => {
    if (!online) return;
    reader.read(readNumbered, false);
    // The nodes, the task or the connection changed: what is still out is no longer asked for.
    return () => {
      reader.invalidate();
      setReadStatus("waiting");
    };
    // `readNumbered` asks with the newest `ask`, which is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, online, reader, connectedAt]);
  // Times are read against when the facts were read.
  const now = facts?.readAt ?? 0;
  // After a failed read or a dropped connection, what is shown is the last read, at its time.
  const failed = readStatus === "failed";
  const stale = facts !== null && (!connected || readStatus !== "current");
  const setting = facts?.setting;
  // As "Where it runs" says it: unset and auto are not resolved, and never the gateway's machine.
  const settingWords = setting ? `Commands: ${hostWords(setting)}` : null;
  const unresolved = setting ? setting.host === null || setting.host === "auto" : false;
  const nodeIds = [
    ...new Set([...named, ...(setting?.nodeSelector ? [setting.nodeSelector] : [])]),
  ];
  const rows = machineRows({
    withoutPlugin: noPlugin,
    target,
    setting: setting ?? null,
    browser,
  });
  const desktop = desktopLine(facts?.desktop ?? null, tried, tried !== null && triedIn !== showing);
  // Without the plugin, a machine with nothing to report is no section at all; a read that failed
  // is something to report.
  const empty =
    noPlugin &&
    !rows.target &&
    !ran &&
    !rows.setting &&
    !rows.browser &&
    !nodeIds.length &&
    !desktop &&
    !(failed && connected);
  useLayoutEffect(() => onEmpty?.(empty), [empty, onEmpty]);
  if (empty) return null;
  return (
    <section className="work-section computer-section" aria-labelledby="computer-machine">
      <h3 id="computer-machine">Machine</h3>
      <div data-testid="computer-machine">
        {stale && (
          <p
            className="files-alert"
            data-tone="quiet"
            role="status"
            data-testid="computer-machine-stale"
          >
            {!connected
              ? "Not connected to the gateway."
              : failed
                ? "Couldn't read this again."
                : "Reading again."}{" "}
            As read at {clockTime(facts.readAt)}.
            {connected && failed && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={checking}
                onClick={() => read(true)}
              >
                {checking ? "Checking…" : "Check again"}
              </button>
            )}
          </p>
        )}
        {failed && facts === null && connected && (
          <p className="files-alert" role="alert" data-testid="computer-machine-failed">
            Couldn't read this.
            <button type="button" className="button" data-size="sm" onClick={() => read(true)}>
              {checking ? "Checking…" : "Check again"}
            </button>
          </p>
        )}
        {nodeIds.map((id) => {
          const got = facts?.nodes[id];
          if (stale || typeof got !== "object" || got.connected) return null;
          // Above the machine: the node is not connected, and the one thing to do about it.
          return (
            <p key={id} className="files-alert" role="alert" data-testid="computer-node-offline">
              {id} isn't connected to the gateway. Nodes reconnect by themselves when they can;
              check that it's on and online.
              <button type="button" className="button" data-size="sm" onClick={() => read(true)}>
                {checking ? "Checking…" : "Check again"}
              </button>
              {checked && <span className="machine-sub">Checked {clockTime(checked)}</span>}
            </p>
          );
        })}
        {(rows.target || ran || rows.setting || rows.browser) && (
          <dl className="facts">
            {rows.target && (
              <div>
                <dt>Command approval target</dt>
                <dd>
                  {target ? (
                    <>
                      {words.approvalTargetLine(target.host, target.nodeId)}
                      <span className="machine-sub">
                        Requested {target.requestedAt ? clockTime(target.requestedAt) : "earlier"} ·{" "}
                        {target.status === "pending" ? "waiting for you" : target.status}
                      </span>
                    </>
                  ) : (
                    "Not reported in this task."
                  )}
                </dd>
              </div>
            )}
            {ran && (
              <div>
                <dt>Commands ran on</dt>
                <dd>
                  {ran.nodeId}
                  <span className="machine-sub">
                    By the command at {ran.at ? clockTime(ran.at) : "an earlier time"}, from its
                    result
                  </span>
                </dd>
              </div>
            )}
            {settingWords && rows.setting && (
              <div>
                <dt>Set for {name}</dt>
                <dd className="machine-setting">
                  {settingWords}
                  <span className="machine-sub">
                    {unresolved
                      ? `Not resolved: the gateway chooses where each of ${name}'s commands runs. Where one ran is only in its own result.`
                      : `A setting for ${name}. A task can run somewhere else.`}
                  </span>
                </dd>
              </div>
            )}
            {rows.browser && (
              <div>
                <dt>Browser</dt>
                <dd>{browser ?? "Not reported."}</dd>
              </div>
            )}
          </dl>
        )}
        {desktop && (
          <Failure
            id={`computer-desktop-${desktop.kind}`}
            testId={
              desktop.kind === "prepare-failed" ? "computer-prepare-failed" : "computer-desktop"
            }
            line={
              desktop.kind === "prepare-failed"
                ? words.prepareFailedLine
                : "The gateway's desktop isn't available."
            }
            detail={desktop.detail}
          >
            {(desktop.kind === "unavailable" || desktop.again) && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={preparing}
                onClick={prepare}
              >
                {preparing ? "Preparing…" : "Prepare it again"}
              </button>
            )}
          </Failure>
        )}
        {nodeIds.map((id) => {
          const got = facts?.nodes[id];
          const record = typeof got === "object" ? got : null;
          const unknown = got === "unknown";
          const last = lastGood[id];
          const stats = record?.stats;
          const statsAt = stats?.updatedAtMs ?? null;
          return (
            <div key={id} data-testid="computer-node">
              <p className="machine-name">
                <MachineIcon />
                {record?.name ?? id}
              </p>
              <dl className="facts">
                <div>
                  <dt>State</dt>
                  <dd className="machine-state">
                    {stale && record ? (
                      <>
                        {glyph("queued")}
                        {record.connected ? "Connected" : "Not connected"} when last read,{" "}
                        {clockTime(now)}
                      </>
                    ) : unknown || !got ? (
                      <>
                        {glyph("queued")}Unknown
                        {last && (
                          <span className="machine-sub">
                            {last.record.connected ? "Connected" : "Not connected"} when last read,{" "}
                            {clockTime(last.at)}
                          </span>
                        )}
                      </>
                    ) : got === "not-listed" ? (
                      <>{glyph("queued")}Not listed by the gateway</>
                    ) : record!.connected ? (
                      <>{glyph("done")}Connected</>
                    ) : (
                      <>{glyph("failed")}Not connected</>
                    )}
                  </dd>
                </div>
                {record?.lastSeenAtMs != null && (
                  <div>
                    <dt>Last seen</dt>
                    <dd>
                      {ago(record.lastSeenAtMs, now)}
                      {record.lastSeenReason ? `, ${record.lastSeenReason}` : ""}
                    </dd>
                  </div>
                )}
                {stats && stats.cpuCount !== null && stats.loadAverage !== null && (
                  <div>
                    <dt>Load</dt>
                    <dd>
                      {stats.cpuCount} cores, {stats.loadAverage.toFixed(1)} average
                    </dd>
                  </div>
                )}
                {stats && stats.memoryFreeBytes !== null && stats.memoryTotalBytes !== null && (
                  <div>
                    <dt>Memory</dt>
                    <dd>
                      {size(stats.memoryFreeBytes)} of {size(stats.memoryTotalBytes)} free
                    </dd>
                  </div>
                )}
                {stats && stats.diskAvailableBytes !== null && stats.diskTotalBytes !== null && (
                  <div>
                    <dt>Disk</dt>
                    <dd>
                      {size(stats.diskAvailableBytes)} of {size(stats.diskTotalBytes)} free
                    </dd>
                  </div>
                )}
              </dl>
              {record && !stats && <p className="machine-asof">{id} doesn't report its load.</p>}
              {statsAt !== null && (
                <p className="machine-asof">
                  As of {clockTime(statsAt)}
                  {now - statsAt > 180_000 ? ". The node hasn't sent newer figures." : ""}
                </p>
              )}
              {onOpenMachines && (
                <button
                  type="button"
                  className="link-button"
                  data-tone="muted"
                  aria-label={`Node settings for ${record?.name ?? id}`}
                  onClick={onOpenMachines}
                >
                  Node settings
                </button>
              )}
              <p className="machine-foot">
                {(facts?.sharedWith[id] ?? []).length > 0 && (
                  <span>
                    {facts!.sharedWith[id]!.join(" and ")}{" "}
                    {facts!.sharedWith[id]!.length > 1 ? "are" : "is"} also set to run commands
                    here.
                  </span>
                )}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Recent actions and commands -----------------------------------------------------------------

function RecentSections({
  transcript,
  steps,
  onShowInChat,
}: {
  transcript: Transcript | undefined;
  steps: number;
  onShowInChat: (stepId: string) => void;
}) {
  const [all, setAll] = useState(false);
  // Plain words unless the person chose to see commands (conversation.md, 7.11).
  const [commandsShown] = useShowCommands();
  const actions = useMemo(
    () =>
      transcript
        ? recentActions(transcript, (step, run) => {
            const line = lineOf(callFromStep(step, run), commandsShown ? {} : { quiet: true });
            return `${line.verb} ${line.object}`.trim();
          })
        : [],
    // Steps change with every event; their count and the transcript are enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transcript, steps, commandsShown],
  );
  const commands = useMemo(() => (transcript ? commandRows(transcript) : []), [transcript]);
  // Each command's step and run, for the outcome its card reads.
  const stepOf = useMemo(() => {
    const index = new Map<string, { step: Step; run: Run }>();
    for (const run of transcript?.runs ?? [])
      for (const step of run.steps) index.set(step.id, { step, run });
    return (id: string) => index.get(id);
    // Steps change with every event; their count and the transcript are enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcript, steps]);
  // Failures that read the same, in a row, are one row with how many there were.
  const rows = useMemo(() => foldFailures(actions), [actions]);
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <>
      {actions.length > 0 && (
        <section className="work-section computer-section" aria-labelledby="computer-actions">
          <h3 id="computer-actions">Recent actions</h3>
          <ul className="action-list" data-testid="computer-actions">
            {shown.map((action) => {
              const trigger =
                action.trigger?.kind === "routine"
                  ? "Routine"
                  : action.trigger?.kind === "bot"
                    ? `Message from ${action.trigger.name}`
                    : null;
              const time = action.at ? clockTime(action.at) : "";
              const times = action.count > 1 ? words.timesLine(action.count) : null;
              return (
                <li key={action.key}>
                  <button
                    type="button"
                    className="action-row"
                    aria-label={`${action.title}${times ? `, ${times}` : ""}${time ? `, ${time}` : ""}${trigger ? `, ${trigger}` : ""}. Show in chat`}
                    onClick={() => onShowInChat(action.stepId)}
                  >
                    <time>{time}</time>
                    <KindIcon icon={action.kind === "web" ? "web" : "command"} />
                    <span>
                      {action.title}
                      {times && <span className="action-count"> {times}</span>}
                    </span>
                    {action.running && glyph("working")}
                    {trigger && <em>{trigger}</em>}
                  </button>
                </li>
              );
            })}
          </ul>
          {!all && rows.length > 8 && (
            <button type="button" className="link-button" onClick={() => setAll(true)}>
              Show all {rows.length}
            </button>
          )}
        </section>
      )}
      {commands.length > 0 && (
        <section className="work-section computer-section" aria-labelledby="computer-commands">
          <h3 id="computer-commands">Commands</h3>
          <ul className="command-list" data-testid="computer-commands">
            {commands.map((row) => {
              // How each went, as the gateway established it; plain words unless commands are shown.
              const said = commandRowWords(row, stepOf(row.stepId), commandsShown);
              return (
                <li key={row.stepId} className="command-row">
                  {commandsShown ? (
                    <code>{said.label}</code>
                  ) : (
                    <span className="command-plain">{said.label}</span>
                  )}
                  <span>
                    {said.running && glyph("working")}
                    {said.state}
                  </span>
                  <button
                    type="button"
                    className="link-button"
                    data-tone="muted"
                    aria-label={said.showName}
                    onClick={() => onShowInChat(row.stepId)}
                  >
                    Show in chat
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
