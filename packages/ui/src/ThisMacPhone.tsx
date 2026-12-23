// Connect a phone on this computer's own engine, over the same Wi-Fi: the phone row on this
// Mac's page in Settings › Machines, the sheet that turns the Wi-Fi on (panel 4, rewritten for the
// same Wi-Fi) and shows its code (`PhoneCodeSheet`), and the Sharing card with Turn off sharing…
// (panels 5 and 6). The host turns it on, makes the code and turns sharing off; the code is in
// this sheet's state alone while it is open, and its pin only inside its link.

import type { ConnectionState, HostInfo, KeyMissing, PhoneWifiCode } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMachineChange } from "./machine-change.ts";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { KEY_WORDS, keyLine, MakeNewKey, ownsEngine } from "./EngineKey.tsx";
import { ChevronIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { machineName } from "./format.ts";
import { isTailscaleHost } from "./OtherComputer.tsx";
import {
  PhoneCodeSheet,
  PhoneSheetHead,
  usePressOnAsk,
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
  addressFold: "Have a secure address?",
  addressField: (here: string) => `A secure address for ${here}, if you have one`,
  addressRule: (here: string) => `It must start with https:// and lead to ${here}.`,
  addressFailed: "Couldn't make a code for your phone. Press Try again.",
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
  return ownsEngine(info, connection) && connection.lan !== undefined;
}

/** This computer, as the code's line names it: its name as shown, else "this Mac". */
export const computerName = (connection: ConnectionState) =>
  shownComputer(connection.gatewayName ?? "") || connection.computer || "this Mac";

/** What the sheet shows: the Wi-Fi to turn on, as it turns on, why it couldn't, or the code. */
export type WifiScreen =
  | { kind: "offer" }
  | { kind: "turning" }
  | { kind: "problem"; answer: Exclude<PhoneWifiCode, { kind: "made" }> }
  /** `host`: the secure address the person typed, for a code that leads there. */
  | { kind: "made"; code: Extract<PhoneWifiCode, { kind: "made" }>; host?: string };

/**
 * Why the Wi-Fi is on and doesn't listen, as the engine already says it to its owner: its port taken
 * by another program, its key gone or unreadable, or anything else. Null while it listens, while it is off, or with no reason.
 */
export function knownProblem(
  lan: ConnectionState["lan"],
): Exclude<PhoneWifiCode, { kind: "made" }> | null {
  if (!lan?.on || lan.listening || lan.reason === undefined) return null;
  if (lan.reason === "no-certificate") return { kind: "no-key", why: "gone" };
  if (lan.reason === "key-unreadable") return { kind: "no-key", why: "unreadable" };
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
  if (answer.kind === "no-key") return keyLine(answer);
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

/**
 * Whose a phone's code sheet is (F-506): the engine verified, the address and the connection to it,
 * the manage grant, and the machine. A change of any of them closes the whole sheet, its question
 * and any code still being made, and nothing begun before it is taken after, even back on the same
 * one (`useMachineChange`); a fresh press makes a fresh sheet. The row's Make a code stays as it is.
 */
export const phoneSheetKey = (connection: ConnectionState, machine: string) =>
  JSON.stringify([
    connection.gatewayId,
    connection.target,
    connection.hello,
    connection.canManage,
    machine,
  ]);

/**
 * The row that makes a phone's code, as a whole: the same through a new welcome from the same
 * engine, so its Make a code keeps focus; another engine, address, grant or machine is another row.
 */
export const phoneRowKey = (connection: ConnectionState, machine: string) =>
  JSON.stringify([connection.gatewayId, connection.target, connection.canManage, machine]);

/**
 * The phone that joined with the code on a sheet (F-506): named by the engine's notice for that
 * code, then kept by the phone's id through notices for other codes, which name only the newest
 * phone. Held while the sheet is open, and only the code's id with the phone's id and name: never
 * the code. Another code, or a closed sheet (it unmounts), lets it go.
 */
export function useJoinedPhone(
  joined: ConnectionState["joined"],
  codeId: string | undefined,
): JoinedPhone | null {
  const [kept, setKept] = useState<{ codeId: string; phone: JoinedPhone } | null>(null);
  const now = joinedWith(joined, codeId);
  const held = kept !== null && kept.codeId === codeId ? kept.phone : null;
  const phone = now ?? held;
  if (
    codeId !== undefined &&
    (phone === null
      ? kept !== null
      : kept?.codeId !== codeId ||
        kept.phone.deviceId !== phone.deviceId ||
        kept.phone.name !== phone.name)
  )
    setKept(phone === null ? null : { codeId, phone });
  return phone;
}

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
 * Settings › Machines, this Mac's page: Connect a phone. With the Wi-Fi listening its button makes
 * the code, then opens the sheet on it; else the sheet opens on the Wi-Fi to turn on, or on why it
 * doesn't listen.
 */
export function ThisMacPhoneCards({
  connection,
  owner,
  ask,
  onAsked,
}: {
  connection: ConnectionState;
  /** Whose the sheet is (`phoneSheetKey`): another closes it, and drops a code being made. */
  owner: string;
  /** Settings › Your iPhone's press (`usePressOnAsk`). */
  ask: number;
  onAsked: () => void;
}) {
  const makeCode = useWifiCode();
  const [making, setMaking] = useState(false);
  const [opened, setOpened] = useState<WifiScreen | null>(null);
  const stillOwned = useMachineChange(owner, () => {
    setMaking(false);
    setOpened(null);
  });
  const press = () => {
    if (making) return;
    if (connection.lan?.listening !== true) {
      const problem = knownProblem(connection.lan);
      return setOpened(problem ? { kind: "problem", answer: problem } : { kind: "offer" });
    }
    setMaking(true);
    const still = stillOwned;
    void makeCode().then((screen) => {
      if (!still()) return;
      setMaking(false);
      setOpened(screen);
    });
  };
  usePressOnAsk(ask, !making, press, onAsked);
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
 * Settings › Machines, this Mac's page, under Connect a phone: Sharing while the Wi-Fi is on, each
 * way in its own line. On and not listening, the Wi-Fi's line says so in grey, with why when the
 * engine says it.
 */
export function ThisMacSharing({ connection }: { connection: ConnectionState }) {
  const bridge = useBridge();
  const [askingOff, setAskingOff] = useState(false);
  const [turning, setTurning] = useState(false);
  const [askingKey, setAskingKey] = useState(false);
  const here = connection.computer ?? "this Mac";
  if (!connection.lan?.on) return null;
  const listening = connection.lan.listening;
  const problem = knownProblem(connection.lan);
  const offButton = (
    <button type="button" className="button" data-tone="danger" onClick={() => setAskingOff(true)}>
      {WIFI_WORDS.turnOff}
    </button>
  );
  const turnOn = () => {
    if (turning) return;
    setTurning(true);
    // Its answer is in the shell: listening, or why not, which the line says.
    void bridge.invoke({ type: "phoneWifiOn" }).finally(() => setTurning(false));
  };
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
          {listening && offButton}
        </div>
        {/* Two pills with a long title: under the text, left-aligned, at every width. */}
        {!listening && (
          <div className="settings-card-row other-actions phone-sharing-acts">
            {problem?.kind === "no-key" ? (
              <button type="button" className="button" onClick={() => setAskingKey(true)}>
                {KEY_WORDS.make}
              </button>
            ) : (
              <button
                type="button"
                className="button"
                aria-disabled={turning || undefined}
                onClick={turnOn}
              >
                {WIFI_WORDS.tryAgain}
              </button>
            )}
            {offButton}
          </div>
        )}
      </div>
      {askingOff && <TurnOffSharing here={here} onClose={() => setAskingOff(false)} />}
      {/* The engine listens again by itself once it has one. */}
      {askingKey && <MakeNewKey here={here} onClose={() => setAskingKey(false)} />}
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
  // Whether this sheet is still the one open, for an answer that comes after it closed.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [address, setAddress] = useState<AddressState>(null);
  /** Make a new key's question, open, with what to ask for again once there is one. */
  const [newKey, setNewKey] = useState<{ then: () => void } | null>(null);
  /** A code for the secure address the person typed; the sheet stays on the Wi-Fi while it is made. */
  const askAddress = (text: string) => {
    const mine = ++asked.current;
    setAddress("busy");
    bridge.invoke({ type: "phoneAddressCode", address: text }).then(
      (answer) => {
        if (mine !== asked.current) return;
        setMaking(false);
        if (answer.kind !== "made") return setAddress(answer.kind === "no-key" ? answer : "failed");
        setAddress(null);
        setScreen({ kind: "made", code: answer, host: new URL(text.trim()).host });
      },
      () => mine === asked.current && setAddress("failed"),
    );
  };
  const here = connection.computer ?? "this Mac";
  const code: ShownPhoneCode | null =
    screen.kind === "made"
      ? {
          link: screen.code.link,
          qr: screen.code.link,
          leads:
            screen.host === undefined
              ? { kind: "wifi", computer: computerName(connection) }
              : { kind: isTailscaleHost(screen.host) ? "tailscale" : "address", host: screen.host },
          expiresAtMs: screen.code.expiresAtMs,
        }
      : null;
  const joined = useJoinedPhone(
    connection.joined,
    screen.kind === "made" ? screen.code.codeId : undefined,
  );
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
          machine={machineName(connection)}
          joined={joined}
          making={making}
          // The code stays on screen while the new one is made.
          onNewCode={() => {
            if (screen.kind === "made" && screen.host !== undefined) {
              setMaking(true);
              askAddress(`https://${screen.host}`);
            } else ask(null);
          }}
          onRemove={(phone) =>
            bridge.invoke({ type: "phoneRemove", deviceId: phone.deviceId }).then(
              (answer) => {
                // Only this sheet, while it is open: never one opened since.
                if (answer.kind === "removed" && open.current) onClose();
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
          address={address}
          onTurnOn={() => ask({ kind: "turning" })}
          onAddress={askAddress}
          onNewKey={(then) => setNewKey({ then })}
          onClose={onClose}
        />
      )}
      {newKey && <MakeNewKey here={here} onMade={newKey.then} onClose={() => setNewKey(null)} />}
    </Dialog>
  );
}

/** Panel 4 for the same Wi-Fi: the one way, Turn on, as it turns on, and why it couldn't. */
export function WifiOffer({
  screen,
  here,
  address = null,
  onTurnOn,
  onAddress = () => {},
  onNewKey = () => {},
  onClose,
}: {
  screen: WifiScreen;
  here: string;
  address?: AddressState;
  onTurnOn: () => void;
  onAddress?: (text: string) => void;
  /** Make a new key pressed; `then` asks again for what needed it. */
  onNewKey?: (then: () => void) => void;
  onClose: () => void;
}) {
  const info = useId();
  const [unfolded, setUnfolded] = useState(false);
  const [text, setText] = useState("");
  const turning = screen.kind === "turning";
  const noKey = screen.kind === "problem" && screen.answer.kind === "no-key";
  return (
    <div className="b-confirm other-sheet phone-sheet" data-screen={screen.kind}>
      <PhoneSheetHead onClose={onClose} />
      <p>{WIFI_WORDS.lede(here)}</p>
      <div className="facts settings-card" data-testid="wifi-row">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">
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
              if (noKey) onNewKey(onTurnOn);
              else if (!turning) onTurnOn();
            }}
          >
            {turning
              ? WIFI_WORDS.turningOn
              : noKey
                ? KEY_WORDS.make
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
        <p className="phone-stop" role="alert" data-testid="wifi-problem">
          {problemLine(screen.answer, here)}
        </p>
      )}
      <button
        type="button"
        className="phone-address-toggle"
        aria-expanded={unfolded}
        onClick={() => setUnfolded(!unfolded)}
      >
        {WIFI_WORDS.addressFold}
        <ChevronIcon aria-hidden="true" />
      </button>
      {unfolded && (
        <AddressFields
          here={here}
          text={text}
          state={address}
          onText={setText}
          onMake={() => onAddress(text)}
          onNewKey={() => onNewKey(() => onAddress(text))}
        />
      )}
    </div>
  );
}

