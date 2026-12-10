// Connect a phone on this computer's own engine, over the same Wi-Fi: Settings › Computer's row,
// the sheet that turns the Wi-Fi on (panel 4, rewritten for the same Wi-Fi) and shows its code
// (`PhoneCodeSheet`), and the Sharing card with Turn off sharing… (panels 5 and 6). The host turns
// it on, makes the code and turns sharing off; the code is in this sheet's state alone while it is
// open, and its pin only inside its link.

import type { ConnectionState, HostInfo, PhoneWifiCode } from "@clawtrate/core";
import { useId, useRef, useState, type ReactNode } from "react";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import {
  PhoneCodeSheet,
  PhoneSheetHead,
  type JoinedPhone,
  type ShownPhoneCode,
} from "./PhoneCodeSheet.tsx";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const WIFI_WORDS = {
  phone: "Connect a phone",
  phoneLine: "Makes a setup code to scan.",
  makeCode: "Make a code",
  lede: (here: string) => `A phone needs a way to reach ${here}.`,
  row: "On the same Wi-Fi",
  rowLine: (here: string) => `Your phone connects when it's on the same Wi-Fi as ${here}.`,
  rowInfo: (here: string) =>
    `Away from this Wi-Fi your phone can't reach ${here}. With Tailscale it can, from anywhere.`,
  turnOn: "Turn on",
  turningOn: "Turning on…",
  tryAgain: "Try again",
  making: "Making a code…",
  problems: {
    "port-taken": (port: number, here: string) =>
      `Another program on ${here} is using port ${port}. Close it, then press Try again.`,
    "no-network": (here: string) =>
      `${sentence(here)} isn't on a Wi-Fi or local network right now. Join one, then press Try again.`,
    failed: "Clawtrate couldn't turn this on. Press Try again.",
  },
  sharing: "Sharing",
  reachable: "Reachable on your Wi-Fi",
  notReachable: "Not reachable on your Wi-Fi right now.",
  reachableLine: (here: string) => `Phones on the same Wi-Fi as ${here}.`,
  turnOff: "Turn off sharing…",
  turnOffTitle: "Turn off sharing?",
  turnOffLine: (here: string) =>
    `Every phone and other app is removed, and ${here} can no longer be reached from them. Each needs a new setup code afterwards.`,
  turnOffChoice: "Turn off sharing",
  turnOffFailed: "Couldn't turn off sharing. It may still be on. Press Try again.",
  cancel: "Cancel",
} as const;

/**
 * Whether this computer's own engine offers a phone on the same Wi-Fi: the desktop app, as the
 * engine's owner, on its own computer's bots, where the engine can listen on the local network.
 */
export function wifiOffered(
  info: Pick<HostInfo, "kind"> | null | undefined,
  connection: ConnectionState,
): boolean {
  return (
    info?.kind === "desktop" &&
    connection.engine === true &&
    connection.status === "connected" &&
    connection.scopes.includes("owner") &&
    connection.lan !== undefined &&
    !connection.otherComputer?.current
  );
}

/** This computer, as the code's line names it: its name without `.local`, else "this Mac". */
export const computerName = (connection: ConnectionState) =>
  connection.gatewayName?.replace(/\.local\.?$/i, "").trim() || connection.computer || "this Mac";

/** What the sheet shows: the Wi-Fi to turn on, as it turns on, why it couldn't, or the code. */
export type WifiScreen =
  | { kind: "offer" }
  | { kind: "turning" }
  | { kind: "problem"; answer: Exclude<PhoneWifiCode, { kind: "made" }> }
  | { kind: "made"; code: Extract<PhoneWifiCode, { kind: "made" }> };

/**
 * Why the Wi-Fi is on and doesn't listen, as the engine already says it to its owner: its port taken
 * by another program, or anything else. Null while it listens, while it is off, or with no reason.
 */
export function knownProblem(
  lan: ConnectionState["lan"],
): Exclude<PhoneWifiCode, { kind: "made" }> | null {
  if (!lan?.on || lan.listening || lan.reason === undefined) return null;
  return lan.reason === "port-taken" && lan.port !== undefined
    ? { kind: "port-taken", port: lan.port }
    : { kind: "failed" };
}

/** The words of a failure, as the table has them. */
export function problemLine(
  answer: Exclude<PhoneWifiCode, { kind: "made" }>,
  here: string,
): string {
  const words = WIFI_WORDS.problems;
  if (answer.kind === "port-taken") return words["port-taken"](answer.port, here);
  if (answer.kind === "no-network") return words["no-network"](here);
  return words.failed;
}

/** The joined phone for the code on screen: the engine's latest notice, for that code alone. */
export const joinedWith = (
  joined: ConnectionState["joined"],
  codeId: string | undefined,
): JoinedPhone | null =>
  joined !== undefined && codeId !== undefined && joined.codeId === codeId
    ? { deviceId: joined.deviceId, name: joined.name }
    : null;

