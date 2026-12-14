// Bots on another computer: the way in, the sheet that pastes the other computer's setup link, and
// the cards Settings › Machines and the window draw while the app works with that computer's bots. The host holds the
// link's session; the screens only say what was pressed, and draw the connection they are given.

import {
  firstChoice,
  type AvatarChoice,
  type AvatarVariation,
  type ConnectionState,
  type DiscoveryState,
  type MachineWait,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerRead,
  type Transcript,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Creature } from "./Avatar.tsx";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { clockTime, daysAgo, fullDate, machineName } from "./format.ts";
import { ChevronIcon, CloseIcon, MachineIcon } from "./icons.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";

/** The device session that engine ended: revoked there, or unused for 30 days. */
const SESSION_ENDED = "DEVICE_SESSION_ENDED";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The words of the design, with this computer said as the rail says it ("this Mac", "this PC"). */
export const OTHER_WORDS = {
  wayIn: "Bots on another machine?",
  wayInLine: (here: string) => `Use ${here} to work with them.`,
  /** The way in once one is remembered and the app is back on this computer. */
  remembered: (name: string) => `Bots on ${name}`,
  connect: "Connect",
  title: "Connect to another machine",
  lede: "Paste the setup code from the machine your bots run on.",
  field: "Setup code",
  paste: "Paste",
  leadsTo: (host: string) => `It leads to ${host}, over an encrypted connection.`,
  leadsHere: (host: string, here: string) => `It leads to ${host}, on ${here}.`,
  where: "Where do I get one?",
  openThere: "Clawtrate is open on that machine",
  openThereLine: "There: Settings, Machines, Connect a phone, then Copy code.",
  noWindow: "It runs there with no window",
  phones: "Phones and other apps",
  phone: "Connect a phone",
  phoneLine: (name: string) => `Makes a setup code for ${name}.`,
  makeCode: "Make a code",
  copyCode: "Copy code",
  doneThere: (name: string) => `Turning sharing off is done on ${name} itself.`,
  /** Its bots loading, while the app waits for it and once it has answered. */
  loading: "Loading your bots",
  connecting: (name: string) => `Connecting to ${name}…`,
  stillConnecting: (name: string) => `Still connecting to ${name}…`,
  tryingAgain: (name: string) => `Trying ${name} again…`,
  connected: (name: string) => `Connected to ${name}`,
  /** What to check after a long wait, by the kind of address it has. */
  check: (name: string, tailscale: boolean) =>
    tailscale
      ? `Check that ${name} is connected to Tailscale.`
      : "Check that the machine is online.",
  tryNow: "Try now",
  /** The rail's own word for this state; and for a wait before its long stage. */
  trying: "Reconnecting…",
  connectingWord: "Connecting…",
  ended: (here: string, name: string) => `${sentence(here)} is no longer connected to ${name}`,
  endedLine:
    "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
  pasteCode: "Paste a setup code",
  problems: {
    invalid: "That isn't a setup code Clawtrate can use.",
    expired: "This code has expired. Make a new one on that machine.",
    used: "This code couldn't be used. It may have been used already. Make a new one on that machine.",
    phone: "Clawtrate couldn't make a code.",
  },
  unreachable: (name: string, here: string) => `Could not reach ${name} from ${here}.`,
  failed: (name: string) => `Couldn't connect to ${name}.`,
  /** When Try now can't start a fresh connection (saved details gone, or refused for good). */
  removeAndAddAgain: "Remove it and add it again with a new setup code.",
  openMachineSettings: "Open machine settings",
  /** The view kept of it, shown at once while it answers; and why Send waits meanwhile. */
  syncing: "Syncing…",
  /** In the chat of a kept view whose words weren't kept, until they come. */
  loadingMessages: "Loading messages…",
  holding: "You can send when this chat finishes syncing.",
  lastSynced: (at: number) =>
    daysAgo(at) <= 0 ? `Last synced at ${clockTime(at)}` : `Last synced ${fullDate(at)}`,
} as const;

