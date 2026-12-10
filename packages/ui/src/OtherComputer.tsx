// Bots on another computer: the way in, the sheet that pastes the other computer's setup link, and
// what Settings › Computer says once the app works with that computer's bots. The host holds the
// link's session; the screens only say what was pressed, and draw the connection they are given.

import {
  type ConnectionState,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerRead,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { ChevronIcon, CloseIcon, MachineIcon } from "./icons.tsx";

/** The device session that engine ended: revoked there, or unused for 30 days. */
const SESSION_ENDED = "DEVICE_SESSION_ENDED";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The words of the design, with this computer said as the rail says it ("this Mac", "this PC"). */
export const OTHER_WORDS = {
  wayIn: "Bots on another computer?",
  wayInLine: (here: string) => `Use ${here} to work with them.`,
  /** The way in once one is remembered and the app is back on this computer. */
  remembered: (name: string) => `Bots on ${name}`,
  connect: "Connect",
  title: "Connect to another computer",
  lede: "Paste the setup code from the computer your bots run on.",
  field: "Setup code",
  paste: "Paste",
  leadsTo: (host: string) => `It leads to ${host}, over an encrypted connection.`,
  leadsHere: (host: string, here: string) => `It leads to ${host}, on ${here}.`,
  where: "Where do I get one?",
  openThere: "Clawtrate is open on that computer",
  openThereLine: "There: Settings, Computer, Connect a phone, then Copy code.",
  noWindow: "It runs there with no window",
  runsOn: (name: string) => `Your bots run on ${name}`,
  connected: "Connected",
  useHere: (here: string) => `Use ${here} instead`,
  forget: (name: string) => `Forget ${name}…`,
  phones: "Phones and other apps",
  phone: "Connect a phone",
  phoneLine: (name: string) => `Makes a setup code for ${name}.`,
  makeCode: "Make a code",
  copyCode: "Copy code",
  doneThere: (name: string) =>
    `Turning sharing off, and signing an agent in, are done on ${name} itself.`,
  cantReach: (name: string) => `Can't reach ${name}`,
  cantReachLine: "Clawtrate keeps trying. Your bots keep running there.",
  /** What to check, by the kind of address the computer has. */
  check: (name: string, tailscale: boolean) =>
    tailscale
      ? `Check that ${name} is on and connected to Tailscale.`
      : `Check that ${name} is on and online.`,
  tryNow: "Try now",
  /** The rail's own word for this state. */
  trying: "Reconnecting…",
  ended: (here: string, name: string) => `${sentence(here)} is no longer connected to ${name}`,
  endedLine:
    "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
  pasteCode: "Paste a setup code",
  forgetTitle: (name: string) => `Forget ${name}?`,
  forgetLine: (here: string) => `${sentence(here)} will need a new setup code to connect again.`,
  forgetChoice: "Forget",
  cancel: "Cancel",
  problems: {
    invalid: "That isn't a setup code Clawtrate can use.",
    expired: "This code has expired. Make a new one on that computer.",
    used: "This code couldn't be used. It may have been used already. Make a new one on that computer.",
    phone: "Clawtrate couldn't make a code.",
  },
  unreachable: (name: string, here: string) => `Could not reach ${name} from ${here}.`,
  failed: (name: string) => `Couldn't connect to ${name}.`,
} as const;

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

/** Opens the sheet from anywhere in the window, filled in with a link when one came. */
const SheetOpener = createContext<(link?: string) => void>(() => {});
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
  const [open, setOpen] = useState<{ link: string; at: number } | null>(null);
  useEffect(
    () =>
      bridge.onChatLink?.((delivery) => {
        if (delivery.status === "pair") setOpen({ link: delivery.link, at: delivery.id });
      }),
    [bridge],
  );
  return (
    <SheetOpener.Provider value={(link = "") => setOpen({ link, at: Date.now() })}>
      {children}
      {open && (
        <ConnectOtherSheet
          key={open.at}
          here={here}
          initial={open.link}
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
  onClose,
}: {
  here: string;
  initial: string;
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
        if (answer.kind === "connected") onClose();
        else setProblem(connectProblem(answer, here));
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

/** "Use this Mac instead", in Settings › Computer; the window's cards leave it out. */
function useWayBack(other: OtherComputer) {
  const bridge = useBridge();
  const open = useOpenOtherComputer();
  const backHere = (
    <button
      type="button"
      className="button"
      onClick={() => void bridge.send({ type: "otherComputerUse", computer: "this" })}
    >
      {OTHER_WORDS.useHere(other.here)}
    </button>
  );
  return { backHere, open, bridge };
}

/**
 * Panel 5: said once, keeps trying, says what to check, and Try now reconnects at once. `cover`:
 * the card the window shows instead of a chat, which starts the keyboard on Try now and has no
 * way back to this computer, whose bots are mostly elsewhere.
 */
export function CantReachCard({ other, cover = false }: { other: OtherComputer; cover?: boolean }) {
  const main = useFocusOnShow(cover);
  const { backHere, bridge } = useWayBack(other);
  return (
    <div className="facts settings-card" data-testid="other-cant-reach">
      <div className="settings-card-row">
        <Mark />
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">
            {OTHER_WORDS.cantReach(other.name)}
          </span>
          <small>{OTHER_WORDS.cantReachLine}</small>
          <small>{OTHER_WORDS.check(other.name, isTailscaleHost(other.host))}</small>
        </span>
      </div>
      <div className="settings-card-row other-actions">
        {/* The state on the left of the button row, Try now on the right, as panel 7 draws it. */}
        <span className="settings-card-state other-state">
          <span className="settings-card-dot" aria-hidden="true" />
          {OTHER_WORDS.trying}
        </span>
        {!cover && backHere}
        <button
          type="button"
          className="button"
          data-variant="primary"
          ref={main}
          onClick={() => void bridge.send({ type: "retry" })}
        >
          {OTHER_WORDS.tryNow}
        </button>
      </div>
    </div>
  );
}

/** Panel 6: that engine let this computer go; a new link brings it back. `cover` as above. */
export function EndedCard({ other, cover = false }: { other: OtherComputer; cover?: boolean }) {
  const main = useFocusOnShow(cover);
  const { backHere, open } = useWayBack(other);
  return (
    <div className="facts settings-card" data-testid="other-ended">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">
            {OTHER_WORDS.ended(other.here, other.name)}
          </span>
          <small>{OTHER_WORDS.endedLine}</small>
        </span>
      </div>
      <div className="settings-card-row other-actions">
        {!cover && backHere}
        <button
          type="button"
          className="button"
          data-variant="primary"
          ref={main}
          onClick={() => open()}
        >
          {OTHER_WORDS.pasteCode}
        </button>
      </div>
    </div>
  );
}

/** Panels 4 to 6 in Settings › Computer, while the app works with the other computer's bots. */
export function OtherComputerPane({ connection }: { connection: ConnectionState }) {
  const other = connection.otherComputer!;
  const state = otherState(connection);
  if (state === "trying") return <CantReachCard other={other} />;
  if (state === "ended") return <EndedCard other={other} />;
  return <ConnectedCards other={other} />;
}

/** Panel 4: which computer, with the way back, and a phone's code for it. */
function ConnectedCards({ other }: { other: OtherComputer }) {
  const { backHere, bridge } = useWayBack(other);
  const [forgetting, setForgetting] = useState(false);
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
      <div className="facts settings-card" data-testid="other-connected">
        <div className="settings-card-row">
          <Mark />
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{OTHER_WORDS.runsOn(other.name)}</span>
            <small>{other.host}</small>
          </span>
          <span className="settings-card-state">
            <span className="settings-card-dot" data-tone="ok" aria-hidden="true" />
            {OTHER_WORDS.connected}
          </span>
        </div>
        <div className="settings-card-row other-actions">
          {backHere}
          <button
            type="button"
            className="button"
            data-tone="danger"
            onClick={() => setForgetting(true)}
          >
            {OTHER_WORDS.forget(other.name)}
          </button>
        </div>
      </div>
      <h4 className="b-group">{OTHER_WORDS.phones}</h4>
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
      {forgetting && <ForgetDialog other={other} onClose={() => setForgetting(false)} />}
    </>
  );
}

/** Forget asks first, in the design's words; Forget revokes this computer there, then lets go here. */
function ForgetDialog({ other, onClose }: { other: OtherComputer; onClose: () => void }) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      kind="confirm"
      labelledBy="other-forget-title"
      describedBy="other-forget-line"
      onClose={onClose}
      testId="other-forget"
      role="alertdialog"
    >
      <div className="b-confirm">
        <h2 id="other-forget-title" tabIndex={-1}>
          {OTHER_WORDS.forgetTitle(other.name)}
        </h2>
        <p id="other-forget-line">{OTHER_WORDS.forgetLine(other.here)}</p>
        <div className="b-actions">
          <button type="button" className="button" ref={cancel} data-b-focus onClick={onClose}>
            {OTHER_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void bridge.send({ type: "otherComputerForget" }).finally(onClose);
            }}
          >
            {OTHER_WORDS.forgetChoice}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Where a chat would be while the other computer's bots aren't there to show: it can't be reached
 * yet, or it let this computer go. The app's frame stays around it.
 */
export function OtherComputerCover({ connection }: { connection: ConnectionState }) {
  const other = connection.otherComputer!;
  return (
    <div className="other-screen" data-testid="other-screen">
      <div className="other-screen-card">
        {otherState(connection) === "ended" ? (
          <EndedCard other={other} cover />
        ) : (
          <CantReachCard other={other} cover />
        )}
      </div>
    </div>
  );
}