/** Asks the host for a code for the Wi-Fi: the sheet's screen for its answer, never a rejection. */
function useWifiCode() {
  const bridge = useBridge();
  return (): Promise<WifiScreen> =>
    bridge.invoke({ type: "phoneWifiCode" }).then(
      (answer): WifiScreen =>
        answer.kind === "made" ? { kind: "made", code: answer } : { kind: "problem", answer },
      (): WifiScreen => ({ kind: "problem", answer: { kind: "failed" } }),
    );
}

/**
 * Settings › Computer: Connect a phone. With the Wi-Fi listening its button makes the code, then
 * opens the sheet on it; else the sheet opens on the Wi-Fi to turn on, or on why it doesn't listen.
 */
export function ThisMacPhoneCards({ connection }: { connection: ConnectionState }) {
  const makeCode = useWifiCode();
  const [making, setMaking] = useState(false);
  const [opened, setOpened] = useState<WifiScreen | null>(null);
  const press = () => {
    if (making) return;
    if (connection.lan?.listening !== true) {
      const problem = knownProblem(connection.lan);
      return setOpened(problem ? { kind: "problem", answer: problem } : { kind: "offer" });
    }
    setMaking(true);
    void makeCode().then((screen) => {
      setMaking(false);
      setOpened(screen);
    });
  };
  return (
    <PhoneRow making={making} onPress={press}>
      {opened && (
        <ThisMacPhoneSheet
          connection={connection}
          initial={opened}
          onClose={() => setOpened(null)}
        />
      )}
    </PhoneRow>
  );
}

/** The Connect a phone row: Make a code, which reads "Making a code…" while one is made. */
export function PhoneRow({
  making,
  onPress,
  children,
}: {
  making: boolean;
  onPress: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="facts settings-card" data-testid="this-mac-phone">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title" id="this-mac-phone-title">
            {WIFI_WORDS.phone}
          </span>
          <small>{WIFI_WORDS.phoneLine}</small>
        </span>
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-describedby="this-mac-phone-title"
          aria-disabled={making || undefined}
          onClick={onPress}
        >
          {making ? WIFI_WORDS.making : WIFI_WORDS.makeCode}
        </button>
      </div>
      {children}
    </div>
  );
}

/**
 * Settings › Computer, last: Sharing while the Wi-Fi is on, each way in its own line. On and not
 * listening, the Wi-Fi's line says so in grey, with why when the engine says it.
 */
export function ThisMacSharing({ connection }: { connection: ConnectionState }) {
  const [askingOff, setAskingOff] = useState(false);
  const here = connection.computer ?? "this Mac";
  if (!connection.lan?.on) return null;
  const listening = connection.lan.listening;
  const problem = knownProblem(connection.lan);
  return (
    <>
      <h4 className="b-group">{WIFI_WORDS.sharing}</h4>
      <div className="facts settings-card" data-testid="this-mac-sharing">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span
              className="settings-card-title other-wrap"
              data-state={listening ? undefined : "not-listening"}
            >
              {listening ? WIFI_WORDS.reachable : WIFI_WORDS.notReachable}
            </span>
            {listening ? (
              <small>{WIFI_WORDS.reachableLine(here)}</small>
            ) : (
              problem && <small>{problemLine(problem, here)}</small>
            )}
          </span>
          <button
            type="button"
            className="button"
            data-tone="danger"
            onClick={() => setAskingOff(true)}
          >
            {WIFI_WORDS.turnOff}
          </button>
        </div>
      </div>
      {askingOff && <TurnOffSharing here={here} onClose={() => setAskingOff(false)} />}
    </>
  );
}