/**
 * Why Send waits on the task `key` while the window shows the view kept of the machine: until that
 * task's own read has answered (its words, an empty chat or an error), on a live connection. Null
 * once it has, or with nothing kept shown.
 */
export function syncHold(
  connection: Pick<ConnectionState, "saved" | "status">,
  key: string,
  transcript: Pick<Transcript, "status"> | undefined,
): string | null {
  const { saved } = connection;
  if (saved === undefined) return null;
  return saved.tasks.includes(key) ||
    connection.status !== "connected" ||
    transcript === undefined ||
    transcript.status === "loading"
    ? OTHER_WORDS.holding
    : null;
}

/** What the sheet says went wrong: its line, and the reason under it when one was given. */
export type SheetProblem = { line: string; reason?: string };

/** What a refused Connect says. */
export function connectProblem(
  answer: Exclude<OtherComputerAnswer, { kind: "connected" }>,
  here: string,
): SheetProblem {
  switch (answer.kind) {
    case "unreachable":
      return { line: OTHER_WORDS.unreachable(answer.name, here) };
    case "failed":
      return {
        line: OTHER_WORDS.failed(answer.name),
        ...(answer.reason ? { reason: answer.reason } : {}),
      };
    default:
      return { line: OTHER_WORDS.problems[answer.kind] };
  }
}

/** A setup link's computer, by its address without the port. */
const computerAt = (host: string) => host.replace(/:\d+$/, "");

/** Which of the other computer's states a screen draws: connected, still trying, or let go there. */
export function otherState(connection: ConnectionState): "connected" | "trying" | "ended" {
  if (connection.status === "connected") return "connected";
  return connection.error?.code === SESSION_ENDED ? "ended" : "trying";
}

/** After this long a wait says it is still connecting. */
export const SLOW_MS = 15_000;
/** After this long, with `FAILED_TRIES` tries failed and none connected, it says what to check. */
export const WAITING_MS = 120_000;
export const FAILED_TRIES = 2;

/**
 * A wait for the other machine before it connects: opening, then slow at `SLOW_MS`; only after
 * `WAITING_MS` and `FAILED_TRIES` failed tries, or at once when it stopped on an error, waiting on
 * what to check (a pending first try never is); trying while a press of Try now is under way;
 * stopped when Try now could not start a fresh connection. Never from a clock alone.
 */
export type WaitStage = "opening" | "slow" | "waiting" | "trying" | "stopped";

export function waitStage(connection: ConnectionState, now: number, trying = false): WaitStage {
  if (connection.wait?.stopped) return "stopped";
  // A connection that stopped on an error of its own tries nothing more by itself: what to check
  // and Try now at once, and never a try shown as under way.
  if (connection.status === "error") return "waiting";
  if (trying) return "trying";
  const { wait } = connection;
  const waited = wait ? now - wait.since : 0;
  if (wait && waited >= WAITING_MS && wait.failed >= FAILED_TRIES) return "waiting";
  return waited >= SLOW_MS ? "slow" : "opening";
}

/**
 * What the window shows of the other machine in use: its bots (the list, its empty or first-run
 * view, a chat) once this target's read of this engine's bot list came, empty or not, and from then
 * on through a drop; an ended session's or another version's own screen at once; connected, while
 * its bots load; else the wait. A failed read of the bots is the shell's, with its own retry.
 */
export type MachineView = "bots" | "ended" | "mismatch" | "connected" | WaitStage;

export function machineView(
  state: { connection: ConnectionState; discovery: Pick<DiscoveryState, "status" | "botsRead"> },
  now: number,
  trying = false,
): MachineView {
  const { connection, discovery } = state;
  if (connection.error?.code === "PROTOCOL_MISMATCH") return "mismatch";
  if (otherState(connection) === "ended") return "ended";
  const read = discovery.botsRead ?? null;
  if (
    read !== null &&
    read.gatewayId !== null &&
    read.gatewayId === connection.gatewayId &&
    read.target === connection.target
  )
    return "bots";
  if (connection.status === "connected") return discovery.status === "error" ? "bots" : "connected";
  return waitStage(connection, now, trying);
}