/** Whether a typed address is one to ask a code for: `https://` and something after it. */
export const addressReady = (text: string) => /^https:\/\/\S+$/i.test(text.trim());

/** A code for a typed address: being made, or why it couldn't be. */
type AddressState = "busy" | "failed" | KeyMissing | null;

/** Panel 4's typed address, unfolded, as it was: the field, Make a code and its rule. */
export function AddressFields({
  here,
  text,
  state,
  onText,
  onMake,
  onNewKey,
}: {
  here: string;
  text: string;
  state: AddressState;
  onText: (text: string) => void;
  onMake: () => void;
  onNewKey: () => void;
}) {
  const ready = addressReady(text) && state !== "busy";
  const noKey = state !== null && typeof state === "object";
  const press = noKey ? onNewKey : onMake;
  return (
    <div className="phone-address" data-testid="phone-address">
      <div className="other-field">
        <input
          type="url"
          aria-label={WIFI_WORDS.addressField(here)}
          placeholder={WIFI_WORDS.addressField(here)}
          spellCheck={false}
          autoComplete="off"
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && ready) press();
          }}
        />
      </div>
      <div className="b-actions">
        <button
          type="button"
          className="button"
          aria-disabled={!ready || undefined}
          onClick={() => {
            if (ready) press();
          }}
        >
          {state === "busy"
            ? WIFI_WORDS.making
            : noKey
              ? KEY_WORDS.make
              : state === "failed"
                ? WIFI_WORDS.tryAgain
                : WIFI_WORDS.makeCode}
        </button>
      </div>
      <p className="other-fine">{WIFI_WORDS.addressRule(here)}</p>
      {(state === "failed" || noKey) && (
        <p className="phone-stop" role="alert" data-testid="phone-address-failed">
          {noKey ? keyLine(state) : WIFI_WORDS.addressFailed}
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
        <p className="phone-stop" role="alert" data-testid="sharing-off-failed">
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
