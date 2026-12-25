// This Mac's background engine on screen (#4124): the cover in place of a chat while the app is on
// its bots and they can't be shown, and the card that offers to connect beside the app's own engine
// (on the first-run page and in Settings › Computers). Each draws `backgroundRow`, looks once as it
// opens, and sends what it drew when a button is pressed; the host answers.

import {
  connectionEnded,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BackgroundEngineDrawn,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { useContext, useEffect, useRef, useState, type Ref } from "react";
import { Creature } from "./Avatar.tsx";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { CREW, useEnterLink, useFocusOnShow, useHeldPress } from "./OtherComputer.tsx";
import { waitingJoin } from "./join-words.ts";
import { JoinButtons, JoinWaiting } from "./JoinWait.tsx";
import { OpenSettings } from "./settings-close.ts";
import {
  BACKGROUND_WORDS as W,
  backgroundRow,
  BESIDE_ROW,
  botsOnScreen,
  isBareOffer,
  RUNNING_LABELS,
  startFailedWords,
  unfinishedWords,
  updateFailedWords,
  type BackgroundButton,
  type BackgroundRow,
  type Failed,
} from "./background-engine.ts";

/** Whether the window lists other computers, one of which may be this engine. */
const listedOf = (state: Pick<ClawtrateState, "botHomes">) => (state.botHomes?.length ?? 0) > 0;

/**
 * What this window shows while the app is on this Mac's background bots: `cover`, in place of the
 * shell's or the connection screen's, until the bots are on screen; then `bots`, the shell with
 * their chats, in every state of the engine but a connection it ended. Null for neither, and while
 * the bots shown are another computer's. `read`: this Mac's have answered.
 */
export function useBackgroundScreen(
  state: ClawtrateState,
  read: boolean,
  app: string,
): "cover" | "bots" | null {
  // Bots another computer's stand in for were on screen all the same: they are when it is left.
  const [were, setWere] = useState(false);
  const { connection, discovery, bots, botHomes } = state;
  const engine = connection.backgroundEngine;
  const here = botHomes?.find((home) => home.current);
  const elsewhere =
    connection.otherComputer?.current || (here !== undefined && here.kind !== "here");
  const covered = backgroundRow(engine, { read, listed: listedOf(state), app }) !== null;
  const ended = connectionEnded(connection);
  const are =
    engine?.app === "on" &&
    (elsewhere
      ? were && !ended
      : botsOnScreen(were, {
          ended,
          held: bots.length > 0 || Boolean(discovery.botsRead),
          live: connection.status === "connected" && Boolean(discovery.botsRead),
          covered,
        }));
  if (are !== were) setWere(are);
  if (engine?.app !== "on" || elsewhere) return null;
  return are ? "bots" : covered ? "cover" : null;
}

/** What a press sends of what it was drawn on. */
const drawnOf = (engine: BackgroundEngine): BackgroundEngineDrawn => ({
  state: engine.state,
  app: engine.app,
  ...(engine.offer !== undefined && { offer: engine.offer }),
});

/** A press the host gave no answer, in its own words. */
const FAILED: Partial<Record<BackgroundButton["send"], string>> = {
  start: startFailedWords({ kind: "not-started", why: "failed" }).words,
  update: updateFailedWords({ state: "failed" }),
};

const sameWords = (a: BackgroundRow | null, b: BackgroundRow) =>
  a !== null && a.title === b.title && a.line === b.line && a.main?.label === b.main?.label;

/** What a press ended in that the screen keeps saying, until the next press or new words. */
type Said = {
  /** The row as the state gives it, without what an answer changed in it. */
  row: BackgroundRow;
  words?: string | undefined;
  /** With the words, the way to Login Items. */
  loginItems?: true | undefined;
  again?: BackgroundButton;
  sharing?: true;
};

/**
 * The row to draw and its presses. While a press runs, the row it was pressed on stays, with its
 * button pressed, and another press does nothing. Done keeps it so while a join's restart or listing
 * follows (the bare offer), and after Connect or Open without them: with the app on these bots, until
 * the window goes away, whatever is so meanwhile; beside its own, while the words are the same.
 * Nothing flashes before it does.
 */
function usePresses(engine: BackgroundEngine | undefined, row: BackgroundRow | null) {
  const bridge = useBridge();
  const openSettings = useContext(OpenSettings);
  const running = useRef(false);
  const [held, setHeld] = useState<{
    row: BackgroundRow;
    button: BackgroundButton;
    under: boolean;
  } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const keep =
    held !== null &&
    (held.under ||
      isBareOffer(row) ||
      (!["look", "start", "update"].includes(held.button.send) &&
        (engine?.app === "on" || sameWords(row, held.row))));
  useEffect(() => {
    if (held !== null && !keep) setHeld(null);
  }, [held, keep]);
  const drawn = keep ? held.row : row;
  const saying = said !== null && drawn !== null && sameWords(drawn, said.row) ? said : null;
  // A wait for a yes, a press's too, is shown at once, in place of what was pressed.
  let shown = waitingJoin(engine?.join) ? row : drawn;
  if (shown !== null && saying?.sharing && shown.main?.send === "connect")
    shown = {
      ...shown,
      line: W.sharingOff,
      main: { send: "connect", sharing: true, label: W.turnOnSharing },
    };
  if (shown !== null && saying?.again && shown.main !== null)
    shown = { ...shown, main: { ...saying.again, label: W.tryAgain } };
  const press = (button: BackgroundButton) => {
    if (button.busy || running.current || (keep && !held.under)) return;
    if (button.send === "updates") return openSettings?.("updates");
    if (engine === undefined || drawn === null) return;
    const on = drawn;
    // What earlier answers changed in it stays, but for the words.
    const still: Said = { ...saying, row: on, words: undefined, loginItems: undefined };
    const what = drawnOf(engine);
    const command: BridgeCommand =
      button.send === "look"
        ? { type: "backgroundEngineLook" }
        : button.send === "start"
          ? { type: "backgroundEngineStart", drawn: what }
          : button.send === "update"
            ? { type: "backgroundEngineUpdate", drawn: what }
            : button.send === "connect"
              ? { type: "backgroundEngineConnect", drawn: what, sharing: button.sharing }
              : { type: "backgroundEngineWithout", drawn: what };
    running.current = true;
    setSaid(still);
    setHeld({ row: on, button, under: true });
    const settle = (answer: BackgroundEngineAnswer | null) => {
      running.current = false;
      if (answer?.kind === "done") return setHeld({ row: on, button, under: false });
      setHeld(null);
      if (answer?.kind === "not-started")
        setSaid({ ...still, ...startFailedWords(answer), again: button });
      else if (answer === null || answer.kind === "failed")
        setSaid({
          ...still,
          // Open without them stays its own button, and is never what the filled one sends.
          ...(button.send === "without"
            ? { words: W.withoutFailed }
            : { words: FAILED[button.send] ?? W.failed, again: button }),
        });
      // The host's own words for a press that did nothing.
      else if (answer.kind === "busy" || answer.kind === "refused")
        setSaid({ ...still, words: answer.message });
      else if (answer.kind === "working")
        setSaid({ ...still, words: unfinishedWords(bridge.getState()) });
      else if (answer.kind === "sending") setSaid({ ...still, words: W.sending });
      else if (answer.kind === "sharing-off") setSaid({ row: on, sharing: true });
      else setSaid(null);
    };
    bridge.invoke(command).then(settle, () => settle(null));
  };
  const pressed = (button: BackgroundButton) =>
    button.busy === true ||
    (keep && held.button.send === button.send && held.button.label === button.label);
  // Why the last one failed goes while another runs.
  const words = saying?.words ?? (keep ? null : (shown?.failed ?? null));
  const failed: Failed | null = words === null ? null : { words, loginItems: saying?.loginItems };
  return { shown, failed, press, pressed };
}

/** The way to the page of System Settings that lists what may run in the background. */
export function OpenLoginItems() {
  const bridge = useBridge();
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      onClick={() => void bridge.invoke({ type: "backgroundEngineLoginItems" }).catch(() => {})}
    >
      {W.openLoginItems}
    </button>
  );
}