/** The wait Try now was pressed in, shared by the cover, Settings and the rail's foot. */
const Pressed = createContext<[MachineWait | null, (wait: MachineWait) => void]>([null, () => {}]);

export function WaitPressProvider({ children }: { children: ReactNode }) {
  const pressed = useState<MachineWait | null>(null);
  return <Pressed.Provider value={pressed}>{children}</Pressed.Provider>;
}

/**
 * The clock a wait's stage is read at, moved on only when it passes `SLOW_MS` and `WAITING_MS`;
 * and Try now, which shows trying until that try ends (one more failed, or another wait), and
 * starts nothing while it is under way.
 */
export function useWait(connection: ConnectionState) {
  const bridge = useBridge();
  const { wait } = connection;
  const [now, setNow] = useState(Date.now);
  const [pressed, setPressed] = useContext(Pressed);
  const trying =
    pressed !== null &&
    wait !== undefined &&
    !wait.stopped &&
    connection.status !== "connected" &&
    connection.status !== "error" &&
    pressed.since === wait.since &&
    pressed.failed === wait.failed;
  const since = wait?.since;
  useEffect(() => {
    if (since === undefined) return;
    const next = [since + SLOW_MS, since + WAITING_MS].find((at) => at > now);
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now());
    return () => clearTimeout(timer);
  }, [since, now]);
  const tryNow = () => {
    if (trying || wait?.stopped) return;
    if (wait !== undefined) setPressed(wait);
    else if (connection.status !== "error") return;
    void bridge.send({ type: "retry" });
  };
  return { now, trying, tryNow };
}

/** Opens Tailscale's check prompt, and asks for a fresh check once one ended. */
const CheckPrompt = createContext<{ show: () => void; again: () => void }>({
  show: () => {},
  again: () => {},
});

/**
 * Holds Tailscale's check prompt for the window. It opens by itself once for each of the check's
 * keys: once in a wait for the machine, so a retry's check is only in the status line, which opens
 * it; once for each Add or Connect again. It closes once no check is there: connected, a new try,
 * or another machine.
 */
