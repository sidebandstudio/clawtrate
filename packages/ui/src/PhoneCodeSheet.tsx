// Connect a phone's code sheet on the engine: the code as a QR with where it leads and when it ends
// (panel 1), "This code has expired." once it has, and, by itself, the phone that joined with it
// with Remove (panel 2), which asks first (panel 6). Under the code, a person without the app gets it
// on TestFlight, whose own QR takes the code's place: one QR at a time. It shows a code it is given
// and never makes one: the page that holds the code makes it, and says when a phone joined with it,
// so this computer's sheet and a machine's page draw the same sheet. Drawn inside a `Dialog`.

import type { ConnectionState } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toQR } from "toqr";
import { Dialog } from "./bots/Dialog.tsx";
import { CopyFace, useCopied } from "./copied.tsx";
import { CheckIcon, CloseIcon } from "./icons.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { OWN_MARK_WORDS } from "./setup/own-mark-words.ts";

/** Where a person gets the iPhone app. */
export const TESTFLIGHT = "https://testflight.apple.com/join/eHGeScRV";

/** The QR code as one SVG path, with a quiet zone of four modules, drawn here on the device. */
export function PhoneQr({
  text,
  label = "QR code of the setup code",
}: {
  text: string;
  label?: string;
}) {
  const path = useMemo(() => {
    const modules = toQR(text);
    const size = Math.round(Math.sqrt(modules.length));
    let d = "";
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) if (modules[y * size + x]) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { d, view: size + 8 };
  }, [text]);
  return (
    <svg
      className="phone-qr"
      viewBox={`0 0 ${path.view} ${path.view}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <path d={path.d} fill="currentColor" />
    </svg>
  );
}

/** Where a code leads: a Tailscale name, another secure address, or this computer on the Wi-Fi. */
export type PhoneCodeLeads =
  | { kind: "tailscale"; host: string }
  | { kind: "address"; host: string }
  | { kind: "wifi"; computer: string };

/** A code to show: the link it is, the text its QR carries, where it leads and when it ends. */
export type ShownPhoneCode = {
  link: string;
  qr: string;
  leads: PhoneCodeLeads;
  expiresAtMs: number;
  /**
   * The phone waits to be marked as the owner's once it has joined: the computer as that phone
   * lists it, "" where it has told no name.
   */
  marksOn?: string | undefined;
};

/** `marksOn` of a code, on the engine that made it. */
export const marksOnOf = (
  code: { waitsForMark?: true },
  connection: Pick<ConnectionState, "gatewayName">,
): string | undefined => code.waitsForMark && shownComputer(connection.gatewayName ?? "");

/** The phone that joined with the code on screen, as the engine named it. */
export type JoinedPhone = { deviceId: string; name: string };

/** The time, kept whole on a narrow line: no break between its numbers and its AM or PM. */
export const clock = (ms: number) =>
  new Date(ms)
    .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    .replace(/\s/g, "\u00a0");

export const PHONE_SHEET_WORDS = {
  title: "Connect a phone or computer",
  /** Where only a phone is meant. */
  titlePhone: "Connect a phone",
  scan: "Scan this with Clawtrate on your iPhone",
  leads: (leads: PhoneCodeLeads, expiresAtMs: number) =>
    `${
      leads.kind === "wifi"
        ? `It leads to ${leads.computer} on your Wi-Fi.`
        : leads.kind === "address"
          ? `It leads to ${leads.host}, the address you gave.`
          : `It leads to ${leads.host}, a Tailscale name.`
    } Expires at ${clock(expiresAtMs)}.`,
  copy: "Copy code",
  elsewhere: "For another computer, press Copy code and paste it in Clawtrate there.",
  copied: "Copied.",
  newCode: "Make a new code",
  making: "Making a code…",
  expired: "This code has expired.",
  joined: (name: string) => `${name} is connected`,
  /** `machine`: the machine the code was made for, "this Mac" for this Mac. */
  joinedLine: (machine: string) => `It can do everything in Clawtrate on ${machine}.`,
  /** For a phone that joined over Wi-Fi; `tailscale`: Tailscale is offered for `machine`. */
  joinedWifi: (machine: string, tailscale: boolean) =>
    `Away from this Wi-Fi it can't reach ${machine}.${tailscale ? " With Tailscale it can." : ""}`,
  noApp: "Don't have the app?",
  getApp: "Get it on TestFlight",
  /** Beside TestFlight's own code, which leads there. */
  haveApp: "Have the app now?",
  showCode: "Show setup code",
  /** Not "Show QR code": the setup code beside it is one too. */
  showApp: "Show TestFlight code",
  notYours: "If that wasn't yours, remove it.",
  remove: "Remove",
  done: "Done",
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine: "It stops working at once and needs a new setup code to connect again.",
  removeFailed: (name: string) =>
    `Couldn't remove ${name}. It may still be connected. Press Try again.`,
  tryAgain: "Try again",
  cancel: "Cancel",
  close: "Close",
} as const;

const W = PHONE_SHEET_WORDS;

/** The sheet's title between an empty corner and Close, as the design draws it. */
export function PhoneSheetHead({
  title = W.title,
  id = "phone-sheet-title",
  onClose,
}: {
  title?: string;
  id?: string;
  onClose: () => void;
}) {
  return (
    <div className="other-sheet-head">
      <h2 id={id} tabIndex={-1}>
        {title}
      </h2>
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/** Whether `expiresAtMs` has passed, told the moment it does. */
export function useExpired(expiresAtMs: number): boolean {
  const [passed, setPassed] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setPassed(expiresAtMs), Math.max(0, expiresAtMs - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAtMs]);
  return passed === expiresAtMs;
}

/** Copy code, with a check while it has just copied. */
function CopyCode({ link }: { link: string }) {
  const { copied, copy } = useCopied();
  return (
    <>
      <button type="button" className="button" onClick={() => void copy(link)}>
        <CopyFace copied={copied}>{W.copy}</CopyFace>
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">
        {copied ? W.copied : ""}
      </span>
    </>
  );
}

/**
 * Panel 1, the expired code, and panel 2 once `joined` names the phone that joined with this code.
 * `onRemove` is called with that phone after Remove has asked first, and says whether it was
 * removed; the page closes the sheet when it was, and the sheet stays with Try again when it
 * wasn't. `onNewCode` asks the page for a new code; `making` while it is made.
 */
export function PhoneCodeSheet({
  code,
  machine,
  joined,
  tailscale = false,
  forPhone = false,
  making = false,
  onNewCode,
  onRemove,
  onClose,
}: {
  code: ShownPhoneCode;
  /** The machine the code was made for, as panel 2 names it. */
  machine: string;
  joined: JoinedPhone | null;
  /** Whether Tailscale is offered for it, which a phone that joined over Wi-Fi is told. */
  tailscale?: boolean;
  /** Opened from Settings › Your iPhone, where only a phone is meant: nothing of a computer. */
  forPhone?: boolean;
  making?: boolean;
  onNewCode: () => void;
  onRemove: (phone: JoinedPhone) => Promise<"removed" | "failed">;
  onClose: () => void;
}) {
  const expired = useExpired(code.expiresAtMs);
  const [asking, setAsking] = useState(false);
  const [removal, setRemoval] = useState<"removing" | "failed" | null>(null);
  const remove = (phone: JoinedPhone) => {
    setRemoval("removing");
    onRemove(phone).then(
      (answer) => setRemoval(answer === "removed" ? null : "failed"),
      () => setRemoval("failed"),
    );
  };
  const newCode = (primary: boolean) => (
    <button
      type="button"
      className="button"
      data-variant={primary ? "primary" : undefined}
      aria-disabled={making || undefined}
      onClick={() => {
        if (!making) onNewCode();
      }}
    >
      {making ? W.making : W.newCode}
    </button>
  );
  // TestFlight's QR in the code's place; the code may run out meanwhile.
  const [app, setApp] = useState(false);
  const titleRef = useRef<HTMLDivElement>(null);
  const screen = joined ? "joined" : app ? "app" : expired ? "expired" : "code";
  // A sheet that changes its content moves focus to its title. TestFlight's button keeps it.
  const content = screen === "app" ? "code" : screen;
  useEffect(() => {
    titleRef.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [content]);
  return (
    <div className="b-confirm other-sheet phone-sheet" data-screen={screen} ref={titleRef}>
      <PhoneSheetHead {...(forPhone && { title: W.titlePhone })} onClose={onClose} />
      {screen === "code" && (
        <>
          <PhoneQr text={code.qr} />
          <p className="phone-sheet-scan">{W.scan}</p>
          <p className="phone-sheet-line" data-testid="phone-leads">
            {W.leads(code.leads, code.expiresAtMs)}
          </p>
          {code.marksOn !== undefined && (
            <p className="phone-sheet-line" data-testid="phone-marks">
              {OWN_MARK_WORDS.onceJoined(code.marksOn)}
            </p>
          )}
          {!forPhone && (
            <p className="phone-sheet-line" data-testid="phone-elsewhere">
              {W.elsewhere}
            </p>
          )}
          <div className="b-actions phone-sheet-foot">
            <CopyCode link={code.link} />
            {newCode(false)}
          </div>
        </>
      )}
      {screen === "app" && (
        <>
          <PhoneQr text={TESTFLIGHT} label={MACHINES_WORDS.downloadQr} />
          <p className="phone-sheet-line">{MACHINES_WORDS.scanDownload}</p>
          <p className="phone-sheet-line">{MACHINES_WORDS.testFlightFirst}</p>
        </>
      )}
      {content === "code" && (
        <div className="phone-sheet-app" data-testid="phone-get-app">
          {app ? (
            <span>{W.haveApp}</span>
          ) : (
            <span>
              {W.noApp}{" "}
              <a href={TESTFLIGHT} target="_blank" rel="noopener noreferrer">
                {W.getApp}
              </a>
            </span>
          )}
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => {
              setApp(!app);
              // Back to a code that ran out meanwhile: a new one, with no other press.
              if (app && expired && !making) onNewCode();
            }}
          >
            {app ? W.showCode : W.showApp}
          </button>
        </div>
      )}
      {screen === "expired" && (
        <>
          <p className="phone-sheet-line" role="status" data-testid="phone-expired">
            {W.expired}
          </p>
          <div className="b-actions phone-sheet-foot">{newCode(true)}</div>
        </>
      )}
      {screen === "joined" && joined && (
        <>
          <JoinedPanel
            phone={joined}
            machine={machine}
            marksOn={code.marksOn}
            wifi={code.leads.kind === "wifi" ? W.joinedWifi(machine, tailscale) : null}
            removal={removal}
            onRemove={() => {
              // Asked first once; after a failure, Try again removes at once.
              if (removal === "failed") remove(joined);
              else if (removal === null) setAsking(true);
            }}
            onDone={onClose}
          />
          {asking && (
            <RemoveAsk
              name={joined.name}
              onCancel={() => setAsking(false)}
              onRemove={() => {
                setAsking(false);
                remove(joined);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * Panel 2: the phone that joined, with Remove and Done. A removal that failed says so in place of
 * the fine line, and Remove becomes Try again.
 */
export function JoinedPanel({
  phone,
  machine,
  marksOn,
  wifi = null,
  removal,
  onRemove,
  onDone,
}: {
  phone: JoinedPhone;
  machine: string;
  /** As its code had it (`ShownPhoneCode`). */
  marksOn?: string | undefined;
  /** Where a phone that joined over Wi-Fi can't reach it. */
  wifi?: string | null;
  removal: "removing" | "failed" | null;
  onRemove: () => void;
  onDone: () => void;
}) {
  return (
    <>
      <div className="phone-sheet-joined" role="status">
        <span className="phone-sheet-mark" aria-hidden="true">
          <CheckIcon />
        </span>
        <p className="phone-sheet-scan">{W.joined(phone.name)}</p>
        <p className="phone-sheet-line">
          {marksOn === undefined ? W.joinedLine(machine) : OWN_MARK_WORDS.onIPhone(marksOn)}
        </p>
        {wifi !== null && <p className="phone-sheet-line">{wifi}</p>}
      </div>
      {removal === "failed" ? (
        <p className="phone-stop" role="alert" data-testid="phone-remove-failed">
          {W.removeFailed(phone.name)}
        </p>
      ) : (
        <p className="phone-sheet-fine">{W.notYours}</p>
      )}
      <div className="b-actions phone-sheet-foot">
        <button
          type="button"
          className="button"
          data-tone="danger"
          aria-disabled={removal === "removing" || undefined}
          onClick={onRemove}
        >
          {removal === "failed" ? W.tryAgain : W.remove}
        </button>
        <button type="button" className="button" data-variant="primary" onClick={onDone}>
          {W.done}
        </button>
      </div>
    </>
  );
}

/**
 * Panel 6: Remove asks first, because it can't be undone. Drawn beside the sheet, not inside it: the
 * sheet is out of sight while this is open.
 */
function RemoveAsk({
  name,
  onCancel,
  onRemove,
}: {
  name: string;
  onCancel: () => void;
  onRemove: () => void;
}) {
  return createPortal(
    <Dialog
      kind="confirm"
      labelledBy="phone-remove-title"
      describedBy="phone-remove-line"
      onClose={onCancel}
      testId="phone-remove"
      role="alertdialog"
    >
      <div className="b-confirm">
        <h2 id="phone-remove-title" tabIndex={-1}>
          {W.removeTitle(name)}
        </h2>
        <p id="phone-remove-line">{W.removeLine}</p>
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onCancel}>
            {W.cancel}
          </button>
          <button type="button" className="button" data-tone="danger" onClick={onRemove}>
            {W.remove}
          </button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}

/**
 * Settings › Your iPhone, on a Connect a phone row: for each `ask` (a count, 0 for none), makes a
 * code once, only while the row offers Make a code and asks nothing (`ready`), then calls
 * `onAsked`. A row that is busy or stopped is only shown, and says why itself: the ask is dropped
 * either way, so nothing the row does later makes a code without a fresh press.
 */
export function usePressOnAsk(ask: number, ready: boolean, make: () => void, onAsked: () => void) {
  // React runs a mount's effect twice in development: the second must not make another.
  const done = useRef(0);
  useEffect(() => {
    if (ask === 0 || done.current === ask) return;
    done.current = ask;
    if (ready) make();
    onAsked();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);
}