/** Why a press didn't go through, under what was pressed. */
function FailedNote({ failed }: { failed: Failed | null }) {
  if (failed === null) return null;
  return (
    <div className="form-error">
      <p role="alert">{failed.words}</p>
      {failed.loginItems && <OpenLoginItems />}
    </div>
  );
}

/** Start, over a chat of these bots once they stopped: what it says of itself, and its press. */
export type StartHere = { running: boolean; failed: Failed | null; press: () => void };

/** Start for the strip over the chat; what a press ended in is said while they stay stopped. */
export function useStartHere(engine: BackgroundEngine | undefined): StartHere {
  const bridge = useBridge();
  const going = useRef(false);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  const stopped = engine?.state === "stopped";
  if (!stopped && failed !== null) setFailed(null);
  const press = () => {
    if (going.current || engine === undefined) return;
    going.current = true;
    setRunning(true);
    setFailed(null);
    const settle = (answer: BackgroundEngineAnswer | null) => {
      going.current = false;
      setRunning(false);
      if (answer?.kind === "not-started") setFailed(startFailedWords(answer));
      else if (answer?.kind === "busy" || answer?.kind === "refused")
        setFailed({ words: answer.message });
      else if (answer === null || answer.kind === "failed") setFailed({ words: FAILED.start! });
    };
    bridge
      .invoke({ type: "backgroundEngineStart", drawn: drawnOf(engine) })
      .then(settle, () => settle(null));
  };
  return { running, failed, press };
}