export function TailscaleCheckProvider({
  connection,
  children,
}: {
  connection: ConnectionState;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const check = connection.machine?.check;
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<number | null>(null);
  // Set while drawing, as state that follows the connection is.
  if (check === undefined && open) setOpen(false);
  if (check?.state === "waiting" && opened !== check.key) {
    setOpened(check.key);
    setOpen(true);
  }
  const prompt = useMemo(
    () => ({
      show: () => setOpen(true),
      // A try Try again starts may open the prompt again for its own check.
      again: () => {
        setOpened(null);
        void bridge.send({ type: "retry" });
      },
    }),
    [bridge],
  );
  return (
    <CheckPrompt.Provider value={prompt}>
      {children}
      {open && check !== undefined && (
        <TailscaleCheckSheet
          name={check.name}
          check={check.state}
          onVerify={() => {
            void bridge.send({ type: "machineVerify" });
            setOpen(false);
          }}
          onAgain={prompt.again}
          onClose={() => setOpen(false)}
        />
      )}
    </CheckPrompt.Provider>
  );
}

/** Tailscale's check: verify in the browser, or later; once it ended, try again for a new one. */
export function TailscaleCheckSheet({
  name,
  check,
  onVerify,
  onAgain,
  onClose,
}: {
  name: string;
  check: "waiting" | "ended";
  onVerify: () => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const waiting = check === "waiting";
  return (
    <Dialog
      kind="confirm"
      labelledBy="tailscale-check-title"
      describedBy="tailscale-check-text"
      onClose={onClose}
      testId="tailscale-check"
    >
      <div className="b-confirm">
        <h2 id="tailscale-check-title">
          {waiting ? MACHINES_WORDS.checkTitle(name) : MACHINES_WORDS.checkEnded(name)}
        </h2>
        <p id="tailscale-check-text">
          {waiting ? MACHINES_WORDS.checkLine : MACHINES_WORDS.checkEndedLine}
        </p>
        <div className="b-actions">
          <button type="button" className="button" onClick={onClose}>
            {MACHINES_WORDS.later}
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            onClick={waiting ? onVerify : onAgain}
          >
            {waiting ? MACHINES_WORDS.verify : MACHINES_WORDS.checkAgain}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** The machine's status line and its button while Tailscale's check holds its try; else null. */
type CheckLine = { line: string; label: string; press: () => void };

function useCheckLine(connection: ConnectionState | undefined): CheckLine | null {
  const { show, again } = useContext(CheckPrompt);
  const check = connection?.machine?.check;
  if (check === undefined) return null;
  return check.state === "waiting"
    ? {
        line: MACHINES_WORDS.checkWaiting(check.name),
        label: MACHINES_WORDS.verifyShow,
        press: show,
      }
    : {
        line: MACHINES_WORDS.checkEnded(check.name),
        label: MACHINES_WORDS.checkAgain,
        press: again,
      };
}

/**
 * Opens the sheet from anywhere in the window, filled in with a link when one came. `onConnected`:
 * called once its code connects, before the sheet closes, for a sheet under it to close too.
 */
const SheetOpener = createContext<(link?: string, onConnected?: () => void) => void>(() => {});
export const useOpenOtherComputer = () => useContext(SheetOpener);

/** Holds the sheet for the window, and opens it for a setup link from another app. */
export function OtherComputerSheetProvider({
  here,
  children,
}: {
  here: string;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const [open, setOpen] = useState<{
    link: string;
    at: number;
    onConnected?: (() => void) | undefined;
  } | null>(null);
  useEffect(
    () =>
      bridge.onChatLink?.((delivery) => {
        if (delivery.status === "pair") setOpen({ link: delivery.link, at: delivery.id });
      }),
    [bridge],
  );
  return (
    <SheetOpener.Provider
      value={(link = "", onConnected) => setOpen({ link, at: Date.now(), onConnected })}
    >
      {children}
      {open && (
        <ConnectOtherSheet
          key={open.at}
          here={here}
          initial={open.link}
          onConnected={open.onConnected}
          onClose={() => setOpen(null)}
        />
      )}
    </SheetOpener.Provider>
  );
}

/** Panels 2 and 3: paste the link; it says where it leads before anything connects. */
export function ConnectOtherSheet({
  here,
  initial,
  onConnected,
  onClose,
}: {
  here: string;
  initial: string;
  /** Once its code connects, before it closes. */
  onConnected?: (() => void) | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [text, setText] = useState(initial);
  // What the host read, for the text it read: a read of older text is never shown.
  const [held, setRead] = useState<{ text: string; read: OtherComputerRead } | null>(null);
  const read = held?.text === text && text.trim() !== "" ? held.read : null;
  const [problem, setProblem] = useState<SheetProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [where, setWhere] = useState(false);
  const fieldId = useId();
  // The link is read by the host as it is pasted or typed; nothing dials until Connect.
  useEffect(() => {
    if (text.trim() === "") return;
    let current = true;
    bridge.invoke({ type: "otherComputerRead", text }).then(
      (answer) => current && setRead({ text, read: answer }),
      () => current && setRead({ text, read: { kind: "invalid" } }),
    );
    return () => {
      current = false;
    };
  }, [bridge, text]);
  const connect = () => {
    if (read?.kind !== "read" || busy) return;
    const name = computerAt(read.host);
    setBusy(true);
    setProblem(null);
    bridge.invoke({ type: "otherComputerConnect", text }).then(
      (answer) => {
        setBusy(false);
        if (answer.kind !== "connected") return setProblem(connectProblem(answer, here));
        onConnected?.();
        onClose();
      },
      () => {
        setBusy(false);
        setProblem({ line: OTHER_WORDS.failed(name) });
      },
    );
  };
  // Only a setup link comes back from the clipboard, through the host; anything else is refused.
  const notALink = { line: OTHER_WORDS.problems.invalid };
  const paste = () => {
    if (!bridge.pasteSetupLink) return document.getElementById(fieldId)?.focus();
    bridge.pasteSetupLink().then(
      (link) => {
        if (link === null) return setProblem(notALink);
        setProblem(null);
        setText(link);
      },
      () => setProblem(notALink),
    );
  };
  return (
    <Dialog kind="confirm" labelledBy="other-title" onClose={onClose} testId="other-computer">
      <ConnectOtherBody
        here={here}
        text={text}
        read={read}
        problem={problem}
        busy={busy}
        where={where}
        fieldId={fieldId}
        onText={(next) => {
          setText(next);
          setProblem(null);
        }}
        onPaste={paste}
        onConnect={connect}
        onWhere={() => setWhere(true)}
        onClose={onClose}
      />
    </Dialog>
  );
}

/** The sheet's content for one state of it: what the tests and pictures draw. */
export function ConnectOtherBody({
  here,
  text,
  read,
  problem,
  busy,
  where,
  fieldId,
  onText,
  onPaste,
  onConnect,
  onWhere,
  onClose,
}: {
  here: string;
  text: string;
  read: OtherComputerRead | null;
  problem: SheetProblem | null;
  busy: boolean;
  where: boolean;
  fieldId: string;
  onText: (text: string) => void;
  onPaste: () => void;
  onConnect: () => void;
  onWhere: () => void;
  onClose: () => void;
}) {
  const ready = read?.kind === "read" && !busy;
  const shown =
    problem ?? (read?.kind === "invalid" ? { line: OTHER_WORDS.problems.invalid } : null);
  return (
    <div className="b-confirm other-sheet">
      <div className="other-sheet-head">
        <h2 id="other-title" tabIndex={-1}>
          {OTHER_WORDS.title}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          title="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p>{OTHER_WORDS.lede}</p>
      <div className="other-field">
        <input
          id={fieldId}
          type="text"
          aria-label={OTHER_WORDS.field}
          placeholder={OTHER_WORDS.field}
          spellCheck={false}
          autoComplete="off"
          value={text}
          data-b-focus
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onConnect();
          }}
        />
        {text === "" && (
          <button type="button" className="button" onClick={onPaste}>
            {OTHER_WORDS.paste}
          </button>
        )}
      </div>
      {read?.kind === "read" && !shown && (
        <p className="other-fine" data-testid="other-leads">
          {read.here ? OTHER_WORDS.leadsHere(read.host, here) : OTHER_WORDS.leadsTo(read.host)}
        </p>
      )}
      {shown && (
        <div role="alert" data-testid="other-problem">
          <p className="form-error">{shown.line}</p>
          {shown.reason && <p className="other-fine">{shown.reason}</p>}
        </div>
      )}
      {where && (
        <div className="facts settings-card other-where" data-testid="other-where">
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span className="settings-card-title">{OTHER_WORDS.openThere}</span>
              <small>{OTHER_WORDS.openThereLine}</small>
            </span>
          </div>
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span className="settings-card-title">{OTHER_WORDS.noWindow}</span>
              <small>
                In a terminal there, run <code>clawtrate-engine pair</code> and copy the link it
                prints.
              </small>
            </span>
          </div>
        </div>
      )}
      <div className="b-actions other-sheet-foot">
        {!where && (
          <button
            type="button"
            className="other-where-toggle"
            aria-expanded={false}
            onClick={onWhere}
          >
            {OTHER_WORDS.where}
            <ChevronIcon />
          </button>
        )}
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={!ready || undefined}
          onClick={onConnect}
        >
          {OTHER_WORDS.connect}
        </button>
      </div>
    </div>
  );
}

/** The laptop beside the other computer's rows. */
function Mark() {
  return (
    <span className="other-mark" aria-hidden="true">
      <MachineIcon />
    </span>
  );
}

/** Panel 1: one quiet row, the way in; once one is remembered, the way back to it. */
export function WayInRow({ connection }: { connection: ConnectionState }) {
  const bridge = useBridge();
  const open = useOpenOtherComputer();
  const here = connection.computer ?? "this computer";
  const remembered = connection.otherComputer;
  // Only the desktop app on its own engine works with another computer.
  if (bridge.info?.kind !== "desktop") return null;
  return (
    <div className="facts settings-card" data-testid="other-way-in">
      <div className="settings-card-row">
        <Mark />
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">
            {remembered ? OTHER_WORDS.remembered(remembered.name) : OTHER_WORDS.wayIn}
          </span>
          <small>{OTHER_WORDS.wayInLine(here)}</small>
        </span>
        <button
          type="button"
          className="button"
          onClick={() =>
            remembered ? void bridge.send({ type: "otherComputerUse", computer: "other" }) : open()
          }
        >
          {OTHER_WORDS.connect}
        </button>
      </div>
    </div>
  );
}

/**
 * Where the window shows a card instead of a chat, the keyboard starts on its one thing to do: once,
 * when the card shows, and never out of a dialog that is open over it.
 */
function useFocusOnShow(focus: boolean) {
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focus || document.activeElement?.closest("dialog, [role=dialog], [role=alertdialog]"))
      return;
    main.current?.focus({ preventScroll: true });
  }, [focus]);
  return main;
}

/**
 * Whether an address is a Tailscale one: a name under `.ts.net`, or an address in Tailscale's
 * ranges: the shared IPv4 block 100.64/10, or its own IPv6 prefix, whose first three groups are
 * fd7a, 115c and a1e0.
 */
export function isTailscaleHost(host: string): boolean {
  const bare = host
    .toLowerCase()
    .replace(/^\[([^\]]+)\](?::\d+)?$/, "$1")
    .replace(/:\d+$/, "");
  if (bare.endsWith(".ts.net")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(bare);
  if (v4) return v4[1] === "100" && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  const [first, second, third] = bare.split(":");
  return first === "fd7a" && second === "115c" && third === "a1e0";
}

/**
 * The rail foot's word for the other machine while its bots load: connecting, then reconnecting
 * once the wait is long or Try now was pressed, then connected; null once they are there.
 */
export function loadingWord(view: MachineView): string | null {
  if (view === "opening" || view === "slow") return OTHER_WORDS.connectingWord;
  if (view === "waiting" || view === "trying") return OTHER_WORDS.trying;
  if (view === "stopped") return MACHINES_WORDS.notConnected;
  return view === "connected" ? MACHINES_WORDS.connectedWord : null;
}

/** A wait's line: connecting, still connecting, or trying again. */
const waitLine = (stage: WaitStage, name: string) =>
  stage === "opening"
    ? OTHER_WORDS.connecting(name)
    : stage === "trying"
      ? OTHER_WORDS.tryingAgain(name)
      : OTHER_WORDS.stillConnecting(name);

/**
 * The machine's page in Settings while the app waits for it: the wait's line, what to check once
 * it is long, and Try now, there all along. Focus stays where it is.
 */
export function WaitCard({ connection }: { connection: ConnectionState }) {
  const other = connection.otherComputer!;
  const { now, trying, tryNow } = useWait(connection);
  const checked = useCheckLine(connection);
  const stage = waitStage(connection, now, trying);
  const stopped = stage === "stopped";
  return (
    <div className="facts settings-card" data-testid="other-waiting">
      <div className="settings-card-row">
        <span className="settings-card-text" role="status" aria-atomic="true">
          <span className="settings-card-title other-wrap">
            {checked?.line ??
              (stopped ? OTHER_WORDS.failed(other.name) : waitLine(stage, other.name))}
          </span>
          {checked === null &&
            (stopped ? (
              <small>{OTHER_WORDS.removeAndAddAgain}</small>
            ) : (
              stage === "waiting" && (
                <small>{OTHER_WORDS.check(other.name, isTailscaleHost(other.host))}</small>
              )
            ))}
        </span>
        {(checked !== null || !stopped) && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            aria-disabled={(checked === null && trying) || undefined}
            onClick={checked?.press ?? tryNow}
          >
            {checked?.label ?? OTHER_WORDS.tryNow}
          </button>
        )}
      </div>
    </div>
  );
}

