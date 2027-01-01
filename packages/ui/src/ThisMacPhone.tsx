// Connect a phone on this computer's own engine, over the same Wi-Fi or with Tailscale: the phone
// row on This Mac's or This PC's page in Settings › Machines, the sheet that turns a way on (panel
// 4, rewritten for the same Wi-Fi, with Tailscale beside it where the engine has a tunnel) and
// shows its code (`PhoneCodeSheet`), and the Sharing card with Turn off Tailscale… and Turn off
// sharing… (panels 5 and 6). The host turns each on, makes the code and turns them off; the code is
// in this sheet's state alone while it is open, and its pin only inside its link.

import type {
  ClawtrateBridge,
  ConnectionState,
  HostInfo,
  KeyMissing,
  PhoneWifiCode,
  TailscaleOff,
  TailscaleProblem,
  TunnelState,
  WifiProblem,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { PAIRED_LINES } from "@clawtrate/engine/paired-words";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { composing } from "./held-keys.ts";
import { useMachineChange } from "./machine-change.ts";
import { useBridge } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import {
  askedAgain,
  KEY_WORDS,
  keyLine,
  keyUnreadable,
  MakeNewKey,
  ownsEngine,
} from "./EngineKey.tsx";
import { ChevronIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { machineName } from "./format.ts";
import { isTailscaleHost } from "./OtherComputer.tsx";
import {
  marksOnOf,
  PhoneCodeSheet,
  PHONE_SHEET_WORDS,
  PhoneSheetHead,
  usePressOnAsk,
  type JoinedPhone,
  type ShownPhoneCode,
} from "./PhoneCodeSheet.tsx";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const WIFI_WORDS = {
  phone: "Connect a phone or computer",
  phoneLine: "Makes a setup code to scan or copy.",
  makeCode: "Make a code",
  lede: (here: string) => `It needs a way to reach ${here}.`,
  row: "On the same Wi-Fi",
  rowLine: (here: string) => `Connects when it's on the same Wi-Fi as ${here}.`,
  rowInfo: (here: string) =>
    `Away from this Wi-Fi it can't reach ${here}. With Tailscale it can, from anywhere.`,
  turnOn: "Turn on",
  turningOn: "Turning on…",
  tryAgain: "Try again",
  making: "Making a code…",
  problems: {
    "port-taken": (port: number, here: string) =>
      `Another program on ${here} is in the way (port ${port}). Quit it, or restart ${here}, then press Try again.`,
    "no-network": (here: string) =>
      `${sentence(here)} isn't on a Wi-Fi or local network right now. Join one, then press Try again.`,
    failed: "Clawtrate couldn't turn this on. Press Try again.",
  },
  sharing: "Sharing",
  reachable: "Reachable on your Wi-Fi",
  notReachable: "Not reachable on your Wi-Fi right now.",
  reachableLine: (here: string) => `Devices on the same Wi-Fi as ${here}.`,
  turnOff: "Turn off sharing…",
  turnOffTitle: PAIRED_LINES.sharingOffTitle,
  turnOffLine: PAIRED_LINES.sharingOffLine,
  turnOffChoice: "Turn off sharing",
  turnOffFailed: "Couldn't turn off sharing. It may still be on. Press Try again.",
  addressFold: "Have a secure address?",
  addressField: (here: string) => `A secure address for ${here}, if you have one`,
  addressRule: (here: string) => `It must start with https:// and lead to ${here}.`,
  addressFailed: "Couldn't make a code. Press Try again.",
  cancel: "Cancel",
} as const;

export const TAILSCALE_WORDS = {
  row: "With Tailscale",
  rowLine: "Connects from anywhere when it uses Tailscale too.",
  rowOn: "It's on, so your devices can connect from anywhere with Tailscale.",
  rowOnNoKey: "It's on, but Clawtrate can't make a code without its key.",
  rowInfo: (here: string) =>
    `Turn on adds one secure address for ${here} to Tailscale. Only devices on your Tailscale network can reach it, and each still needs a setup code. The address stays in Tailscale after you quit Clawtrate, until you turn it off.`,
  turnOn: "Turn on",
  turningOn: "Turning on…",
  makeCode: "Make a code",
  making: "Making a code…",
  tryAgain: "Try again",
  problems: {
    "not-found": (here: string) =>
      `Tailscale isn't installed on ${here}. Install it and sign in, then press Try again.`,
    "not-signed-in": (here: string) => `Tailscale on ${here} isn't signed in.`,
    "not-running": (here: string) => `Tailscale isn't running on ${here}.`,
    "no-https": () => "HTTPS certificates are off for your Tailscale network.",
    version: (here: string) => `Tailscale on ${here} is too old. Update it, then press Try again.`,
    "not-supported": (here: string) => `Clawtrate can't use Tailscale on ${here}.`,
    "no-port": (here: string) =>
      `Tailscale on ${here} already serves something else on ports 443, 8443 and 10000. Free one, then press Try again.`,
    pending: () => "Tailscale is still adding the address. Press Try again in a moment.",
    slow: () => "Tailscale took too long to answer. Press Try again.",
    refused: (here: string) =>
      `Clawtrate on ${here} can't use Tailscale right now. Press Try again.`,
    busy: () => "Clawtrate is still working on your last request. Press Try again in a moment.",
    failed: () => "Clawtrate couldn't reach Tailscale. Press Try again.",
  } satisfies Record<TailscaleProblem, (here: string) => string>,
  reachable: "Reachable with Tailscale",
  reachableLine: "Devices on your Tailscale network.",
  notOurs: "Added outside Clawtrate, so Clawtrate leaves it on.",
  turnOff: "Turn off Tailscale…",
  turnOffTitle: "Turn off Tailscale?",
  turnOffLine: (here: string) =>
    `Devices that connect with Tailscale can't reach ${here} until you turn it on again. They aren't removed.`,
  turnOffChoice: "Turn off",
  turnOffFailed: "Couldn't turn off Tailscale. It may still be on. Press Try again.",
  offPending: "Turning off Tailscale…",
  offPendingLine:
    "Tailscale may still add the address. If it does within two minutes of you turning it on, Clawtrate removes it.",
  left: {
    changed: (here: string) =>
      `The address for ${here} was changed outside Clawtrate, so Clawtrate left it as it is.`,
    "not-ours": (here: string) =>
      `Clawtrate didn't add the address for ${here} in Tailscale, so it left it on.`,
  },
  close: "Close",
} as const;

/**
 * What a screen says of its look at Tailscale as it opens, while it says anything; `slowOn`, too
 * slow where the engine last saw it on. `failed` is the first sentence of the sheet's own failure.
 */
export const TAILSCALE_LOOK_WORDS = {
  checking: "Checking whether Tailscale is on…",
  slow: "Tailscale didn't answer in time, so Clawtrate can't tell whether it's on.",
  slowOn: "Tailscale didn't answer in time, so Clawtrate can't tell whether it's still on.",
  failed: "Clawtrate couldn't reach Tailscale.",
} as const satisfies Record<Exclude<TailscaleLooking, null> | "slowOn", string>;

/** The look's line, where the engine last saw Tailscale `on` or not. */
export const tailscaleLookLine = (looking: Exclude<TailscaleLooking, null>, on: boolean) =>
  looking === "slow" && on ? TAILSCALE_LOOK_WORDS.slowOn : TAILSCALE_LOOK_WORDS[looking];

/** Only certificates open in the browser. A stopped or signed-out client needs the app. */
export function tailscaleOpener(
  reason: TailscaleProblem | undefined,
  bridge: Pick<ClawtrateBridge, "openTailscaleApp" | "openTailscaleCertificates">,
) {
  if (reason === "no-https") return bridge.openTailscaleCertificates;
  if (reason === "not-running" || reason === "not-signed-in") return bridge.openTailscaleApp;
  return undefined;
}

/** The words of a Tailscale failure, as the table has them. */
export const tailscaleLine = (reason: TailscaleProblem, here: string) =>
  TAILSCALE_WORDS.problems[reason](here);

/** Turn off Tailscale's failure: why Tailscale couldn't be reached, else that it may still be on. */
export function tailscaleOffLine(
  answer: Exclude<TailscaleOff, { kind: "off" }>,
  here: string,
): string {
  if (answer.kind === "left") return TAILSCALE_WORDS.left[answer.entry](here);
  if (answer.kind === "pending") return TAILSCALE_WORDS.offPendingLine;
  const { reason } = answer;
  return reason === "failed" || reason === "slow" || reason === "busy" || reason === "refused"
    ? TAILSCALE_WORDS.turnOffFailed
    : tailscaleLine(reason, here);
}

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

/**
 * Whether it offers a phone With Tailscale: the same, where the engine has a tunnel. An engine
 * before it, or one started without it, says nothing of Tailscale, and none is offered.
 */
export function tailscaleOffered(
  info: Pick<HostInfo, "kind"> | null | undefined,
  connection: ConnectionState,
): boolean {
  return (
    ownsEngine(info, connection) &&
    connection.tunnel !== undefined &&
    typeof connection.gatewayId === "string"
  );
}

/** Whether Connect a phone is offered there at all: by either way. */
export const phoneOffered = (
  info: Pick<HostInfo, "kind"> | null | undefined,
  connection: ConnectionState,
) => wifiOffered(info, connection) || tailscaleOffered(info, connection);

/** This computer, as the code's line names it: its name as shown, else "this Mac". */
export const computerName = (connection: ConnectionState) =>
  shownComputer(connection.gatewayName ?? "") || connection.computer || "this Mac";

/** What the sheet shows: the Wi-Fi to turn on, as it turns on, why it couldn't, or the code. */
export type WifiScreen =
  | { kind: "offer" }
  | { kind: "turning" }
  | { kind: "problem"; answer: Exclude<PhoneWifiCode, { kind: "made" }> }
  /**
   * `host`: the secure address the person typed, for a code that leads there; or, with
   * `tailscale`, the address Tailscale serves the engine at.
   */
  | {
      kind: "made";
      code: Extract<PhoneWifiCode, { kind: "made" }>;
      host?: string;
      tailscale?: true;
    };

/**
 * With Tailscale on the sheet: as it is, while its ask is under way, or why it made no code; `no-key`
 * when the engine's key, which a code needs, is gone or can't be read.
 */
export type TailscaleStep =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "problem"; reason: TailscaleProblem }
  | { kind: "no-key"; answer: KeyMissing };

/** Where the sheet opens With Tailscale: on why the engine's last look says it can't, or as it is. */
export function knownTailscale(tunnel: TunnelState | undefined): TailscaleStep {
  if (tunnel === undefined || tunnel.available || tunnel.reason === undefined)
    return { kind: "idle" };
  return { kind: "problem", reason: tunnel.reason };
}

/** How long a screen's look at Tailscale runs before the screen says so: a quick one shows nothing. */
export const TAILSCALE_LOOK_QUIET_MS = 400;
/**
 * How long it runs before the screen says Tailscale didn't answer in time: past the engine's limit
 * for one Tailscale command, 10 seconds, so one that hangs is said once, as the failure it ends in.
 */
export const TAILSCALE_LOOK_SLOW_MS = 12_000;

/**
 * What a screen says of the engine's look at Tailscale: nothing, which is also what a quick look
 * shows; that it is checking; that the look took too long; or that it couldn't read Tailscale.
 */
export type TailscaleLooking = "checking" | "slow" | "failed" | null;

/** Whether `on` has held for `ms` without a break. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!on) {
      setLasted(false);
      return;
    }
    const timer = setTimeout(() => setLasted(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && lasted;
}

/**
 * The Sharing card's and the phone's sheet's look at Tailscale: one as the screen opens, on the
 * engine it shows, which looks unless it just did. Never again by itself, and never from a screen
 * that isn't open. What the look saw comes in the state, as the engine recorded it; this says only
 * how the look goes, and only while the engine's record agrees: too slow while it still looks, and
 * failed while its last look, whoever asked for it, couldn't read Tailscale. A quick look leaves
 * that line where it is until it ends, and a newer look takes the place of both. A
 * host or engine that can't look leaves the screen as it was.
 */
export function useTailscaleLook(connection: ConnectionState): TailscaleLooking {
  const bridge = useBridge();
  const engineId = connection.gatewayId;
  const there = connection.tunnel !== undefined;
  const [asked, setAsked] = useState<"running" | "slow" | null>(null);
  useEffect(() => {
    if (!there || typeof engineId !== "string") return;
    let open = true;
    setAsked("running");
    const slow = setTimeout(
      () => setAsked((now) => (now === "running" ? "slow" : now)),
      TAILSCALE_LOOK_SLOW_MS,
    );
    // What it saw, or that it couldn't, is in the state; the answer only ends it.
    const settle = () => {
      if (!open) return;
      clearTimeout(slow);
      setAsked(null);
    };
    bridge.invoke({ type: "phoneTailscaleLook", engineId }).then(settle, settle);
    return () => {
      open = false;
      clearTimeout(slow);
    };
  }, [bridge, there, engineId]);
  // The engine's own look counts too, such as its first.
  const tunnel = connection.tunnel;
  const running = asked === "running" || tunnel?.looking === true;
  const long = useLasting(running, TAILSCALE_LOOK_QUIET_MS);
  if (asked === "slow" && tunnel?.looking === true) return "slow";
  if (long) return "checking";
  return tunnel?.available === false && tunnel.reason === "failed" ? "failed" : null;
}

/** Whether what had the keyboard went, and nothing took it since. */
const focusNowhere = () =>
  document.activeElement === null || document.activeElement === document.body;

/** The host a code's link names, for the sheet's line under it. */
export const linkHost = (link: string) =>
  new URLSearchParams(link.slice(link.indexOf("?") + 1)).get("host") ?? "";

/**
 * Why the Wi-Fi is on and doesn't listen, as the engine already says it to its owner: its port taken
 * by another program, its key gone or unreadable, or anything else. Null while it listens, while it
 * is off, or with no reason.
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
 * Settings › Machines, this computer's page: Connect a phone. With the Wi-Fi listening and no
 * Tailscale to offer beside it, its button makes the code, then opens the sheet on it; else the
 * sheet opens on the ways to turn on, or on why the Wi-Fi doesn't listen.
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
  const [opened, setOpened] = useState<WifiScreen | "recorded" | null>(null);
  /** Opened from Settings › Your iPhone, where only a phone is meant. */
  const [forPhone, setForPhone] = useState(false);
  const stillOwned = useMachineChange(owner, () => {
    setMaking(false);
    setOpened(null);
  });
  const press = () => {
    if (making) return;
    if (connection.lan?.listening !== true || connection.tunnel !== undefined)
      return setOpened("recorded");
    setMaking(true);
    const still = stillOwned;
    void makeCode().then((screen) => {
      if (!still()) return;
      setMaking(false);
      setOpened(screen);
    });
  };
  const pressFor = (phone: boolean) => {
    if (!making) setForPhone(phone);
    press();
  };
  usePressOnAsk(ask, !making, () => pressFor(true), onAsked);
  return (
    <PhoneRow making={making} onPress={() => pressFor(false)}>
      {opened && (
        <ThisMacPhoneSheet
          connection={connection}
          initial={opened}
          forPhone={forPhone}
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
          <span className="settings-card-title other-wrap" id="this-mac-phone-title">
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
 * Settings › Machines, this computer's page, under Connect a phone: Sharing while the Wi-Fi or
 * Tailscale is on, each way in its own line. On and not listening, the Wi-Fi's line says so in grey,
 * with why when the engine says it. Turn off Tailscale… takes only that way down; Turn off
 * sharing… removes every device.
 */
export function ThisMacSharing({ connection }: { connection: ConnectionState }) {
  const bridge = useBridge();
  const [askingOff, setAskingOff] = useState(false);
  const [askingTailscale, setAskingTailscale] = useState(false);
  const [turning, setTurning] = useState(false);
  const [askingKey, setAskingKey] = useState(false);
  const here = connection.computer ?? "this Mac";
  const wifi = connection.lan?.on === true;
  // Shown while Tailscale may still add the address after Turn off, too: it isn't off yet.
  const tunnel =
    connection.tunnel?.on === true || connection.tunnel?.offPending === true
      ? connection.tunnel
      : null;
  const listening = connection.lan?.listening === true;
  const known = knownProblem(connection.lan);
  // What a failed Try again was answered, until the engine's own reason is another: the answer comes
  // a moment before it, and the old reason must not be said again meanwhile. One that stays the same
  // is the one that was tried again.
  const [answered, setAnswered] = useState<{ over: string | undefined; why: WifiProblem } | null>(
    null,
  );
  if (answered !== null && answered.over !== connection.lan?.reason) setAnswered(null);
  const problem = known && (answered?.why ?? known);
  const unreadable = keyUnreadable(problem);
  const gone = problem?.kind === "no-key" && !unreadable;
  // The tries that failed. Each says its answer aloud, in a new element, so the same one is said
  // again; not as the page opens, nor while a try asks, when the sentence stays where it is.
  const [failures, setFailures] = useState(0);
  const title = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  // The button pressed goes once the Wi-Fi is on, and Make a new key once the key can be read: the
  // card's first line then has the keyboard's place.
  useEffect(() => {
    if (unreadable || !pressed.current) return;
    if (listening) pressed.current = false;
    if (focusNowhere()) title.current?.focus({ preventScroll: true });
  }, [listening, unreadable]);
  // While the look runs long, or when it couldn't tell, Tailscale's line says so, on or off,
  // except while Turn off still waits: its own line stays.
  const looking = useTailscaleLook(connection);
  const lookLine = looking === null ? null : tailscaleLookLine(looking, tunnel !== null);
  const offButton = (
    <button type="button" className="button" data-tone="danger" onClick={() => setAskingOff(true)}>
      {WIFI_WORDS.turnOff}
    </button>
  );
  const turnOn = () => {
    if (turning) return;
    pressed.current = true;
    setTurning(true);
    void bridge
      .invoke({ type: "phoneWifiOn" })
      .then(
        (answer) => {
          // The engine says next that it is on: nothing is said before.
          if (answer.kind === "on" || answer.kind === "no-network") return;
          setAnswered({ over: connection.lan?.reason, why: askedAgain(problem, answer) });
          setFailures((now) => now + 1);
        },
        () => {
          setAnswered(null);
          setFailures((now) => now + 1);
        },
      )
      .finally(() => setTurning(false));
  };
  const askKey = () => {
    if (turning) return;
    pressed.current = true;
    setAskingKey(true);
  };
  const card = (
    <>
      <h4 className="b-group">{WIFI_WORDS.sharing}</h4>
      <div className="facts settings-card" data-testid="this-mac-sharing">
        {wifi && (
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span
                className="settings-card-title other-wrap"
                ref={title}
                tabIndex={-1}
                data-state={listening ? undefined : "not-listening"}
              >
                {listening ? WIFI_WORDS.reachable : WIFI_WORDS.notReachable}
              </span>
              {listening ? (
                <small>{WIFI_WORDS.reachableLine(here)}</small>
              ) : (
                problem && (
                  <small key={failures} role={failures > 0 ? "alert" : undefined}>
                    {problemLine(problem, here)}
                  </small>
                )
              )}
            </span>
            {listening && tunnel === null && offButton}
          </div>
        )}
        {/* Its pills with a long title: under the text, left-aligned, at every width. */}
        {wifi && !listening && (
          <div className="settings-card-row other-actions phone-sharing-acts">
            <button
              type="button"
              className="button"
              aria-disabled={turning || undefined}
              onClick={gone ? askKey : turnOn}
            >
              {turning ? WIFI_WORDS.turningOn : gone ? KEY_WORDS.make : WIFI_WORDS.tryAgain}
            </button>
            {unreadable && (
              <button
                type="button"
                className="button"
                aria-disabled={turning || undefined}
                onClick={askKey}
              >
                {KEY_WORDS.make}
              </button>
            )}
            {tunnel === null && offButton}
          </div>
        )}
        {tunnel?.offPending === true && (
          <div className="settings-card-row" data-testid="tailscale-sharing">
            <span className="settings-card-text">
              <span className="settings-card-title other-wrap">{TAILSCALE_WORDS.offPending}</span>
              <small>{TAILSCALE_WORDS.offPendingLine}</small>
            </span>
          </div>
        )}
        {tunnel !== null && tunnel.offPending !== true && (
          <div className="settings-card-row" data-testid="tailscale-sharing">
            <span className="settings-card-text">
              <span className="settings-card-title other-wrap">
                {looking === "slow" ? TAILSCALE_WORDS.row : TAILSCALE_WORDS.reachable}
              </span>
              <small role={lookLine === null ? undefined : "status"}>
                {lookLine ??
                  (tunnel.ours === false ? TAILSCALE_WORDS.notOurs : TAILSCALE_WORDS.reachableLine)}
              </small>
            </span>
            {tunnel.ours !== false && (
              <button
                type="button"
                className="button"
                aria-disabled={tunnel.working || undefined}
                onClick={() => {
                  if (!tunnel.working) setAskingTailscale(true);
                }}
              >
                {TAILSCALE_WORDS.turnOff}
              </button>
            )}
          </div>
        )}
        {tunnel === null && lookLine !== null && (
          <div className="settings-card-row" data-testid="tailscale-look">
            <span className="settings-card-text">
              <span className="settings-card-title other-wrap">{TAILSCALE_WORDS.row}</span>
              <small role="status">{lookLine}</small>
            </span>
          </div>
        )}
        {/* With Tailscale on, Turn off sharing has a row of its own, apart from either way. */}
        {tunnel !== null && <div className="settings-card-row other-actions">{offButton}</div>}
      </div>
    </>
  );
  return (
    <>
      {(wifi || tunnel !== null || lookLine !== null) && card}
      {/* The shell can hide the card before Turn off reports a failure. */}
      {askingOff && <TurnOffSharing here={here} onClose={() => setAskingOff(false)} />}
      {askingTailscale && (
        <TurnOffTailscale connection={connection} onClose={() => setAskingTailscale(false)} />
      )}
      {/* The engine listens again by itself once it has one. */}
      {askingKey && <MakeNewKey here={here} after={title} onClose={() => setAskingKey(false)} />}
    </>
  );
}

/** A new window listens once it has the engine's state. Repeated presses keep the same sheet. */
export function DeviceMenuSheet({ connection }: { connection: ConnectionState }) {
  const bridge = useBridge();
  const [opened, setOpened] = useState(false);
  useEffect(
    () =>
      bridge.onConnectDevice?.(() => {
        // The same sheet may already be open from this computer's page.
        if (!document.getElementById("phone-sheet-title")) setOpened(true);
      }),
    [bridge],
  );
  return opened ? (
    <ThisMacPhoneSheet
      connection={connection}
      initial="recorded"
      fromMenu
      onClose={() => setOpened(false)}
    />
  ) : null;
}

/**
 * The sheet, opened on `initial`: the code, the ways to turn on, or why the Wi-Fi couldn't.
 * `recorded`: the last two as the engine records them, also as that changes, until the Wi-Fi's
 * first answer here.
 */
export function ThisMacPhoneSheet({
  connection,
  initial,
  fromMenu = false,
  forPhone = false,
  onClose,
}: {
  connection: ConnectionState;
  initial: WifiScreen | "recorded";
  fromMenu?: boolean;
  /** Opened where only a phone is meant (`PhoneCodeSheet`). */
  forPhone?: boolean;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const makeCode = useWifiCode();
  const [shown, setScreen] = useState<WifiScreen | "recorded">(initial);
  const known = knownProblem(connection.lan);
  const recorded: WifiScreen = known ? { kind: "problem", answer: known } : { kind: "offer" };
  const screen = shown === "recorded" ? recorded : shown;
  const [making, setMaking] = useState(false);
  // Until the person's first press, the step is what the engine recorded, and its look over an old
  // reason once it runs long. A quick look leaves the reason where it is.
  const [pressed, setTailscale] = useState<TailscaleStep | null>(null);
  const looking = useTailscaleLook(connection);
  const tailscale: TailscaleStep =
    pressed ??
    (looking === "checking" || looking === "slow"
      ? { kind: "idle" }
      : knownTailscale(connection.tunnel));
  // Only the newest ask's answer is taken.
  const asked = useRef(0);
  const ask = (meanwhile: WifiScreen | null) => {
    const mine = ++asked.current;
    if (meanwhile) setScreen(meanwhile);
    else setMaking(true);
    const before = screen.kind === "problem" ? screen.answer : null;
    void makeCode().then((next) => {
      if (mine !== asked.current) return;
      setMaking(false);
      setScreen(
        next.kind === "problem" ? { ...next, answer: askedAgain(before, next.answer) } : next,
      );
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
  const [typed, setTyped] = useState("");
  /** Make a new key's question, open, with what to ask for again once there is one (`AskNewKey`). */
  const [newKey, setNewKey] = useState<{
    then: () => void;
    after: RefObject<HTMLElement | null>;
  } | null>(null);
  /** A code for the secure address the person typed; the sheet stays on the Wi-Fi while it is made. */
  const askAddress = (text: string) => {
    const mine = ++asked.current;
    setTyped(text);
    setAddress("busy");
    // No code: back to the ways from this address's sheet, so the reason shows under its field.
    const refused = (state: AddressState) => {
      setMaking(false);
      setAddress(state);
      setScreen((now) => (now !== "recorded" && now.kind === "made" ? { kind: "offer" } : now));
    };
    bridge.invoke({ type: "phoneAddressCode", address: text }).then(
      (answer) => {
        if (mine !== asked.current) return;
        if (answer.kind !== "made")
          return refused(answer.kind === "no-key" ? askedAgain(address, answer) : "failed");
        setMaking(false);
        setAddress(null);
        setScreen({ kind: "made", code: answer, host: new URL(text.trim()).host });
      },
      () => mine === asked.current && refused("failed"),
    );
  };
  const engineId = connection.gatewayId;
  /**
   * With Tailscale: its entry turned on, when it isn't, and a code for it, on the engine this sheet
   * was opened for. Nothing is asked again by itself: a failure waits for Try again.
   */
  const askTailscale = () => {
    if (typeof engineId !== "string") return;
    const mine = ++asked.current;
    const before = tailscale.kind === "no-key" ? tailscale.answer : null;
    setTailscale({ kind: "busy" });
    // No code: back to the ways from a Tailscale code's sheet, so the reason shows under its row.
    const refused = (step: Extract<TailscaleStep, { kind: "problem" | "no-key" }>) => {
      setMaking(false);
      setTailscale(step);
      setScreen((now) =>
        now !== "recorded" && now.kind === "made" && now.tailscale ? { kind: "offer" } : now,
      );
    };
    bridge.invoke({ type: "phoneTailscaleCode", engineId }).then(
      (answer) => {
        if (mine !== asked.current) return;
        if (answer.kind === "no-key")
          return refused({ kind: "no-key", answer: askedAgain(before, answer) });
        if (answer.kind !== "made") return refused({ kind: "problem", reason: answer.reason });
        setMaking(false);
        setTailscale({ kind: "idle" });
        setScreen({ kind: "made", code: answer, host: linkHost(answer.link), tailscale: true });
      },
      () => mine === asked.current && refused({ kind: "problem", reason: "failed" }),
    );
  };
  // Only use a way already on. Turning on a listener is a separate choice on this sheet.
  // Claim the initial press once, including when React repeats the mounting effect.
  const started = useRef(false);
  useEffect(() => {
    if (!fromMenu || started.current) return;
    started.current = true;
    if (connection.lan?.listening) ask({ kind: "turning" });
    else if (connection.tunnel?.on && !connection.tunnel.working && !connection.tunnel.offPending)
      askTailscale();
    // A later change of route must never make a code by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const here = connection.computer ?? "this Mac";
  const code: ShownPhoneCode | null =
    screen.kind === "made"
      ? {
          link: screen.code.link,
          qr: screen.code.link,
          leads:
            screen.host === undefined
              ? { kind: "wifi", computer: computerName(connection) }
              : {
                  kind: screen.tailscale || isTailscaleHost(screen.host) ? "tailscale" : "address",
                  host: screen.host,
                },
          expiresAtMs: screen.code.expiresAtMs,
          marksOn: marksOnOf(screen.code, connection),
        }
      : null;
  const joined = useJoinedPhone(
    connection.joined,
    screen.kind === "made" ? screen.code.codeId : undefined,
  );
  // One ask at a time on the sheet: each way's button waits while another is under way.
  const busy = screen.kind === "turning" || tailscale.kind === "busy" || address === "busy";
  const openTailscale = tailscaleOpener(
    tailscale.kind === "problem" ? tailscale.reason : undefined,
    bridge,
  );
  const showingCode = code !== null;
  useEffect(() => {
    if (!openTailscale || busy || showingCode || typeof engineId !== "string") return;
    // Returning from the app or the certificate page only looks. Turning sharing on still takes a press.
    let live = true;
    const look = () => {
      const mine = asked.current;
      void bridge.invoke({ type: "phoneTailscaleLook", engineId }).then(
        (answer) => {
          if (live && answer.kind === "looked" && mine === asked.current) setTailscale(null);
        },
        () => {},
      );
    };
    window.addEventListener("focus", look);
    return () => {
      live = false;
      window.removeEventListener("focus", look);
    };
  }, [bridge, busy, openTailscale, showingCode, engineId]);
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
          tailscale={connection.tunnel !== undefined}
          forPhone={forPhone}
          making={making}
          // The code stays on screen while the new one is made.
          onNewCode={() => {
            if (screen.kind === "made" && screen.tailscale) {
              setMaking(true);
              askTailscale();
            } else if (screen.kind === "made" && screen.host !== undefined) {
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
          forPhone={forPhone}
          here={here}
          address={address}
          typed={typed}
          wifi={connection.lan !== undefined}
          wifiOn={connection.lan?.listening === true}
          busy={busy}
          tailscale={
            connection.tunnel === undefined
              ? undefined
              : {
                  step: tailscale,
                  tunnel: connection.tunnel,
                  looking,
                  onPress: askTailscale,
                  openTailscale,
                }
          }
          onTurnOn={() => ask({ kind: "turning" })}
          onAddress={askAddress}
          onNewKey={(then, after) => setNewKey({ then, after })}
          onClose={onClose}
        />
      )}
      {newKey && (
        <MakeNewKey
          here={here}
          after={newKey.after}
          onMade={newKey.then}
          onClose={() => setNewKey(null)}
        />
      )}
    </Dialog>
  );
}

/**
 * Make a new key pressed: `then` asks again for what needed it, and `after`, its row's main button,
 * has the keyboard once the button that was pressed goes.
 */
type AskNewKey = (then: () => void, after: RefObject<HTMLElement | null>) => void;

/** Under a key that can't be read, whose main button is Try again: the second choice. */
function NewKeyChoice({
  way,
  waits,
  onPress,
}: {
  /** Which of the sheet's ways it goes on with, where there are two. */
  way?: string | undefined;
  waits: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      className="button phone-new-key"
      aria-disabled={waits || undefined}
      aria-label={way && `${KEY_WORDS.make}, ${way}`}
      onClick={() => {
        if (!waits) onPress();
      }}
    >
      {KEY_WORDS.make}
    </button>
  );
}

/**
 * Panel 4 for this computer: the ways to reach it, the same Wi-Fi where the engine can listen there
 * and With Tailscale where it has a tunnel, each with Turn on, as it turns on, and why it couldn't.
 * The first way is the filled button.
 */
export function WifiOffer({
  screen,
  here,
  address = null,
  typed = "",
  wifi = true,
  wifiOn = false,
  busy = false,
  forPhone = false,
  tailscale,
  onTurnOn,
  onAddress = () => {},
  onNewKey = () => {},
  onClose,
}: {
  screen: WifiScreen;
  here: string;
  address?: AddressState;
  /** The address last asked for, there again when the sheet comes back from its code. */
  typed?: string;
  /** Whether the same Wi-Fi is offered, and whether it listens already. */
  wifi?: boolean;
  wifiOn?: boolean;
  /** An ask of the sheet is under way: no button asks another. */
  busy?: boolean;
  /** Opened where only a phone is meant. */
  forPhone?: boolean;
  /**
   * With Tailscale, where the engine has a tunnel: its step, as the engine shows it, what the sheet's
   * look at it says, and the press.
   */
  tailscale?:
    | {
        step: TailscaleStep;
        tunnel: TunnelState;
        looking?: TailscaleLooking;
        onPress: () => void;
        openTailscale?: (() => Promise<boolean>) | undefined;
      }
    | undefined;
  onTurnOn: () => void;
  onAddress?: (text: string) => void;
  onNewKey?: AskNewKey;
  onClose: () => void;
}) {
  const info = useId();
  const tailscaleInfo = useId();
  const [unfolded, setUnfolded] = useState(address !== null);
  const [text, setText] = useState(typed);
  const turning = screen.kind === "turning";
  const wifiMain = useRef<HTMLButtonElement>(null);
  const tailscaleMain = useRef<HTMLButtonElement>(null);
  const unreadable = screen.kind === "problem" && keyUnreadable(screen.answer);
  const noKey = screen.kind === "problem" && screen.answer.kind === "no-key" && !unreadable;
  // Make a new key goes with its reason, also by itself: the row's button has the keyboard then.
  const hadChoice = useRef(false);
  useEffect(() => {
    if (hadChoice.current && !unreadable && focusNowhere())
      wifiMain.current?.focus({ preventScroll: true });
    hadChoice.current = unreadable;
  }, [unreadable]);
  const certificatesOff =
    tailscale?.step.kind === "problem" && tailscale.step.reason === "no-https";
  const wifiInstead = certificatesOff && screen.kind === "offer";
  const wifiWords = turning
    ? wifiOn
      ? WIFI_WORDS.making
      : WIFI_WORDS.turningOn
    : noKey
      ? KEY_WORDS.make
      : screen.kind === "problem"
        ? WIFI_WORDS.tryAgain
        : wifiInstead
          ? "Use Wi-Fi instead"
          : wifiOn
            ? WIFI_WORDS.makeCode
            : WIFI_WORDS.turnOn;
  return (
    <div className="b-confirm other-sheet phone-sheet" data-screen={screen.kind}>
      <PhoneSheetHead
        {...(forPhone && { title: PHONE_SHEET_WORDS.titlePhone })}
        onClose={onClose}
      />
      <p>{WIFI_WORDS.lede(here)}</p>
      {/* The ways, each a row of one card. */}
      <div className="facts settings-card">
        {wifi && (
          <div className="settings-card-row" data-testid="wifi-row">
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
              ref={wifiMain}
              aria-disabled={busy || turning || undefined}
              aria-label={tailscale && !wifiInstead ? `${wifiWords}, Wi-Fi` : undefined}
              onClick={() => {
                if (busy || turning) return;
                if (noKey) onNewKey(onTurnOn, wifiMain);
                else onTurnOn();
              }}
            >
              {wifiWords}
            </button>
          </div>
        )}
        {tailscale && (
          <TailscaleRow
            step={tailscale.step}
            tunnel={tailscale.tunnel}
            unsure={tailscale.looking === "slow"}
            onPress={tailscale.onPress}
            first={!wifi}
            busy={busy}
            infoId={tailscaleInfo}
            main={tailscaleMain}
            onNewKey={() => onNewKey(tailscale.onPress, tailscaleMain)}
          />
        )}
      </div>
      {/* Outside the card, whose rows are each drawn: a note shows only when it is opened. */}
      {wifi && (
        <InfoCard id={info} block>
          {WIFI_WORDS.rowInfo(here)}
        </InfoCard>
      )}
      {tailscale && (
        <InfoCard id={tailscaleInfo} block>
          {TAILSCALE_WORDS.rowInfo(here)}
        </InfoCard>
      )}
      {wifi && screen.kind === "problem" && (
        <p className="phone-stop" role="alert" data-testid="wifi-problem">
          {problemLine(screen.answer, here)}
        </p>
      )}
      {wifi && unreadable && (
        <NewKeyChoice
          way={tailscale && "Wi-Fi"}
          waits={busy}
          onPress={() => onNewKey(onTurnOn, wifiMain)}
        />
      )}
      {/* Until something is asked: while the sheet's look runs long, or when it couldn't tell. */}
      {tailscale?.looking && tailscale.step.kind === "idle" && (
        <p className="phone-stop" role="status" data-testid="tailscale-look">
          {tailscaleLookLine(tailscale.looking, tailscale.tunnel.on)}
        </p>
      )}
      {(tailscale?.step.kind === "problem" || tailscale?.step.kind === "no-key") && (
        <p className="phone-stop" role="alert" data-testid="tailscale-problem">
          {tailscale.step.kind === "no-key"
            ? keyLine(tailscale.step.answer)
            : tailscaleLine(tailscale.step.reason, here)}
        </p>
      )}
      {tailscale?.step.kind === "problem" && tailscale.openTailscale && (
        <OpenTailscale key={tailscale.step.reason} open={tailscale.openTailscale} busy={busy} />
      )}
      {tailscale?.step.kind === "no-key" && keyUnreadable(tailscale.step.answer) && (
        <NewKeyChoice
          way={wifi ? "Tailscale" : undefined}
          waits={busy || tailscale.tunnel.working === true}
          onPress={() => onNewKey(tailscale.onPress, tailscaleMain)}
        />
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
          busy={busy}
          onText={setText}
          onMake={() => onAddress(text)}
          onNewKey={(after) => onNewKey(() => onAddress(text), after)}
        />
      )}
    </div>
  );
}

export function OpenTailscale({ open, busy }: { open: () => Promise<boolean>; busy: boolean }) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button"
        aria-disabled={busy || opening || undefined}
        onClick={async () => {
          if (busy || opening) return;
          setOpening(true);
          setFailed(false);
          setFailed(!(await open().catch(() => false)));
          setOpening(false);
        }}
      >
        Open Tailscale
      </button>
      {failed && (
        <p className="phone-stop" role="alert">
          Clawtrate couldn't open Tailscale.
        </p>
      )}
    </>
  );
}

/**
 * Panel 4's With Tailscale row: Turn on while the engine's look sees no entry serving it, Make a
 * code once one does, Turning on… or Making a code… while its ask is under way, Try again after it
 * made none, also for a key that can't be read, and Make a new key when it is gone. The filled
 * button only when it is the sheet's first way.
 */
function TailscaleRow({
  step,
  tunnel,
  unsure,
  onPress,
  onNewKey,
  first,
  busy,
  infoId,
  main,
}: {
  step: TailscaleStep;
  tunnel: TunnelState;
  /** Tailscale didn't answer in time, so the row doesn't say it's on. */
  unsure: boolean;
  onPress: () => void;
  onNewKey: () => void;
  first: boolean;
  busy: boolean;
  infoId: string;
  main: RefObject<HTMLButtonElement | null>;
}) {
  const noKey = step.kind === "no-key" && !keyUnreadable(step.answer);
  const label =
    step.kind === "busy"
      ? tunnel.on
        ? TAILSCALE_WORDS.making
        : TAILSCALE_WORDS.turningOn
      : noKey
        ? KEY_WORDS.make
        : step.kind === "problem" || step.kind === "no-key"
          ? TAILSCALE_WORDS.tryAgain
          : tunnel.on
            ? TAILSCALE_WORDS.makeCode
            : TAILSCALE_WORDS.turnOn;
  // Its own ask under way, another of the sheet's, or the engine turning its entry on or off for
  // another ask: this one waits.
  const waits = busy || step.kind === "busy" || tunnel.working;
  return (
    <div className="settings-card-row" data-testid="tailscale-row">
      <span className="settings-card-text">
        <span className="settings-card-title other-wrap">
          {TAILSCALE_WORDS.row} <InfoTip id={infoId} about={TAILSCALE_WORDS.row} />
        </span>
        <small>
          {tunnel.offPending === true
            ? TAILSCALE_WORDS.offPendingLine
            : tunnel.on && !unsure
              ? step.kind === "no-key"
                ? TAILSCALE_WORDS.rowOnNoKey
                : TAILSCALE_WORDS.rowOn
              : TAILSCALE_WORDS.rowLine}
        </small>
      </span>
      <button
        type="button"
        className="button"
        data-variant={first ? "primary" : undefined}
        data-b-focus={first || undefined}
        ref={main}
        aria-disabled={waits || undefined}
        aria-label={first ? undefined : `${label}, Tailscale`}
        onClick={() => {
          if (waits) return;
          if (noKey) onNewKey();
          else onPress();
        }}
      >
        {label}
      </button>
    </div>
  );
}

/** Whether a typed address is one to ask a code for: `https://` and something after it. */
export const addressReady = (text: string) => /^https:\/\/\S+$/i.test(text.trim());

/** A code for a typed address: being made, or why it couldn't be. */
type AddressState = "busy" | "failed" | KeyMissing | null;

/**
 * Panel 4's typed address, unfolded, as it was: the field, Make a code and its rule. Enter and
 * Make a code both wait for any pending request on the sheet.
 */
export function AddressFields({
  here,
  text,
  state,
  busy = false,
  onText,
  onMake,
  onNewKey,
}: {
  here: string;
  text: string;
  state: AddressState;
  busy?: boolean;
  onText: (text: string) => void;
  onMake: () => void;
  /** `after`: what has the keyboard once the button that was pressed goes. */
  onNewKey: (after: RefObject<HTMLElement | null>) => void;
}) {
  const main = useRef<HTMLButtonElement>(null);
  const ready = addressReady(text) && state !== "busy" && !busy;
  const noKey = state !== null && typeof state === "object";
  const unreadable = keyUnreadable(state);
  const newKey = () => onNewKey(main);
  const press = noKey && !unreadable ? newKey : onMake;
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
            if (composing(event)) return;
            if (event.key !== "Enter") return;
            // The press is this field's alone, and a held key makes no code (#5578).
            event.preventDefault();
            if (!event.repeat && ready) press();
          }}
        />
      </div>
      <div className="b-actions">
        <button
          type="button"
          className="button"
          ref={main}
          aria-disabled={!ready || undefined}
          onClick={() => {
            if (ready) press();
          }}
        >
          {state === "busy"
            ? WIFI_WORDS.making
            : noKey && !unreadable
              ? KEY_WORDS.make
              : state === "failed" || unreadable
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
      {unreadable && <NewKeyChoice waits={!ready} onPress={newKey} />}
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

/** Turn off Tailscale's question: what it asks, as it turns off, and what came of it. */
export type TailscaleOffStep =
  | { kind: "asking" }
  | { kind: "busy" }
  | { kind: "ended"; answer: Exclude<TailscaleOff, { kind: "off" }> };

/**
 * Turn off Tailscale: only the engine's own entry comes down, and every device stays. It closes
 * once the entry is off; when it couldn't be, it stays and says why, with Try again; when the entry
 * was changed outside Clawtrate or never Clawtrate's, it says so, and leaves it; while Tailscale may
 * still be adding it, it says so, with Close, never that it is off.
 */
function TurnOffTailscale({
  connection,
  onClose,
}: {
  connection: ConnectionState;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [step, setStep] = useState<TailscaleOffStep>({ kind: "asking" });
  const here = connection.computer ?? "this Mac";
  const engineId = connection.gatewayId;
  const open = tailscaleOpener(
    step.kind === "ended" && step.answer.kind === "failed" ? step.answer.reason : undefined,
    bridge,
  );
  useEffect(() => {
    if (!open || typeof engineId !== "string") return;
    const look = () => {
      void bridge.invoke({ type: "phoneTailscaleLook", engineId }).catch(() => {});
    };
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [open, bridge, engineId]);
  const turnOff = () => {
    if (step.kind === "busy" || typeof engineId !== "string") return;
    setStep({ kind: "busy" });
    bridge.invoke({ type: "phoneTailscaleOff", engineId }).then(
      (answer) => (answer.kind === "off" ? onClose() : setStep({ kind: "ended", answer })),
      () => setStep({ kind: "ended", answer: { kind: "failed", reason: "failed" } }),
    );
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="tailscale-off-title"
      describedBy="tailscale-off-line"
      onClose={onClose}
      testId="tailscale-off"
      role="alertdialog"
    >
      <TurnOffTailscaleBody
        open={open}
        here={here}
        step={step}
        onCancel={onClose}
        onTurnOff={turnOff}
      />
    </Dialog>
  );
}

/** Its content: what it asks, then after a failure why, with Try again, or why it left the entry. */
export function TurnOffTailscaleBody({
  open,
  here,
  step,
  onCancel,
  onTurnOff,
}: {
  here: string;
  open?: (() => Promise<boolean>) | undefined;
  step: TailscaleOffStep;
  onCancel: () => void;
  onTurnOff: () => void;
}) {
  // Nothing to try again: the entry was left, or the engine removes it once it shows.
  const left = step.kind === "ended" && step.answer.kind !== "failed";
  return (
    <div className="b-confirm">
      <h2 id="tailscale-off-title" tabIndex={-1}>
        {TAILSCALE_WORDS.turnOffTitle}
      </h2>
      <p id="tailscale-off-line">{TAILSCALE_WORDS.turnOffLine(here)}</p>
      {step.kind === "ended" && (
        <p className="phone-stop" role="alert" data-testid="tailscale-off-ended">
          {tailscaleOffLine(step.answer, here)}
        </p>
      )}
      {open && <OpenTailscale open={open} busy={false} />}
      <div className="b-actions">
        {left ? (
          <button type="button" className="button" data-b-focus onClick={onCancel}>
            {TAILSCALE_WORDS.close}
          </button>
        ) : (
          <>
            <button type="button" className="button" data-b-focus onClick={onCancel}>
              {WIFI_WORDS.cancel}
            </button>
            <button
              type="button"
              className="button"
              data-tone="danger"
              aria-disabled={step.kind === "busy" || undefined}
              onClick={onTurnOff}
            >
              {step.kind === "ended" ? TAILSCALE_WORDS.tryAgain : TAILSCALE_WORDS.turnOffChoice}
            </button>
          </>
        )}
      </div>
    </div>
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