/** A screen's one look as it opens, which only tells: never a press's. */
function useLookOnOpen(engine: BackgroundEngine | undefined) {
  const bridge = useBridge();
  const there = engine !== undefined;
  const looked = useRef(false);
  useEffect(() => {
    if (!there || looked.current) return;
    looked.current = true;
    void bridge.invoke({ type: "backgroundEngineCheck" }).catch(() => {});
  }, [bridge, there]);
}

const WITHOUT: BackgroundButton = { send: "without", label: W.without };

/** How long the bots may load before Open without them is offered beside it. */
export const LOADING_LONG_MS = 15_000;

/** Whether `LOADING_LONG_MS` has passed since the cover showed: once, whatever it said since. */
function useLongSinceShown() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), LOADING_LONG_MS);
    return () => clearTimeout(timer);
  }, []);
  return long;
}

function Buttons({
  row,
  pressed,
  press,
  mainRef,
  size,
}: {
  row: BackgroundRow;
  pressed: (button: BackgroundButton) => boolean;
  press: (button: BackgroundButton) => void;
  mainRef?: Ref<HTMLButtonElement>;
  size?: "sm" | undefined;
}) {
  const grey = row.without && (
    <button
      type="button"
      className="button"
      data-size={size}
      aria-disabled={pressed(WITHOUT) || undefined}
      onClick={() => press(WITHOUT)}
    >
      {W.without}
    </button>
  );
  const main = row.main && (
    <button
      type="button"
      className="button"
      data-variant="primary"
      data-size={size}
      ref={mainRef}
      aria-disabled={pressed(row.main) || undefined}
      onClick={() => press(row.main!)}
    >
      {(pressed(row.main) && RUNNING_LABELS[row.main.send]) || row.main.label}
    </button>
  );
  return { grey, main };
}

/**
 * One card: the state's or the offer's title, its one grey line, the command to run and its
 * buttons, at the page's `size`. `cover`: in the cover's place, where the keyboard starts on its
 * button as it shows.
 */
function Card({
  engine,
  row,
  cover = false,
  size,
}: {
  engine: BackgroundEngine | undefined;
  row: BackgroundRow;
  cover?: boolean;
  size?: "sm" | undefined;
}) {
  const [announcer, announce] = useAnnouncer();
  const beside = row === BESIDE_ROW;
  useEffect(() => {
    if (beside) announce(W.nowBeside);
  }, [beside, announce]);
  const focused = useRef(false);
  const { main: mainRef, title } = useFocusOnShow(cover, announce);
  const { shown, failed, press, pressed } = usePresses(engine, row);
  const bridge = useBridge();
  const enterLink = useEnterLink();
  const waitTitle = useRef<HTMLParagraphElement>(null);
  const join = waitingJoin(engine?.join);
  const waits = join !== undefined;
  // The wait went with the button the keyboard was on: its place stays on the card.
  useEffect(() => {
    if (!waits && focused.current && document.activeElement === document.body)
      title.current?.focus({ preventScroll: true });
  }, [waits, title]);
  const place = {
    onFocus: () => void (focused.current = true),
    // The window going to the back takes nothing from the card.
    onBlur: () => void (focused.current = !document.hasFocus()),
  };
  const drawn = shown ?? row;
  const held = useHeldPress({
    said: `${drawn.title}${drawn.line ?? ""}`,
    rests: true,
    place: () => waitTitle.current ?? title.current,
  });
  const { grey, main } = Buttons({ row: drawn, pressed, press, mainRef, size });
  // One button and only a title: they share the row, as in the page's other rows.
  const inRow = !grey && drawn.line === null && drawn.command === null;
  if (join)
    return (
      <div
        className="facts settings-card"
        data-testid="background-engine"
        onClickCapture={held}
        {...place}
      >
        <JoinWaiting join={join} computer="this Mac" title={waitTitle} />
        <div key="wait" className="settings-card-row other-actions">
          <JoinButtons
            join={join}
            size={size}
            onCancel={() => void bridge.invoke({ type: "backgroundEngineCancel" })}
            onEnter={(link) => enterLink("backgroundEngineCancel", link)}
          />
        </div>
      </div>
    );
  return (
    <div
      className="facts settings-card"
      data-testid="background-engine"
      onClickCapture={held}
      {...place}
    >
      <div className="settings-card-row">
        <span className="settings-card-text" role={cover ? "status" : undefined}>
          <span className="settings-card-title other-wrap" ref={title} tabIndex={-1}>
            {drawn.title}
          </span>
          {drawn.line && <small>{drawn.line}</small>}
        </span>
        {inRow && main}
      </div>
      {drawn.command && (
        <div className="other-code">
          <CommandLine command={drawn.command} label="Copy command" />
        </div>
      )}
      {(grey || main) && !inRow && (
        <div className="settings-card-row other-actions">
          {grey}
          {main}
        </div>
      )}
      <FailedNote failed={failed} />
      {(cover || beside) && announcer}
    </div>
  );
}