/** The three characters the loader shows, the app's own pink Lantern, blue Clawling and yellow Shellfolk. */
const CREW: Array<{ choice: AvatarChoice; variation: AvatarVariation }> = [
  { choice: firstChoice("lantern", "pink"), variation: { gaze: [0.75, 0.18], blink: 1800 } },
  { choice: firstChoice("clawling", "blue"), variation: { gaze: [0, 0.18], blink: 0 } },
  { choice: firstChoice("shellfolk", "yellow"), variation: { gaze: [-0.7, 0.18], blink: 3600 } },
];

/**
 * Loading the other machine's bots: the characters, still under reduced motion, over a title and
 * one line, said in one polite status region; after a long wait, what to check and Try now, which
 * takes no focus when it comes.
 */
function LoadingBots({
  other,
  view,
  checked,
  onTry,
  onOpenMachine,
}: {
  other: OtherComputer;
  view: Exclude<MachineView, "bots" | "ended" | "mismatch">;
  checked: CheckLine | null;
  onTry: () => void;
  onOpenMachine?: (() => void) | undefined;
}) {
  const title =
    view === "stopped"
      ? OTHER_WORDS.failed(other.name)
      : view === "waiting"
        ? OTHER_WORDS.stillConnecting(other.name)
        : OTHER_WORDS.loading;
  const line =
    checked?.line ??
    (view === "connected"
      ? OTHER_WORDS.connected(other.name)
      : view === "stopped"
        ? OTHER_WORDS.removeAndAddAgain
        : view === "waiting"
          ? OTHER_WORDS.check(other.name, isTailscaleHost(other.host))
          : waitLine(view, other.name));
  return (
    <div className="loading-bots" data-testid="loading-bots" data-stage={view}>
      <div className="loading-crew" aria-hidden="true">
        {CREW.map(({ choice, variation }) => (
          <Creature key={choice.family} choice={choice} variation={variation} />
        ))}
      </div>
      <div className="loading-words" role="status" aria-atomic="true">
        <h2>{title}</h2>
        <p>
          {view === "connected" && (
            <span className="settings-card-dot" data-tone="ok" aria-hidden="true" />
          )}
          {line}
        </p>
      </div>
      {(checked !== null || view === "waiting") && (
        <button
          type="button"
          className="button"
          data-variant="primary"
          onClick={checked?.press ?? onTry}
        >
          {checked?.label ?? OTHER_WORDS.tryNow}
        </button>
      )}
      {view === "stopped" && checked === null && (
        <button type="button" className="button" data-variant="primary" onClick={onOpenMachine}>
          {OTHER_WORDS.openMachineSettings}
        </button>
      )}
    </div>
  );
}