/** The sheet, opened on `initial`: the code, the Wi-Fi to turn on, or why it couldn't. */
export function ThisMacPhoneSheet({
  connection,
  initial,
  onClose,
}: {
  connection: ConnectionState;
  initial: WifiScreen;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const makeCode = useWifiCode();
  const [screen, setScreen] = useState<WifiScreen>(initial);
  const [making, setMaking] = useState(false);
  // Only the newest ask's answer is taken.
  const asked = useRef(0);
  const ask = (shown: WifiScreen | null) => {
    const mine = ++asked.current;
    if (shown) setScreen(shown);
    else setMaking(true);
    void makeCode().then((next) => {
      if (mine !== asked.current) return;
      setMaking(false);
      setScreen(next);
    });
  };
  const here = connection.computer ?? "this Mac";
  const code: ShownPhoneCode | null =
    screen.kind === "made"
      ? {
          link: screen.code.link,
          qr: screen.code.link,
          leads: { kind: "wifi", computer: computerName(connection) },
          expiresAtMs: screen.code.expiresAtMs,
        }
      : null;
  const joined = screen.kind === "made" ? joinedWith(connection.joined, screen.code.codeId) : null;
  return (
    <Dialog
      kind="confirm"
      labelledBy="phone-sheet-title"
      onClose={onClose}
      testId="this-mac-phone-sheet"
    >
      {code ? (
        <PhoneCodeSheet
          code={code}
          joined={joined}
          making={making}
          // The code stays on screen while the new one is made.
          onNewCode={() => ask(null)}
          onRemove={(phone) =>
            bridge.invoke({ type: "phoneRemove", deviceId: phone.deviceId }).then(
              (answer) => {
                if (answer.kind === "removed") onClose();
                return answer.kind;
              },
              () => "failed" as const,
            )
          }
          onClose={onClose}
        />
      ) : (
        <WifiOffer
          screen={screen}
          here={here}
          onTurnOn={() => ask({ kind: "turning" })}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

/** Panel 4 for the same Wi-Fi: the one way, Turn on, as it turns on, and why it couldn't. */
export function WifiOffer({
  screen,
  here,
  onTurnOn,
  onClose,
}: {
  screen: WifiScreen;
  here: string;
  onTurnOn: () => void;
  onClose: () => void;
}) {
  const info = useId();
  const turning = screen.kind === "turning";
  return (
    <div className="b-confirm other-sheet phone-sheet" data-screen={screen.kind}>
      <PhoneSheetHead onClose={onClose} />
      <p>{WIFI_WORDS.lede(here)}</p>
      <div className="facts settings-card" data-testid="wifi-row">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">
              {WIFI_WORDS.row} <InfoTip id={info} about={WIFI_WORDS.row} />
            </span>
            <small>{WIFI_WORDS.rowLine(here)}</small>
          </span>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-b-focus
            aria-disabled={turning || undefined}
            onClick={() => {
              if (!turning) onTurnOn();
            }}
          >
            {turning
              ? WIFI_WORDS.turningOn
              : screen.kind === "problem"
                ? WIFI_WORDS.tryAgain
                : WIFI_WORDS.turnOn}
          </button>
        </div>
      </div>
      {/* Outside the card, whose rows are each drawn: the note shows only when it is opened. */}
      <InfoCard id={info} block>
        {WIFI_WORDS.rowInfo(here)}
      </InfoCard>
      {screen.kind === "problem" && (
        <p className="form-error" role="alert" data-testid="wifi-problem">
          {problemLine(screen.answer, here)}
        </p>
      )}
    </div>
  );
}

/**
 * Panel 6's Turn off sharing, in the table's words: everything Clawtrate added comes down. It
 * closes once sharing is off; when it couldn't, it stays and says so, with Try again.
 */
function TurnOffSharing({ here, onClose }: { here: string; onClose: () => void }) {
  const bridge = useBridge();
  const [state, setState] = useState<"asking" | "busy" | "failed">("asking");
  const turnOff = () => {
    if (state === "busy") return;
    setState("busy");
    bridge.invoke({ type: "sharingOff" }).then(
      (answer) => (answer.kind === "off" ? onClose() : setState("failed")),
      () => setState("failed"),
    );
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="sharing-off-title"
      describedBy="sharing-off-line"
      onClose={onClose}
      testId="sharing-off"
      role="alertdialog"
    >
      <TurnOffSharingBody here={here} state={state} onCancel={onClose} onTurnOff={turnOff} />
    </Dialog>
  );
}

/** The confirmation's content: what it asks, and after a failure what happened, with Try again. */
export function TurnOffSharingBody({
  here,
  state,
  onCancel,
  onTurnOff,
}: {
  here: string;
  state: "asking" | "busy" | "failed";
  onCancel: () => void;
  onTurnOff: () => void;
}) {
  return (
    <div className="b-confirm">
      <h2 id="sharing-off-title" tabIndex={-1}>
        {WIFI_WORDS.turnOffTitle}
      </h2>
      <p id="sharing-off-line">{WIFI_WORDS.turnOffLine(here)}</p>
      {state === "failed" && (
        <p className="form-error" role="alert" data-testid="sharing-off-failed">
          {WIFI_WORDS.turnOffFailed}
        </p>
      )}
      <div className="b-actions">
        <button type="button" className="button" data-b-focus onClick={onCancel}>
          {WIFI_WORDS.cancel}
        </button>
        <button
          type="button"
          className="button"
          data-tone="danger"
          aria-disabled={state === "busy" || undefined}
          onClick={onTurnOff}
        >
          {state === "failed" ? WIFI_WORDS.tryAgain : WIFI_WORDS.turnOffChoice}
        </button>
      </div>
    </div>
  );
}