/**
 * In place of a chat while the app is on this Mac's background bots and they can't be shown: a
 * state as the other computer's loading is drawn, its characters still unless it is starting, in
 * one polite status region that takes no focus; or an offer's card, as a session that ended is.
 */
export function BackgroundEngineCover({ read }: { read: boolean }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const engine = state.connection.backgroundEngine;
  useLookOnOpen(engine);
  const long = useLongSinceShown();
  const told = backgroundRow(engine, {
    read,
    listed: listedOf(state),
    app: bridge.info?.version ?? "",
  });
  // Loading this long: a way out too, while it goes on loading.
  const row = long && told?.moving && engine?.app === "on" ? { ...told, without: true } : told;
  const { shown, failed, press, pressed } = usePresses(engine, row);
  const title = useRef<HTMLHeadingElement>(null);
  const drawn = shown ?? row;
  const held = useHeldPress({
    said: drawn ? `${drawn.title}${drawn.line ?? ""}` : null,
    rests: true,
    place: () => title.current,
  });
  if (drawn === null) return null;
  if (drawn.kind === "offer")
    return (
      <div className="other-screen" data-testid="background-screen">
        <div className="other-screen-card">
          <Card engine={engine} row={drawn} cover />
        </div>
      </div>
    );
  const { grey, main } = Buttons({ row: drawn, pressed, press });
  return (
    <div className="other-screen" data-testid="background-screen">
      <div
        className="loading-bots"
        data-testid="background-engine"
        data-stage={drawn.moving ? "opening" : "unreached"}
        onClickCapture={held}
      >
        <div className="loading-crew" aria-hidden="true">
          {CREW.map(({ choice, variation }) => (
            <Creature key={choice.family} choice={choice} variation={variation} />
          ))}
        </div>
        <div className="loading-words" role="status" aria-atomic="true">
          <h2 ref={title} tabIndex={-1}>
            {drawn.title}
          </h2>
          {drawn.line && <p>{drawn.line}</p>}
        </div>
        {drawn.command && (
          <div className="other-code loading-code">
            <CommandLine command={drawn.command} label="Copy command" />
          </div>
        )}
        {main}
        {grey}
        <FailedNote failed={failed} />
      </div>
    </div>
  );
}

/**
 * Beside the app's own engine: the card for this Mac's background engine, on the first-run page and
 * in Settings › Computers, while there is something to say of it; else nothing. `size`: the page's
 * own buttons'.
 */
export function BackgroundEngineCard({ wrap, size }: { wrap?: string; size?: "sm" }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const engine = state.connection.backgroundEngine;
  const beside = engine?.app === "beside" ? engine : undefined;
  useLookOnOpen(beside);
  const drawn = backgroundRow(beside, {
    read: true,
    listed: listedOf(state),
    app: bridge.info?.version ?? "",
  });
  // Listed after a wait for a yes, or by Connect after one, while this card was on screen.
  const [cameIn, setCameIn] = useState(false);
  const comesIn = waitingJoin(beside?.join) !== undefined || beside?.offer === "let-in";
  if (comesIn && !cameIn) setCameIn(true);
  const listed = state.botHomes?.some((home) => home.thisMac && !home.current) === true;
  const row = drawn ?? (cameIn && beside?.state === "open" && listed ? BESIDE_ROW : null);
  if (row === null) return null;
  const card = <Card engine={beside} row={row} size={size} />;
  return wrap === undefined ? card : <div className={wrap}>{card}</div>;
}