/**
 * Panel 8: that engine let this computer go. A machine added over SSH (`ssh`) connects again by
 * itself while it is the one in use (`again`); one added with a code takes a new code. `cover` as
 * above. While Tailscale's check holds Connect again's try (`connection`), it says so, with Verify.
 */
export function EndedCard({
  other,
  cover = false,
  ssh = false,
  again = true,
  connection,
}: {
  other: Pick<OtherComputer, "name" | "here">;
  cover?: boolean;
  ssh?: boolean;
  again?: boolean;
  connection?: ConnectionState;
}) {
  const main = useFocusOnShow(cover);
  const bridge = useBridge();
  const open = useOpenOtherComputer();
  const checked = useCheckLine(connection);
  return (
    <div className="facts settings-card" data-testid="other-ended">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">
            {OTHER_WORDS.ended(other.here, other.name)}
          </span>
          <small>{checked?.line ?? (ssh ? MACHINES_WORDS.endedLine : OTHER_WORDS.endedLine)}</small>
        </span>
      </div>
      {(again || checked !== null) && (
        <div className="settings-card-row other-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            ref={main}
            onClick={
              checked?.press ??
              (() => (ssh ? void bridge.send({ type: "machineConnectAgain" }) : open()))
            }
          >
            {checked?.label ?? (ssh ? MACHINES_WORDS.connectAgain : OTHER_WORDS.pasteCode)}
          </button>
        </div>
      )}
    </div>
  );
}

