// Connect a phone on this computer's own engine, over the same Wi-Fi: Settings › Computer's row,
// the sheet that turns the Wi-Fi on (panel 4, rewritten for the same Wi-Fi) and shows its code
// (`PhoneCodeSheet`), and the Sharing card with Turn off sharing… (panels 5 and 6). The host turns
// it on, makes the code and turns sharing off; the code is in this sheet's state alone while it is
// open, and its pin only inside its link.

import type { ConnectionState, HostInfo, PhoneWifiCode } from "@clawtrate/core";
import { useEffect, useId, useRef, useState } from "react";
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
  problems: {
    "port-taken": (port: number, here: string) =>
      `Another program on ${here} is using port ${port}. Close it, then press Try again.`,
    "no-network": (here: string) =>
      `${sentence(here)} isn't on a Wi-Fi or local network right now. Join one, then press Try again.`,
    failed: "Clawtrate couldn't turn this on. Press Try again.",
  },
  sharing: "Sharing",
  reachable: "Reachable on your Wi-Fi",
  reachableLine: (here: string) => `Phones on the same Wi-Fi as ${here}.`,
  turnOff: "Turn off sharing…",
  turnOffTitle: "Turn off sharing?",
  turnOffLine: (here: string) =>
    `Every phone and other app is removed, and ${here} can no longer be reached from them. Each needs a new setup code afterwards.`,
  turnOffChoice: "Turn off sharing",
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
  /** A code is asked for while the Wi-Fi is already on: nothing new to say until it comes. */
  | { kind: "making" }
  | { kind: "problem"; answer: Exclude<PhoneWifiCode, { kind: "made" }> }
  | { kind: "made"; code: Extract<PhoneWifiCode, { kind: "made" }> };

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

/** Settings › Computer: Connect a phone, which opens the sheet. */
export function ThisMacPhoneCards({ connection }: { connection: ConnectionState }) {
  const [open, setOpen] = useState(false);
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
          onClick={() => setOpen(true)}
        >
          {WIFI_WORDS.makeCode}
        </button>
      </div>
      {open && <ThisMacPhoneSheet connection={connection} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Settings › Computer, last: Sharing while the Wi-Fi is on, each way in its own line. */
export function ThisMacSharing({ connection }: { connection: ConnectionState }) {
  const [askingOff, setAskingOff] = useState(false);
  const here = connection.computer ?? "this Mac";
  if (!connection.lan?.on) return null;
  return (
    <>
      <h4 className="b-group">{WIFI_WORDS.sharing}</h4>
      <div className="facts settings-card" data-testid="this-mac-sharing">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{WIFI_WORDS.reachable}</span>
            <small>{WIFI_WORDS.reachableLine(here)}</small>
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

/** The sheet: the code at once while the Wi-Fi is on, else the Wi-Fi to turn on. */
export function ThisMacPhoneSheet({
  connection,
  onClose,
}: {
  connection: ConnectionState;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const listening = connection.lan?.listening === true;
  const [screen, setScreen] = useState<WifiScreen>(() =>
    listening ? { kind: "making" } : { kind: "offer" },
  );
  // Only the newest ask's answer is taken.
  const asked = useRef(0);
  const ask = (shown: WifiScreen) => {
    const mine = ++asked.current;
    setScreen(shown);
    bridge.invoke({ type: "phoneWifiCode" }).then(
      (answer) => {
        if (mine !== asked.current) return;
        setScreen(
          answer.kind === "made" ? { kind: "made", code: answer } : { kind: "problem", answer },
        );
      },
      () => {
        if (mine === asked.current) setScreen({ kind: "problem", answer: { kind: "failed" } });
      },
    );
  };
  // Opened with the Wi-Fi on, the code is made at once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !listening) return;
    started.current = true;
    ask({ kind: "making" });
    // Once, as the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
          onNewCode={() => ask({ kind: "making" })}
          onRemove={(phone) => {
            void bridge.invoke({ type: "phoneRemove", deviceId: phone.deviceId }).then(
              (answer) => {
                if (answer.kind === "removed") onClose();
              },
              () => {},
            );
          }}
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
      {screen.kind !== "making" && (
        <>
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
        </>
      )}
    </div>
  );
}

/** Panel 6's Turn off sharing, in the table's words: everything Clawtrate added comes down. */
function TurnOffSharing({ here, onClose }: { here: string; onClose: () => void }) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      kind="confirm"
      labelledBy="sharing-off-title"
      describedBy="sharing-off-line"
      onClose={onClose}
      testId="sharing-off"
      role="alertdialog"
    >
      <div className="b-confirm">
        <h2 id="sharing-off-title" tabIndex={-1}>
          {WIFI_WORDS.turnOffTitle}
        </h2>
        <p id="sharing-off-line">{WIFI_WORDS.turnOffLine(here)}</p>
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onClose}>
            {WIFI_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void bridge.invoke({ type: "sharingOff" }).finally(onClose);
            }}
          >
            {WIFI_WORDS.turnOffChoice}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
