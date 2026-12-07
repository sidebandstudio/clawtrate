// The Computer tab (work-pane.md, sections 15 to 19): the bot's browser,
// watched only when the person asks, taken over and handed back, where the
// task's work runs, and what it did there. The engine keeps the pane
// (`state.computer.panes[viewer]`); this draws it and sends the person's
// commands. Words come from the engine's catalogue (`computerWords`).

import {
  browserUse,
  browserFailure,
  noDesktop,
  computerWords as words,
  pictureAge,
  screenControlRefusalOf,
  stopProgress,
  type Bot,
  type ClawtrateBridge,
  type ComputerPane,
  type ComputerState,
  type ConnectionState,
  type QuestionCard,
  type Transcript,
} from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { GetHelpButton } from "../GetHelp.tsx";
import { EyeIcon, EyeOffIcon, ExpandIcon, HandIcon, ScreenIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { gatewayTitle } from "../format.ts";
import { browserReason, withoutPlugin } from "./computer-plain.ts";
import { DesktopRow } from "./DesktopRow.tsx";
import { ThisMacRow } from "./ThisMacRow.tsx";
import { pictureWords, useFrames, useNow, type FrameCanvases, type Picture } from "./frames.ts";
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
  /** A `computer` call is running on the gateway's own computer (`computerWorking`). */
  working: boolean;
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
    let retry: ReturnType<typeof setTimeout> | undefined;
    const number = ++showings.current;
    // Refused while the task is still opening in this view (after switching bots, say): asked
    // again shortly, while the tab is still in front of the person.
    const show = (tries: number) =>
      bridge
        .invoke({ type: "computerShow", key: taskKey })
        .then((answer) => {
          if (gone) return;
          setViewer(answer.viewer);
          setShowing(number);
        })
        .catch(() => {
          if (!gone && tries > 0) retry = setTimeout(() => void show(tries - 1), 250);
        });
    void show(20);
    return () => {
      gone = true;
      clearTimeout(retry);
      void bridge.send({ type: "computerLeave" }).catch(() => {});
    };
  }, [bridge, shown, online, taskKey]);

  const use = browserUse(transcript);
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

  // Shown, the tab shows the computer by itself (#1453): the view starts once for each showing,
  // watching only. Leaving the tab, the task or the window, or closing the pane, ends it; a view
  // that ended or failed is started again only by Try again.
  // A new showing of the tab, or another task, starts it again; a reconnect, which gives the tab a
  // new viewer, does not.
  const autoStarted = useRef(false);
  useEffect(() => {
    autoStarted.current = false;
  }, [taskKey, shown]);
  // Each showing of the tab has its number: Stop watching holds for this task and this showing.
  const [shownWas, setShownWas] = useState(shown);
  const [shownCount, setShownCount] = useState(0);
  if (shown !== shownWas) {
    setShownWas(shown);
    if (shown) setShownCount((count) => count + 1);
  }
  const showingKey = `${taskKey}\n${shownCount}`;
  const [stoppedIn, setStoppedIn] = useState<string | null>(null);
  const watchStopped = stoppedIn === showingKey;
  useEffect(() => {
    // Only while the tab is in front of the person and its pane is about this task: leaving
    // clears the pane's view, and that never starts watching again.
    if (!pane || !shown || !interactive || pane.key !== taskKey || autoStarted.current) return;
    if (pane.availability !== "ready" || !pane.shown || pane.view || !use.used) return;
    autoStarted.current = true;
    send({ type: "computerWatch" });
  }, [pane, shown, interactive, taskKey, send, use.used]);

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
  /** Try again, after a view ended, failed or was stopped: it starts the view once. */
  const watch = () => {
    setStoppedIn(null);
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
  // The gateway's own route only watches: Take control stays with the plugin, and only one
  // that offers it (off a development instance the plugin watches only).
  const native = pane?.route === "native";
  const takeable = !native && computer?.takeable === true;
  const canAsk =
    takeable &&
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

  // Without the computer plugin, watching is offered on the gateway's own route when its hello
  // lists it, for a task that used the browser, with a tab of its own to watch or the one
  // sentence that this device lacks the rights. Otherwise the tab shows what the gateway reports,
  // as before: a failed browser call, or nothing to show.
  const noPlugin = withoutPlugin(computer) && !nativeScreen(computer, pane, use.used);
  // The gateway's own computer, when its hello offers it: the tab's row. With it, a task that
  // never used the browser shows nothing of the browser.
  const desktop = computer?.desktop === true;
  // On the gateway's own computer, with a helper that serves this app: the bot's hands here.
  const thisMac = (computer?.thisMac.status ?? "unavailable") !== "unavailable";
  // The task's newest `computer` call was refused for want of a screen driver (#1780).
  // Hidden while This Mac has its own row here: those steps point to another app, and once This
  // Mac is awake or working the transcript's earlier refusal is stale.
  const refusal = thisMac ? null : screenControlRefusalOf(transcript);
  const refused = refusal !== null;

  return (
    <div className="computer" data-testid="computer">
      {thisMac ? (
        <ThisMacRow
          bridge={bridge}
          name={gatewayTitle(connection)}
          pane={computer!.thisMac}
          connection={connection}
        />
      ) : (
        desktop && (
          <DesktopRow
            bridge={bridge}
            name={gatewayTitle(connection)}
            desktop={pane?.desktop ?? noDesktop}
            working={props.working}
          />
        )
      )}
      {held}
      {banner}
      {stuck}
      {refusal && <NoScreenControl botId={bot.id} fromNode={refusal === "node"} />}
      {noPlugin ? (
        <NoPluginScreen name={name} transcript={transcript} />
      ) : (desktop || thisMac || refused) && !use.used ? null : (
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
            full={fullShown}
            onOpenButton={(element) => {
              openRef.current = element;
            }}
            watchStopped={watchStopped}
            onWatch={watch}
            onStop={() => {
              setStoppedIn(showingKey);
              send({ type: "computerStopWatching" });
            }}
            onOpen={() => setFull(true)}
            onChoose={(targetId) => {
              send({ type: "computerChoose", targetId });
              // Shown, the chosen tab is watched too: once, when nothing is being watched.
              if (!pane?.view || pane.view.status === "ended") watch();
            }}
            onRelease={() => send({ type: "computerRelease", answer: null })}
            onCheck={() => send({ type: "computerCheck" })}
            onRetry={() => send({ type: "computerTabs" })}
            onRequestAccess={props.onRequestAccess}
          />
        </section>
      )}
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
          onTake={takeable ? take : undefined}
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
 * The task's newest `computer` call was refused because the gateway's screen driver can't run
 * (#1780): that, with Get help on it, and the steps OpenClaw documents for turning it on.
 */
function NoScreenControl({ botId, fromNode }: { botId: string; fromNode: boolean }) {
  return (
    <section
      className="work-section computer-section"
      aria-label={words.noScreenControlLine}
      data-testid="computer-no-screen"
    >
      <p className="files-alert" role="alert">
        <span>{words.noScreenControlLine}</span>
        <GetHelpButton subject={{ botId, desktop: fromNode ? "node" : true }} quiet={false} />
      </p>
      <p className="computer-steps-lead">{words.screenControlLead}</p>
      <ol className="b-steps">
        {words.SCREEN_CONTROL_STEPS.map((step) => (
          <li key={step}>
            <p>{step}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Where watching the browser can't be offered, it isn't: one line, that the browser couldn't be
 * used when the task's newest browser call failed, and nothing otherwise.
 */
function NoPluginScreen({
  name,
  transcript,
}: {
  name: string;
  transcript: Transcript | undefined;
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
  return null;
}

/**
 * Whether the screen section stands on the gateway's own route (no plugin): the hello lists it,
 * the task used the browser, and there is a tab of the task's to watch, a view, a read under way,
 * a read that failed, or the sentence that watching needs admin.
 */
export function nativeScreen(
  computer: Pick<ComputerState, "native"> | undefined,
  pane: ComputerPane | null,
  used: boolean,
): boolean {
  if (computer?.native !== true || !used || !pane || pane.route === "plugin") return false;
  return (
    pane.availability === "unknown" ||
    pane.availability === "checking" ||
    pane.availability === "needs-admin" ||
    pane.availability === "error" ||
    pane.view !== null ||
    pane.tabs.length > 0
  );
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
  full: boolean;
  /** The person stopped watching in this showing: no view starts until Try again. */
  watchStopped: boolean;
  onOpenButton: (element: HTMLButtonElement | null) => void;
  /** Try again: the view starts once. */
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
  // The gateway's own route without admin: one sentence, and nothing asked for.
  if (pane?.availability === "needs-admin")
    return (
      <div className="screen computer-dark" data-state="blocked" data-testid="computer-needs-admin">
        <div className="screen-blank">
          <EyeIcon />
          <p>{words.needsAdminLine(name)}</p>
        </div>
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
            {props.onRequestAccess && pane?.route !== "native" && (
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
  watchStopped,
  onOpenButton,
  onOpen,
  onStop,
  onWatch,
  onRelease,
  onCheck,
  onChoose,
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
            Try again
          </button>
        </div>
      </div>
    );
  } else {
    tile = (
      <div className="screen computer-dark" data-state="idle" data-testid="computer-tile">
        <div className="screen-blank">
          {watchStopped ? (
            <>
              <p role="status">{words.noViewLine}</p>
              <button type="button" className="screen-watch" onClick={onWatch}>
                Try again
              </button>
            </>
          ) : (
            <p>{words.connectingLine(name)}</p>
          )}
        </div>
      </div>
    );
  }
  return (
    <>
      {tile}
      <p className="screen-caption" data-testid="computer-caption">
        {pane.route === "native" ? words.nativeCaptionLine : words.captionLine(name)}{" "}
        <InfoTip id="computer-live-why" about={`${name}'s browser`} />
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
      <InfoCard id="computer-live-why">
        {pane.route === "native" ? words.nativeFirstWatchLine(name) : words.firstWatchLine(name)}
      </InfoCard>
    </>
  );
}