/** A phone's code for the other computer, and where its sharing is turned off. */
export function OtherPhone({ other }: { other: OtherComputer }) {
  const bridge = useBridge();
  const [code, setCode] = useState<{ link: string } | "asking" | "failed" | null>(null);
  const make = () => {
    setCode("asking");
    bridge.invoke({ type: "otherComputerPhoneCode" }).then(
      (answer) => setCode(answer.kind === "made" ? { link: answer.link } : "failed"),
      () => setCode("failed"),
    );
  };
  return (
    <>
      <div className="facts settings-card" data-testid="other-phone">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">{OTHER_WORDS.phone}</span>
            <small>{OTHER_WORDS.phoneLine(other.name)}</small>
          </span>
          {(code === null || code === "asking" || code === "failed") && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={code === "asking" || undefined}
              onClick={() => code !== "asking" && make()}
            >
              {OTHER_WORDS.makeCode}
            </button>
          )}
        </div>
        {typeof code === "object" && code !== null && (
          <div className="other-code">
            <CommandLine command={code.link} label={OTHER_WORDS.copyCode} />
          </div>
        )}
        {code === "failed" && (
          <p className="form-error" role="alert">
            {OTHER_WORDS.problems.phone}
          </p>
        )}
      </div>
      <p className="settings-note">{OTHER_WORDS.doneThere(other.name)}</p>
    </>
  );
}

/**
 * Over the view kept of the machine, after a long wait for it: still connecting, and Try now, in
 * line above the composer and never over the chat. Nothing before then.
 */
export function SavedWait({ connection }: { connection: ConnectionState }) {
  const { now, trying, tryNow } = useWait(connection);
  const checked = useCheckLine(connection);
  const stage = connection.status === "connected" ? null : waitStage(connection, now, trying);
  if (checked === null && stage !== "waiting" && stage !== "trying" && stage !== "stopped")
    return null;
  const name = connection.otherComputer?.name ?? machineName(connection);
  return (
    <div className="saved-wait" role="status" data-testid="saved-wait">
      <span className="other-wrap">
        {checked?.line ??
          (stage === "stopped"
            ? `${OTHER_WORDS.failed(name)} ${OTHER_WORDS.removeAndAddAgain}`
            : OTHER_WORDS.stillConnecting(name))}
      </span>
      {(checked !== null || stage !== "stopped") && (
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-disabled={(checked === null && trying) || undefined}
          onClick={checked?.press ?? tryNow}
        >
          {checked?.label ?? OTHER_WORDS.tryNow}
        </button>
      )}
    </div>
  );
}

/**
 * Where a chat would be while the other computer's bots aren't there to show: they are loading, or
 * it let this computer go. The app's frame stays around it.
 */
export function OtherComputerCover({
  state,
  onOpenMachine,
}: {
  state: { connection: ConnectionState; discovery: Pick<DiscoveryState, "status" | "botsRead"> };
  onOpenMachine?: (() => void) | undefined;
}) {
  const { connection } = state;
  const other = connection.otherComputer!;
  const { now, trying, tryNow } = useWait(connection);
  const checked = useCheckLine(connection);
  const view = machineView(state, now, trying);
  return (
    <div className="other-screen" data-testid="other-screen">
      {view === "ended" ? (
        <div className="other-screen-card">
          <EndedCard
            other={other}
            cover
            ssh={connection.machine?.kept?.current === true}
            connection={connection}
          />
        </div>
      ) : (
        <LoadingBots
          other={other}
          view={view === "bots" || view === "mismatch" ? "connected" : view}
          checked={checked}
          onTry={tryNow}
          onOpenMachine={onOpenMachine}
        />
      )}
    </div>
  );
}
