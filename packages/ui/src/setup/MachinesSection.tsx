// Settings › Machines, on the engine in the desktop app: where the bots live (tagged "Your bots"),
// the computers that run them (`WorkMachines.tsx`), the other machines, Add a machine, and a phone.
// A machine's row opens its page: its state, what its bots run on, a phone, Details, and Remove at
// the end; for one that isn't in use, its state and Switch. A machine is this computer, one added
// over SSH, or one of the computers paired with a setup code.
import {
  BACKGROUND_ENGINE_SAYS,
  type BackgroundEngineDrawn,
  type BotHome,
  type ConnectionState,
  type EngineUpdateState,
  type FoundMachine,
  type KeptMachineEntry,
  type KeyFound,
  type KeyMissing,
  type MarkMissing,
  type MachineCheck,
  type MachineResult,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  removalUnsure,
  wayBack,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isMembers, letsPhonesIn, runsComputer } from "../access.ts";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  marksOnOf,
  PhoneCodeSheet,
  PhoneQr,
  PHONE_SHEET_WORDS,
  TESTFLIGHT,
  usePressOnAsk,
  type ShownPhoneCode,
} from "../PhoneCodeSheet.tsx";
import { ACCESS_WORDS } from "../connections/words.ts";
import { useMachineChange } from "../machine-change.ts";
import {
  phoneOffered,
  phoneRowKey,
  phoneSheetKey,
  ThisMacPhoneCards,
  ThisMacSharing,
  useJoinedPhone,
} from "../ThisMacPhone.tsx";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { BackTo } from "../settings/parts.tsx";
import { homeInside, otherInside } from "../computer-title.ts";
import { BringOverRow } from "../import/BringParts.tsx";
import { restarts } from "../engine-update.ts";
import { atStart, hereOf } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { JoinButtons, JoinWaiting } from "../JoinWait.tsx";
import { notAvailableWords } from "../NotAvailable.tsx";
import {
  AgainFailed,
  againLabel,
  againOf,
  type Again,
  EndedCard,
  MakeNewKeyThere,
  OtherWays,
  SshChoices,
  endedLineOf,
  OtherPhone,
  otherState,
  OTHER_WORDS,
  SavePairing,
  ownCheck,
  THIS_WINDOW,
  useBusyLine,
  useCheckLine,
  useCodeAddUnderWay,
  useCodeAgain,
  useHeldPress,
  useEnterLink,
  useOpenOtherComputer,
  useSetupElsewhere,
  useCancelAgain,
  unreachedWords,
  useTurnedAway,
  WaitCard,
} from "../OtherComputer.tsx";
import { unmarkedListWords } from "../others-chat-words.ts";
import { CommandLine } from "../ConnectScreen.tsx";
import { KEY_WORDS } from "../EngineKey.tsx";
import { requestAgentsPage } from "./agents-page.ts";
import { LetPhonesIn } from "./LetPhonesIn.tsx";
import { OwnMark } from "./OwnMark.tsx";
import { cannotMark } from "./own-mark-words.ts";
import { PairedDevices } from "./PairedDevices.tsx";
import { useComputerName } from "./ComputerName.tsx";
import { BACKGROUND_WORDS, backgroundShown, botsInApp, notYetOf } from "../background-engine.ts";
import { FIRST_RUN_WORDS } from "./first-run-words.ts";
import { LaptopIcon, ServerIcon } from "./machine-icons.tsx";
import { CopiedRow } from "../CopiedCard.tsx";
import { AllowMovesRow, MoveBotsRow } from "./MoveBots.tsx";
import { RemoveAllDevices } from "./RemoveAllDevices.tsx";
import {
  KEY_FOUND,
  MACHINE_WORDS,
  MACHINES_WORDS as W,
  passphraseWords,
  removeFailed,
  type StopWords,
} from "./machine-words.ts";
import { namesNone, opensOnRun, tailscaleName, WhereBotsLive } from "./WhereBotsLive.tsx";
import { engineToForget, forgetComputer, useTypedFor } from "../bots/forget-typed.ts";
import { AddPage, RunWarning, WorkPage, WorkRemoveSheet } from "./WorkMachines.tsx";
import { stopWarning } from "./work-runs.ts";
import { AddComputer, ComputerBots, ComputersList } from "../settings/ComputersPage.tsx";
import { ComputerDetails, MacUse, type ComputerPages } from "../settings/ComputerDetails.tsx";
import { PEOPLE_WORDS } from "../settings/people-words.ts";
import { computersWords } from "../settings/computers-words.ts";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One machine as the section lists it. */
export type Machine = {
  kind: "here" | "ssh" | "code";
  homeId?: string;
  /** What it is called here, with a short code when two share a name. */
  name: string;
  /** Another computer's own name as shown, and the person's for it while they gave one (`BotHome`). */
  ownName?: string;
  called?: string;
  /** For one added over SSH, the name `ssh` reaches it by. */
  target?: string;
  /** Where the bots live: the app works with this one's bots now. */
  current: boolean;
  /** How it connects; null for this computer. */
  how: keyof typeof W.how | null;
  state: "connected" | "trying" | "ended" | "offline" | null;
  /** Its session ended because another engine answers there now. */
  replaced?: true;
  /** Not connected: its engine didn't show its key (`BotHome.keyFound`). */
  keyFound?: KeyFound;
  /** SSH needs this computer's key unlocked. */
  passphrase?: true;
  /** Not connected yet, and still tried after its setup code (`BotHome.connecting`). */
  connecting?: true;
  /** This Mac's background engine, listed beside the app's own (`BotHome.thisMac`). */
  thisMac?: true;
  /** The app's own engine, while this Mac's background engine is listed beside it (#4124). */
  beside?: true;
  /** Its engine's version, while connected (`BotHome.engineVersion`). */
  engineVersion?: string;
  /** Where that engine's own update stands (`BotHome.engineUpdate`). */
  engineUpdate?: EngineUpdateState;
};

/** Its name as a row's title. */
export const titleOf = (machine: Machine) =>
  machine.kind === "here" ? atStart(machine.name) : machine.name;

/** How `ssh` reaches the computer it knows by `name`. */
const sshWay = (name: string, found: readonly FoundMachine[]) =>
  tailscaleName(name, found) ? "tailscale" : "ssh";

/**
 * The focused machine comes first.
 * `platform`: the host's, which names this computer when the connection gives no name.
 */
export function machinesOf(
  connection: ConnectionState,
  found: readonly FoundMachine[],
  platform?: string,
  homes?: BotHome[],
): Machine[] {
  const here = hereOf(connection, platform);
  const kept = keptMachines(connection);
  const onMachine = kept.some((each) => each.current);
  // While an SSH machine is in use, `otherComputer` is that machine.
  const other = onMachine ? null : (connection.otherComputer ?? null);
  const live = otherState(connection);
  const list: Machine[] = [
    { kind: "here", name: here, current: !onMachine && !other?.current, how: null, state: null },
  ];
  for (const each of kept)
    list.push({
      kind: "ssh",
      ...(each.id ? { homeId: each.id } : {}),
      name: each.name,
      target: each.target,
      current: each.current,
      how: sshWay(each.target, found),
      state:
        each.current && live === "connected"
          ? "connected"
          : // One a removal was started on stays as not connected: only Remove is left for it.
            each.revoked || each.unfinished
            ? "ended"
            : each.current
              ? live
              : null,
    });
  if (other)
    list.push({
      kind: "code",
      name: other.name,
      current: other.current,
      how: "code",
      state: other.current ? live : null,
    });
  if (homes?.length && homes.every((home) => home.kind)) {
    // Each SSH machine by its own id; one kept by an earlier host has none.
    const mine = (each: Machine, home: BotHome) =>
      each.kind === home.kind && (each.kind !== "ssh" || !each.homeId || each.homeId === home.id);
    const beside = homes.some((home) => home.thisMac);
    const machines = homes.map((home): Machine => {
      const kind = home.kind!;
      const existing = list.find((each) => mine(each, home));
      const own = home.ownShown ?? home.ownName;
      // One listed past what the window is told of has its own name still: the one ssh knows.
      const target = existing?.target ?? (kind === "ssh" ? home.ownName : undefined);
      return {
        homeId: home.id,
        kind,
        name: home.name,
        ...(own === undefined ? {} : { ownName: own }),
        // One that reads as its own does needs no line under it that says so again.
        ...(home.called === undefined || home.called === own ? {} : { called: home.called }),
        ...(target ? { target } : {}),
        current: home.current,
        how: kind === "code" ? "code" : target ? sshWay(target, found) : null,
        // One whose session ended reads as such by its own record, in use or not.
        state: home.connected
          ? "connected"
          : home.ended || (kind === "ssh" && existing?.state === "ended")
            ? "ended"
            : home.current && existing?.state
              ? existing.state
              : "offline",
        ...(home.replaced && { replaced: home.replaced }),
        ...(home.keyFound && { keyFound: home.keyFound }),
        ...(home.passphrase && { passphrase: true }),
        ...(home.connecting && { connecting: home.connecting }),
        ...(home.thisMac && { thisMac: home.thisMac }),
        ...(kind === "here" && beside && { beside: true as const }),
        ...(home.engineVersion && { engineVersion: home.engineVersion }),
        ...(home.engineUpdate && { engineUpdate: home.engineUpdate }),
      };
    });
    // Removal can stop an SSH machine's client before the machine answers.
    for (const ssh of list)
      if (ssh.kind === "ssh" && !homes.some((home) => mine(ssh, home))) machines.push(ssh);
    return machines.sort((a, b) => Number(b.current) - Number(a.current));
  }
  return [...list.filter((each) => each.current), ...list.filter((each) => !each.current)];
}

/** The machines kept over SSH, each with its id; one an earlier host said has none. */
const keptMachines = (
  connection: ConnectionState,
): (Omit<KeptMachineEntry, "id"> & { id?: string })[] => {
  const machine = connection.machine;
  if (machine?.list) return machine.list;
  return machine?.kept ? [{ ...machine.kept, target: machine.kept.name }] : [];
};

/** A computer's icon: the laptop for this Mac, both its sides (#4124). */
function Mark({ machine }: { machine: Pick<Machine, "kind" | "thisMac"> }) {
  return (
    <span className="other-mark" aria-hidden="true">
      {machine.kind === "here" || machine.thisMac ? <LaptopIcon /> : <ServerIcon />}
    </span>
  );
}

export function Name({ machine }: { machine: Machine }) {
  return (
    <>
      {titleOf(machine)}
      {machine.current && <span className="mh-tag">{W.yourBots}</span>}
    </>
  );
}

/** The state at a row's right end: a dot and its words. */
function State({ tone, children }: { tone?: "ok" | "danger"; children: ReactNode }) {
  return (
    <span className="settings-card-state" data-testid="machine-state">
      <span className="settings-card-dot" data-tone={tone} aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * Where the bots live: the words at its row's end, as the rail's foot says them (`waiting`: the
 * word for the wait's stage while its bots load).
 */
export function stateOf(
  machine: Machine,
  waiting: string | null,
): { tone?: "ok" | "danger"; word: string } | null {
  if (machine.state === "connected") return { tone: "ok", word: W.connectedWord };
  if (machine.keyFound && machine.state !== "ended")
    return { word: KEY_FOUND.list[machine.keyFound] };
  if (machine.passphrase && machine.state !== "ended") return { word: "Passphrase needed" };
  if (machine.state === "trying")
    return waiting === W.notConnected
      ? { tone: "danger", word: W.notConnected }
      : { word: restarts(machine) ? OTHER_WORDS.restartingWord : (waiting ?? OTHER_WORDS.trying) };
  if (machine.state === "offline")
    return {
      word: machine.connecting
        ? OTHER_WORDS.connectingWord
        : restarts(machine)
          ? OTHER_WORDS.restartingWord
          : "Offline",
    };
  if (machine.state === "ended") return { tone: "danger", word: W.notConnected };
  return null;
}

/**
 * A row's state at its end; at phone width it is said in the row's grey line instead (`mh-sub`),
 * so the name has the row's room.
 */
export function listState(machine: Machine, waiting: string | null) {
  const state = stateOf(machine, waiting);
  return (
    state && (
      <span className="mh-end">
        <State {...(state.tone ? { tone: state.tone } : {})}>{state.word}</State>
      </span>
    )
  );
}

/**
 * The same state, after the row's grey line, shown only at phone width. Under a long line (this
 * Mac's background side's, #4124, or one that names its bots) it starts a line of its own, with no
 * separator.
 */
export function SubState({
  machine,
  waiting,
  own = false,
}: {
  machine: Machine;
  waiting: string | null;
  own?: boolean;
}) {
  const state = stateOf(machine, waiting);
  return (
    state && (
      <span className={own ? "mh-sub mh-sub-own" : "mh-sub"}>
        {" "}
        {/* The separator stays with the state when the line wraps. */}
        <span className="mh-sub-word">
          {!own && "· "}
          <span className="settings-card-dot" data-tone={state.tone} aria-hidden="true" />
          {state.word}
        </span>
      </span>
    )
  );
}

export function IPhoneDownload() {
  const [shown, setShown] = useState(false);
  const codeId = useId();
  return (
    <div className="facts settings-card">
      <div className="settings-card-row mh-iphone">
        <a href={TESTFLIGHT} target="_blank" rel="noopener noreferrer">
          {W.iphone}
        </a>
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-controls={codeId}
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
        >
          {shown ? W.hideDownload : W.showDownload}
        </button>
      </div>
      <section id={codeId} className="mh-iphone-code" hidden={!shown}>
        {shown && <PhoneQr text={TESTFLIGHT} label={W.downloadQr} />}
        {W.scanDownload} {W.testFlightFirst}
      </section>
    </div>
  );
}

/** Switch, from a computer's page: the bots live there now. One at a time, until it is answered. */
function useSwitch() {
  const bridge = useBridge();
  const going = useRef(false);
  return (machine: Machine) => {
    if (going.current) return;
    going.current = true;
    const answered = () => {
      going.current = false;
    };
    const asked: Promise<unknown> = machine.homeId
      ? bridge.invoke({ type: "useBotHome", homeId: machine.homeId })
      : bridge.send(
          machine.kind === "ssh"
            ? { type: "machineUse", computer: "machine" }
            : { type: "otherComputerUse", computer: machine.kind === "code" ? "other" : "this" },
        );
    void asked.then(answered, answered);
  };
}

/**
 * The phones row's line, for the computer the bots live on: either side of this Mac is this Mac, and
 * says until when, the app's own beside its background engine and that engine itself (#4124).
 */
export const phonesLineOf = (living: Machine, here: string) =>
  living.beside || living.thisMac
    ? W.phonesWhile(here, living.beside === true)
    : W.phonesLine(living.name);

/**
 * This computer's row's line while the bots shown are another's: beside this Mac's background
 * engine, until when its own work (#4124). Also another computer's, where nothing says the way to
 * reach it: its bots don't stop with this app.
 */
export const hereOffOf = (machine: Machine, connection: ConnectionState) =>
  W.hereOff(
    homeInside(machine),
    machine.kind === "here" && (machine.beside === true || botsInApp(connection)),
  );

/**
 * This computer as a sentence names it: its bot home's name, as the host gives it. Beside this Mac's
 * background engine that name is the row's long one, and a sentence says this Mac as ever (#4124).
 */
export const hereIn = (connection: ConnectionState, platform?: string, homes?: BotHome[]) => {
  const own = homes?.find((home) => home.kind === "here");
  return own !== undefined && !homes!.some((home) => home.thisMac)
    ? own.name
    : hereOf(connection, platform);
};

/** How a computer is reached, as its row's grey line says it; null for this computer. */
export const howLine = (machine: Machine) =>
  machine.thisMac
    ? null
    : machine.homeId && machine.kind === "code"
      ? "Setup code"
      : machine.how === null
        ? null
        : sentence(W.how[machine.how]);

/**
 * The page of a computer that isn't in use: how it is reached, or for this computer until when its
 * bots work, its state word from its own record, and its one button:
 * Switch while it can be switched to, Retry while it is offline, and, for one whose session ended,
 * Connect again (over SSH) or Paste a setup code (`onConnectAgain`), which leaves the computer in
 * use as it is. While that connects it says so, and Connect again can be stopped; while its own
 * Tailscale check (`check`) waits, it says that, with Verify for that check only. One that failed
 * says why, with the button an add gives for it.
 */
function AwayCard({
  machine,
  here,
  connection,
  check,
  again,
  why,
  onConnectAgain,
  onNewKey,
  onInstall,
  nameRow,
}: {
  machine: Machine;
  here: string;
  connection: ConnectionState;
  check: MachineCheck | null;
  again: Again;
  /** Why its session ended, said once it has; null when a removal made here ended it. */
  why: string | null;
  /** Null once Clawtrate was removed there, or may have been: Remove finishes it. */
  onConnectAgain: (() => void) | null;
  /** Make a new key pressed, for one over SSH that has none to show. */
  onNewKey: () => void;
  /** Install again, once Clawtrate isn't there any more. */
  onInstall: () => void;
  nameRow: ReactNode;
}) {
  const bridge = useBridge();
  const switchTo = useSwitch();
  const cancelAgain = useCancelAgain(machine.kind === "code");
  const enterLink = useEnterLink();
  const ended = machine.state === "ended";
  const stopped = ended || machine.keyFound !== undefined;
  const changedKey = machine.keyFound === "other" && again.failed?.checkSsh;
  const failed = stopped && onConnectAgain && !changedKey ? again.failed : null;
  const own = useCheckLine(connection, check);
  // Its check that ended is what failed: said once, with Connect again's own button.
  // One that is connected keeps Switch: only an Add of it asked, and the prompt has its Try again.
  const over = check?.state === "ended" && machine.state === "connected";
  const checked = failed === null && !over ? own : null;
  /** Its engine didn't show its key: it takes the same button, and says why in its own words. */
  const keyed =
    machine.keyFound && !ended && !again.connecting && !checked && !failed
      ? KEY_FOUND.words(
          machine.keyFound,
          homeInside(machine),
          machine.kind === "ssh",
          machine.name,
          here,
        )
      : null;
  const locked =
    machine.state === "offline" && machine.passphrase && !again.connecting && !checked
      ? passphraseWords(homeInside(machine), here)
      : null;
  const problem: StopWords | null = failed ?? locked;
  const command = problem?.code;
  const keyWords: Pick<StopWords, "title" | "others" | "newKey"> | null = problem ?? keyed;
  // This Mac's background side, beside the app's own: what its bots do (#4124).
  const line = machine.thisMac
    ? `${W.keepsWorking}.`
    : machine.kind === "here"
      ? `${hereOffOf(machine, connection)}.`
      : howLine(machine);
  const state =
    (checked && check?.state === "waiting") || again.connecting
      ? { word: OTHER_WORDS.connectingWord }
      : stateOf(machine, null);
  const switchable =
    machine.state === "connected" || (machine.homeId === undefined && machine.state === null);
  // Each by its label: a button that says something else is another button, and never takes the
  // press or the focus of the one before.
  const button = (label: string, press: () => void, name?: string) => (
    <button
      key={label}
      type="button"
      className="button"
      data-size="sm"
      {...(name === undefined ? {} : { "aria-label": name })}
      onClick={press}
    >
      {label}
    </button>
  );
  const main = checked
    ? button(checked.label, checked.press)
    : again.connecting
      ? null
      : stopped
        ? onConnectAgain &&
          (machine.kind === "code"
            ? button(OTHER_WORDS.pasteCode, onConnectAgain)
            : button(
                againLabel(failed),
                failed?.button === "installAgain" ? onInstall : onConnectAgain,
              ))
        : machine.state === "offline" && machine.homeId
          ? !restarts(machine) &&
            button(
              locked ? MACHINE_WORDS.checkAgain : "Retry",
              () => void bridge.send({ type: "retryBotHome", homeId: machine.homeId! }),
            )
          : switchable
            ? button(W.switch, () => switchTo(machine), `${W.switch} to ${homeInside(machine)}`)
            : null;
  // Beside Cancel, or under why it failed, the buttons have a row of their own.
  const under = again.cancels || problem !== null || keyed !== null;
  return (
    <div className="facts settings-card" data-testid="machine-away">
      <div className="settings-card-row mh-away">
        <span className="settings-card-text">
          {(keyed || line) && (
            <span
              className={`settings-card-title${keyed || machine.kind === "here" ? " other-wrap" : ""}`}
            >
              {keyed?.title ?? line}
            </span>
          )}
          {checked && <small>{checked.line}</small>}
          {/* Only of a session its engine ended: one that can't be reached is offline. */}
          {ended && why !== null && !checked && !failed && !again.connecting && (
            <small>{why}</small>
          )}
          {keyed && <small>{keyed.line}</small>}
          {problem && <AgainFailed words={problem} />}
        </span>
        <span className="mh-away-end">
          {state ? (
            <State {...("tone" in state && state.tone ? { tone: state.tone } : {})}>
              {state.word}
            </State>
          ) : (
            // Plain words: nothing is known of its connection while the app isn't working with it.
            <span className="settings-card-state" data-testid="machine-state">
              {W.notInUse}
            </span>
          )}
          {!under && main}
        </span>
      </div>
      {command && (
        <div className="other-code">
          <CommandLine command={command} label="Copy command" />
        </div>
      )}
      {keyWords?.others && <OtherWays others={keyWords.others} />}
      {again.join && <JoinWaiting join={again.join} computer={homeInside(machine)} />}
      {under && (
        <div className="settings-card-row other-actions">
          {again.cancels &&
            machine.kind !== "code" &&
            button(W.cancel, () => cancelAgain(machine.homeId))}
          {again.join && machine.homeId && (
            <JoinButtons
              join={again.join}
              size="sm"
              onCancel={machine.kind === "code" ? () => cancelAgain(machine.homeId) : undefined}
              onEnter={(link) =>
                enterLink("otherComputerCancel", link, {
                  homeId: machine.homeId!,
                  name: homeInside(machine),
                  listed: machine.name,
                  thisMac: machine.thisMac,
                })
              }
            />
          )}
          {keyWords?.newKey &&
            onConnectAgain &&
            !again.connecting &&
            !checked &&
            button(KEY_WORDS.make, onNewKey)}
          {(problem?.checkSsh || problem?.byCode) && <SshChoices target={problem.checkSsh} />}
          {main}
        </div>
      )}
      {nameRow}
    </div>
  );
}

/** A row the engine doesn't answer yet: one grey line, which names it, and nothing to press. */
function NotYetRow() {
  return (
    <div className="b-row" data-testid="not-yet">
      <span className="b-row-main">
        <small>{notAvailableWords(W.phoneLater)}</small>
      </span>
    </div>
  );
}

/**
 * A code the machine's engine didn't make: the package's `state`, or that its key is missing, or
 * that no device can be marked as the owner's there.
 */
export type Refused =
  | Extract<OtherComputerPhoneCode, { kind: "refused" }>["state"]
  | `key-${KeyMissing["why"]}`
  | `mark-${MarkMissing["why"]}`;

/**
 * What a refusal says, and its main button: Try again (`retry` keeps it running first), Make a new
 * key, or Install again.
 */
export const refusalOf = (state: Refused | "failed", name: string) => {
  switch (state) {
    case "no-phone":
      return { line: [W.noPhone(name)], button: "retry" } as const;
    case "not-installed":
      return { line: [MACHINE_WORDS.notInstalled(name)], button: "install" } as const;
    case "not-running":
      return {
        line: [MACHINE_WORDS.notRunningTitle(name), MACHINE_WORDS.notRunningLine],
        button: "retry",
      } as const;
    case "key-gone":
      return { line: [KEY_WORDS.overSsh.gone(name)], button: "newKey" } as const;
    // Asked for once more first; Make a new key stands under it.
    case "key-unreadable":
      return { line: [KEY_WORDS.overSsh.unreadable(name)], button: "again" } as const;
    case "mark-unconfirmable":
      return { line: [cannotMark("unconfirmable", name)], button: "again" } as const;
    case "mark-not-administrator":
      return { line: [cannotMark("not-administrator", name)], button: "again" } as const;
    default:
      return { line: [W.phoneFailed], button: "again" } as const;
  }
};

/** A code the machine's engine made. */
type MadeCode = Extract<OtherComputerPhoneCode, { kind: "made" }>;

/** The code as the shared sheet shows it: it leads to the machine's Tailscale name, else `target`. */
export const machineCode = (code: MadeCode, target: string): ShownPhoneCode => ({
  link: code.link,
  qr: code.link,
  leads: { kind: "tailscale", host: code.host ?? target },
  expiresAtMs: code.expiresAtMs,
});

/**
 * The machine's Connect a phone row: Make a code ("Making a code…" while one is made), or what
 * stopped it in the row's grey line with its one button; then the sheet.
 */
export function MachinePhoneRow({
  name,
  stop,
  asking,
  busy,
  settingUp = false,
  onPress,
  onNewKey,
  children,
}: {
  name: string;
  stop: ReturnType<typeof refusalOf> | null;
  asking: boolean;
  busy: boolean;
  /** A setup run holds the machine: the line says Make a code waits for it. */
  settingUp?: boolean;
  onPress: () => void;
  /** Make a new key under its line, for a key that is there and can't be read. */
  onNewKey?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="facts settings-card" data-testid="machine-phone">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">{OTHER_WORDS.phone}</span>
          {stop === null ? (
            <small>{settingUp ? W.phoneSettingUp(name) : OTHER_WORDS.phoneLine(name)}</small>
          ) : (
            <small role="alert" data-testid="machine-phone-stop">
              {stop.line.join(" ")}
            </small>
          )}
        </span>
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={busy || undefined}
          onClick={onPress}
        >
          {asking
            ? PHONE_SHEET_WORDS.making
            : stop === null
              ? OTHER_WORDS.makeCode
              : stop.button === "install"
                ? MACHINE_WORDS.installAgain
                : stop.button === "newKey"
                  ? KEY_WORDS.make
                  : MACHINE_WORDS.tryAgain}
        </button>
      </div>
      {onNewKey && (
        <div className="settings-card-row other-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-disabled={busy || undefined}
            onClick={onNewKey}
          >
            {KEY_WORDS.make}
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * A phone's code for a machine added over SSH, made by its engine there and shown in the shared
 * code sheet, with the phone that joined with it as that engine says it; what stopped it in the
 * row's grey line with its one button. The code is kept only in the sheet.
 */
function MachinePhone({
  name,
  target,
  owner,
  onTurnedAway,
  ask,
  onAsked,
}: {
  name: string;
  /** The name `ssh` reaches it by, which Install again sets up. */
  target: string;
  owner: string;
  /** Install again pressed while another change runs: it starts nothing, and the page says why. */
  onTurnedAway: () => void;
  /** Settings › Your iPhone's press (`usePressOnAsk`). */
  ask: number;
  onAsked: () => void;
}) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [code, setCode] = useState<MadeCode | null>(null);
  const [asking, setAsking] = useState(false);
  /** Opened from Settings › Your iPhone, where only a phone is meant. */
  const [forPhone, setForPhone] = useState(false);
  const [refused, setRefused] = useState<Refused | "failed" | null>(null);
  const [askingKey, setAskingKey] = useState(false);
  // Only the newest ask's answer is taken; a closed sheet takes none.
  const asked = useRef(0);
  // Another owner (`phoneSheetKey`) closes the sheet, and nothing asked before it is taken after.
  const stillOwned = useMachineChange(owner, () => {
    setCode(null);
    setAsking(false);
    setRefused(null);
    setAskingKey(false);
  });
  const busyLine = useBusyLine();
  const run = connection.machine?.run;
  // Install again is a setup run: the row waits on it.
  const settingUp = run?.name === target && run.status === "running";
  const busy = asking || settingUp;
  const stop = refused === null ? null : refusalOf(refused, name);
  const make = (retry: boolean) => {
    const mine = ++asked.current;
    const still = stillOwned;
    setAsking(true);
    const answered = (answer: OtherComputerPhoneCode) => {
      if (mine !== asked.current || !still()) return;
      setAsking(false);
      // A code opens the sheet; what stopped it closes the sheet and says so on the row.
      setCode(answer.kind === "made" ? answer : null);
      setRefused(
        answer.kind === "made"
          ? null
          : answer.kind === "refused"
            ? answer.state
            : answer.kind === "no-key"
              ? `key-${answer.why}`
              : answer.kind === "no-mark"
                ? `mark-${answer.why}`
                : "failed",
      );
    };
    bridge
      .invoke({ type: "otherComputerPhoneCode", ...(retry ? { retry } : {}) })
      .then(answered, () => answered({ kind: "failed" }));
  };
  const press = () => {
    if (busy) return;
    if (stop?.button === "newKey") return setAskingKey(true);
    setForPhone(false);
    if (stop?.button !== "install") return make(stop?.button === "retry");
    if (busyLine !== null) return onTurnedAway();
    setRefused(null);
    void bridge.send({ type: "machineAdd", name: target, by: THIS_WINDOW });
  };
  // Your iPhone only makes a code: Try again and Install again wait for a press of their own.
  usePressOnAsk(
    ask,
    !busy && stop === null,
    () => {
      setForPhone(true);
      make(false);
    },
    onAsked,
  );
  const close = () => {
    asked.current++;
    setAsking(false);
    setCode(null);
  };
  const joined = useJoinedPhone(connection.joined, code?.codeId);
  return (
    <MachinePhoneRow
      name={name}
      stop={stop}
      asking={asking}
      busy={busy}
      settingUp={settingUp}
      onPress={press}
      onNewKey={refused === "key-unreadable" ? () => !busy && setAskingKey(true) : undefined}
    >
      {askingKey && (
        <MakeNewKeyThere
          name={name}
          onMade={() => make(false)}
          onClose={() => setAskingKey(false)}
        />
      )}
      {code && (
        <Dialog
          kind="confirm"
          labelledBy="phone-sheet-title"
          onClose={close}
          testId="machine-phone-sheet"
        >
          <PhoneCodeSheet
            code={{ ...machineCode(code, target), marksOn: marksOnOf(code, connection) }}
            machine={name}
            joined={joined}
            forPhone={forPhone}
            making={asking}
            // The code stays on screen while the new one is made.
            onNewCode={() => make(false)}
            onRemove={(phone) => {
              // Its answer closes only the sheet it was pressed on: not one opened since.
              const sheet = asked.current;
              const still = stillOwned;
              return bridge.invoke({ type: "machinePhoneRemove", deviceId: phone.deviceId }).then(
                (answer) => {
                  if (answer.kind === "removed" && sheet === asked.current && still()) close();
                  return answer.kind;
                },
                () => "failed" as const,
              );
            }}
            onClose={close}
          />
        </Dialog>
      )}
    </MachinePhoneRow>
  );
}

/**
 * A machine's page: its state, what its bots run on, a phone, Details, and Remove for any computer
 * but this one. The page of a computer that isn't in use, this one included, says its state, with
 * Switch, and nothing that needs its engine to be the one in use.
 */
export function MachinePage({
  machine,
  connection,
  here,
  hereState,
  other,
  onDetails,
  pages,
  onRemove,
  onConnectAgain,
  onInstall,
  onTurnedAway,
  onGone,
  onClose,
  announce = null,
  ownMark = false,
  devices = false,
  phoneAsk,
  onPhoneAsked,
}: {
  machine: Machine;
  connection: ConnectionState;
  here: string;
  hereState: ReactNode;
  /** The other computer as the connection gives it, for its cards. */
  other: OtherComputer | null;
  onDetails: (() => void) | null;
  pages?: ComputerPages | undefined;
  onRemove: () => void;
  /** Connect again over SSH, or Paste a setup code: for this computer, in use or not. */
  onConnectAgain: () => void;
  /** Install again, for one Clawtrate isn't on any more: Add a computer, with its name. */
  onInstall: () => void;
  /** Its phone's Install again, pressed while another change runs. */
  onTurnedAway: () => void;
  /** Renamed after it left the list. */
  onGone: () => void;
  /** Closes Settings, for the agents page. */
  onClose: () => void;
  /** Settings' announcer, for Paired devices and for what a press on its card did. */
  announce?: ((text: string) => void) | null;
  /** Opened for this device's own row there (`OwnMark`). */
  ownMark?: boolean;
  /** Opened for the devices paired there (`PairedDevices`). */
  devices?: boolean;
  /** Settings › Your iPhone: press Connect a phone's Make a code (`usePressOnAsk`). */
  phoneAsk: number;
  onPhoneAsked: () => void;
}) {
  const bridge = useBridge();
  const {
    engineAgents,
    engineUpdate,
    botHomeId,
    botHomes,
    pendingRemovals,
    connections,
    joining,
    workMachines = [],
    engineCopied,
  } = useClawtrateState();
  const homeId = machine.homeId ?? (machine.current ? botHomeId : undefined);
  const temporary = botHomes?.find((home) => home.id === homeId && home.unsavedPairing);
  const live =
    machine.current &&
    (machine.state === "connected" || (machine.kind === "here" && !machine.homeId));
  /** Its engine was copied from another Mac, and its bots don't work there. */
  const copied = live && engineCopied?.state !== undefined;
  const asked = { ask: phoneAsk, onAsked: onPhoneAsked };
  // On this Mac's background bots: what only the engine's own computer can do.
  const { phones, letIn } = notYetOf(connection, botHomes);
  /** The names of its other devices, as the list on this page has them. */
  const [paired, setPaired] = useState<readonly string[]>([]);
  /** Remove all phones and apps is asking. */
  const [removing, setRemoving] = useState(false);
  /** Make a new key is asking: here, as its card goes while the computer is connected again. */
  const [askingKey, setAskingKey] = useState(false);
  const phoneTo =
    machine.kind === "code"
      ? other && otherInside(other, connection.computer)
      : phones
        ? { name: here }
        : null;
  const codes = machine.kind === "code" || connection.phoneCodes === true;
  const runs = runsComputer(connection);
  // Who may let no phone in is offered none here.
  const lets = letsPhonesIn(connection);
  const phoneRow =
    !live || !lets || letIn !== null
      ? null
      : codes && phoneTo
        ? "code"
        : machine.kind === "here" && phoneOffered(bridge.info, connection)
          ? "here"
          : machine.kind === "ssh"
            ? "ssh"
            : null;
  // An ask with no row to make its code is dropped: a row that comes later never makes one.
  useEffect(() => {
    if (phoneAsk !== 0 && phoneRow === null) onPhoneAsked();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneAsk, phoneRow]);
  const card = { name: homeInside(machine), here };
  // The check the card of the computer in use reads: only its own.
  const own = ownCheck(connection);
  const entry =
    machine.kind === "ssh"
      ? keptMachines(connection).find((each) => !each.id || each.id === machine.homeId)
      : undefined;
  const codeAgain = useCodeAgain(machine.kind === "code" ? machine.homeId : undefined);
  const tailscale = machine.how === "tailscale";
  const again = machine.kind === "ssh" ? againOf(connection, entry, here, tailscale) : codeAgain;
  // Its entry's last write is left, now or since an earlier launch: only Remove is offered.
  const onlyRemove =
    machine.kind !== "here" &&
    wayBack({ kind: machine.kind, ended: machine.state === "ended" }, entry) === null;
  const check = machine.current ? own : (entry?.check ?? null);
  const waits = check?.state === "waiting" ? check : null;
  const held = useHeldPress({
    said: waits
      ? W.checkWaiting(waits.name)
      : again.connecting
        ? OTHER_WORDS.connectingWord
        : machine.state === "ended" && again.failed
          ? again.failed.title
          : machine.connecting
            ? OTHER_WORDS.stillConnecting(homeInside(machine))
            : (stateOf(machine, null)?.word ?? null),
    rests: !waits && !again.connecting && !machine.connecting && machine.state !== "trying",
    place: () => document.querySelector<HTMLElement>("#b-section-title"),
    announce,
  });
  // Let devices in goes once one can: the keyboard then has this page's title.
  const letInHeld = useHeldPress({
    said:
      phones && (connection.tunnel?.on === true || connection.lan?.listening === true)
        ? BACKGROUND_WORDS.phonesIn.done
        : null,
    rests: true,
    place: () => document.querySelector<HTMLElement>("#b-section-title"),
    announce,
  });
  const nameRow = useComputerName({
    computer: { ...machine, name: homeInside(machine) },
    announce,
    onGone,
  });
  const unreached = machine.keyFound || machine.current ? unreachedWords(connection) : null;
  const keyed = unreached?.key ? unreached : null;
  const state = !machine.current ? (
    <AwayCard
      machine={machine}
      here={here}
      connection={connection}
      check={entry?.check ?? null}
      again={again}
      why={
        machine.kind === "here" || entry?.removal || entry?.unfinished
          ? null
          : endedLineOf({ ...machine, ssh: machine.kind === "ssh" })
      }
      onConnectAgain={onlyRemove || machine.kind === "here" ? null : onConnectAgain}
      onNewKey={() => setAskingKey(true)}
      onInstall={onInstall}
      nameRow={nameRow}
    />
  ) : machine.kind === "here" ? (
    <div className="facts settings-card">
      {copied ? (
        <CopiedRow connection={connection} />
      ) : (
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">
              {machine.beside
                ? `${hereOffOf(machine, connection)}.`
                : W.hereOn(here, botsInApp(connection))}
            </span>
          </span>
          {hereState}
        </div>
      )}
      {live && <AgentsRow onClose={onClose} agents={engineAgents?.length ?? 0} />}
      {live && <BringOverRow name={here} onClose={onClose} />}
      {live && <MoveBotsRow here={here} />}
      {live && <AllowMovesRow here={here} />}
    </div>
  ) : machine.state === "trying" && other && !keyed ? (
    // A computer by setup code never reads a check over SSH.
    <WaitCard
      connection={connection}
      restarting={engineUpdate?.phase === "restarting"}
      long={engineUpdate?.phase === "restarting" && engineUpdate.long === true}
      check={own}
      nameRow={nameRow}
    />
  ) : machine.state === "ended" || keyed ? (
    <EndedCard
      other={card}
      keyed={machine.state === "ended" ? null : keyed}
      ssh={machine.kind === "ssh"}
      connection={connection}
      check={own}
      tailscale={tailscale}
      onAgain={onConnectAgain}
      onNewKey={() => setAskingKey(true)}
      onInstall={onInstall}
      nameRow={nameRow}
    />
  ) : machine.state === "connected" ? (
    <div className="facts settings-card">
      <div className="settings-card-row">
        {machine.thisMac && (
          <span className="settings-card-text">
            <span className="settings-card-title">{`${W.keepsWorking}.`}</span>
          </span>
        )}
        {/* One whose own name isn't known says nothing of how it connects. */}
        <State tone="ok">
          {machine.how && !machine.thisMac ? W.connected(W.how[machine.how]) : W.connectedWord}
        </State>
      </div>
      {nameRow}
      {copied && <CopiedRow connection={connection} />}
      {live && <AgentsRow onClose={onClose} agents={engineAgents?.length ?? 0} />}
      {live && <BringOverRow name={homeInside(machine)} onClose={onClose} />}
      {live && <AllowMovesRow here={homeInside(machine)} />}
    </div>
  ) : machine.state === "offline" && machine.homeId ? (
    <div className="facts settings-card">
      <div className="settings-card-row">
        <State>{restarts(machine) ? OTHER_WORDS.restartingWord : "Offline"}</State>
        {!restarts(machine) && (
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => void bridge.send({ type: "retryBotHome", homeId: machine.homeId! })}
          >
            Retry
          </button>
        )}
      </div>
      {nameRow}
    </div>
  ) : null;
  return (
    <div className="settings-cards mh-cards" data-testid="machine-page" onClickCapture={held}>
      {state}
      {temporary && <SavePairing key={temporary.id} home={temporary} />}
      {askingKey && (
        <MakeNewKeyThere
          name={homeInside(machine)}
          homeId={machine.homeId}
          onClose={() => setAskingKey(false)}
        />
      )}
      <ComputerBots machine={machine} />
      {live &&
        isThisMac(machine) &&
        (backgroundShown(connection, botHomes) || connection.scopes.includes("owner")) &&
        pages && <MacUse pages={pages} />}
      {/* On this Mac's own page too: the app may be a device of its background engine. */}
      {machine.current && (
        <OwnMark
          key={machine.homeId ?? ""}
          here={here}
          there={isThisMac(machine) ? here : machine.name}
          network={
            isThisMac(machine)
              ? shownComputer(connection.gatewayName ?? "") || undefined
              : undefined
          }
          // The app's only computer is in no list: its id is said alone.
          homeId={homeId}
          connectedOn={
            live ? `${connection.gatewayId} ${connection.target} ${connection.hello}` : null
          }
          told={connection.marksTold}
          opened={ownMark}
          announce={announce}
        />
      )}
      {homeId && pendingRemovals?.some((removal) => removal.homeId === homeId) && (
        <p className="settings-note" role="status">
          {computersWords.pendingRemoval(homeInside(machine))}
        </p>
      )}
      {live && lets && (
        <>
          <h4 className="b-group" data-testid="connect-device" tabIndex={-1}>
            {OTHER_WORDS.phones}
          </h4>
          {letIn !== null && connection.backgroundEngine ? (
            <LetPhonesIn
              engine={connection.backgroundEngine}
              way={letIn}
              wifiOff={connection.lan?.on === false}
              onClickCapture={letInHeld}
            />
          ) : phoneRow === "code" && phoneTo ? (
            <OtherPhone other={phoneTo} {...(phones && { sharingOff: null })} {...asked} />
          ) : phoneRow === "here" ? (
            // This computer's own engine: a code for the same Wi-Fi or With Tailscale, then
            // Sharing under it.
            <>
              <ThisMacPhoneCards
                key={phoneRowKey(connection, machine.name)}
                connection={connection}
                owner={phoneSheetKey(connection, machine.name)}
                {...asked}
              />
              {/* A pending confirmation belongs to the connection that opened it. */}
              <ThisMacSharing
                key={phoneSheetKey(connection, machine.name)}
                connection={connection}
              />
            </>
          ) : phoneRow === "ssh" ? (
            <MachinePhone
              // By the name ssh knows, so a rename leaves the row as it is.
              key={phoneRowKey(connection, machine.target ?? machine.name)}
              name={machine.name}
              target={machine.target ?? machine.name}
              owner={phoneSheetKey(connection, machine.target ?? machine.name)}
              onTurnedAway={onTurnedAway}
              {...asked}
            />
          ) : (
            <div className="facts settings-card">
              <NotYetRow />
            </div>
          )}
        </>
      )}
      {((live && lets && phones) || removing) && connection.backgroundEngine && (
        <RemoveAllDevices
          engine={connection.backgroundEngine}
          names={paired}
          computers={workMachines.map(({ name }) => name)}
          onOpen={setRemoving}
        />
      )}
      {live && isMembers(connection) && (
        <>
          <h4 className="b-group">{OTHER_WORDS.phones}</h4>
          <div className="facts settings-card">
            <div className="b-row" data-testid="owner-adds">
              <span className="b-row-main">
                <small>{PEOPLE_WORDS.ownerAdds}</small>
              </span>
            </div>
          </div>
        </>
      )}
      {live && (runs || connection.canManage || connection.onlyReads) && (
        <PairedDevices
          machine={machine.kind === "here" ? here : homeInside(machine)}
          canManage={connection.canManage}
          unmarked={connection.onlyReads ? unmarkedListWords(connection) : undefined}
          botsSend={
            connections?.accounts.some(({ bots }) =>
              bots.some(({ send }) => send !== undefined),
            ) === true
          }
          computer={shownComputer(connection.gatewayName ?? "") || undefined}
          connectedOn={`${connection.gatewayId} ${connection.target} ${connection.hello}`}
          needsWayBack={joining !== undefined && isThisMac(machine)}
          joined={connection.joined?.deviceId}
          opened={devices}
          announce={announce}
          onNames={setPaired}
        />
      )}
      <ComputerDetails machine={machine} live={live} pages={pages} onDetails={onDetails} />
      {removable(machine, connection) && (
        <button
          type="button"
          className="button mh-remove"
          data-tone="danger"
          data-size="sm"
          onClick={onRemove}
        >
          {machine.kind === "ssh"
            ? W.removeSsh(machine.name)
            : W.removeCode(calledOf(machine, here), fromOf(machine, here))}
        </button>
      )}
    </div>
  );
}

/**
 * Whether This Mac's page offers Remove: the app is on this Mac's background bots (#4124), which
 * the host takes from this app (`backgroundEngineRemove`).
 */
const removesThisMac = ({ backgroundEngine: engine }: ConnectionState) =>
  engine?.app === "on" && engine.offer === undefined;
/** Whether a machine's page offers Remove: this Mac's only while the bots live there. */
export const removable = (machine: Machine, connection: ConnectionState) =>
  machine.kind !== "here" || (machine.current && removesThisMac(connection));
/** Whether Remove takes this Mac's background engine from this app. */
const isThisMac = (machine: Machine) => machine.thisMac === true || machine.kind === "here";
/**
 * What Remove calls it: this computer as a sentence names it, `start` at the head of one; any other,
 * and one the person named, by its name.
 */
export const calledOf = (machine: Machine, here: string, start = false) => {
  if (!isThisMac(machine) || machine.called !== undefined) return machine.name;
  return start ? atStart(here) : here;
};
/** Where Remove takes it from: this app, for this Mac's background engine. */
export const fromOf = (machine: Machine, here: string) => (isThisMac(machine) ? W.thisApp : here);

/** What the bots run on, the first run's page, opened again. */
function AgentsRow({ agents, onClose }: { agents: number; onClose: () => void }) {
  const { connection } = useClawtrateState();
  if (!connection.canManage || !runsComputer(connection) || agents === 0) return null;
  return (
    <div>
      <button
        type="button"
        className="b-open settings-card-row"
        data-page="agents"
        onClick={() => {
          if (requestAgentsPage()) onClose();
        }}
      >
        <span className="settings-card-text">
          <span className="settings-card-title">{FIRST_RUN_WORDS.again}</span>
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

/**
 * The line at the top of Machines once one is removed. `tailscaleOff`: what Tailscale may still
 * serve for it there, and the commands that remove it.
 */
export type Removed = {
  line: string;
  lingerOffCommand: string | null;
  tailscaleOff?: { line: string; commands: readonly string[] };
};

/** A removal whose answer never came: done, or not. */
const UNCONFIRMED: MachineResult = { state: "unconfirmed" };

/** The lingering command a removal gave, when it is the package's. */
const lingerOf = (result: MachineResult) => {
  const command = (result as { lingerOffCommand?: unknown }).lingerOffCommand;
  return typeof command === "string" ? command : null;
};

/** The commands a removal gave for what Tailscale may still serve, when they are the package's. */
const tailscaleOf = (result: MachineResult) => {
  const commands = (result as { tailscaleOffCommands?: unknown }).tailscaleOffCommands;
  return Array.isArray(commands) && commands.every((each) => typeof each === "string")
    ? (commands as string[])
    : [];
};

/** The line once a computer added over SSH is removed, with what Tailscale may still serve. */
export const removedSsh = (name: string, result: MachineResult): Removed => {
  const commands = tailscaleOf(result);
  const lingerOffCommand = lingerOf(result);
  if (commands.length === 0) return { line: W.removedSsh(name), lingerOffCommand };
  return {
    line: W.removedSshTailscale(name),
    lingerOffCommand,
    tailscaleOff: { line: W.tailscaleOff(name, commands.length > 1), commands },
  };
};

/**
 * Remove, for any computer but this one: what it does, then Remove. A failure, or an answer that
 * never comes, keeps the sheet, with Try again, and for one Clawtrate couldn't be removed from, Only
 * remove it from this computer. A
 * press while another change runs changes nothing and says why; one for a computer no longer
 * listed closes the sheet (`onGone`). `removal`: the host's last.
 */
export function RemoveSheet({
  machine,
  here,
  removal,
  onRemoved,
  onGone,
  onClose,
}: {
  machine: Machine;
  here: string;
  removal: MachineResult | null;
  onRemoved: (removed: Removed) => void;
  onGone: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const busyLine = useBusyLine();
  // Read when an answer comes: what runs then, not at the press.
  const why = useRef(busyLine);
  useEffect(() => {
    why.current = busyLine;
  }, [busyLine]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<MachineResult | null>(removal);
  // Which press failed, for Try again to make again: Remove, or Only remove it from here.
  const [again, setAgain] = useState<"remove" | "forget">("remove");
  // A press refused while another change runs: why, and nothing else changes.
  const [refused, setRefused] = useState<string | null>(null);
  // The host lets go of its failure once the computer is set up again, as from another window. Try
  // again would remove that new setup: the sheet asks afresh instead.
  const hosts = useRef(removal);
  useEffect(() => {
    if (hosts.current !== null && removal === null) {
      setFailed(null);
      setAgain("remove");
    }
    hosts.current = removal;
  }, [removal]);
  const infoId = useId();
  const name = calledOf(machine, here);
  const from = fromOf(machine, here);
  const ssh = machine.kind === "ssh";
  const state = useClawtrateState();
  const { connection, joining, botHomes } = state;
  // Its engine stops only over SSH. Said before it is confirmed: a failed try says what happened.
  const running = ssh && failed === null && !busy ? stopWarning(state, machine, name) : undefined;
  // What was typed for its bots goes with it, by its engine as the sheet opened on it.
  const [engineId] = useState(() =>
    engineToForget(machine.homeId, botHomes, machine.current ? connection.gatewayId : null),
  );
  const typed = useTypedFor(engineId);
  // This Mac's background engine as the sheet opened on it: the host does nothing once that isn't
  // so any more.
  const [drawn] = useState<BackgroundEngineDrawn | null>(() => {
    const engine = connection.backgroundEngine;
    if (machine.kind !== "here" || engine === undefined) return null;
    const { state, app, offer } = engine;
    return { state, app, ...(offer !== undefined && { offer }) };
  });
  const which = machine.homeId ? { homeId: machine.homeId } : {};
  /** Whether an answer was a press that changed nothing: refused while a change ran, or gone. */
  const unchanged = (result: MachineResult | undefined) => {
    if (result?.state === "busy") setRefused(why.current ?? W.busy);
    else if (result?.state === "not-found") onGone();
    else return false;
    return true;
  };
  const failedOn = (press: "remove" | "forget", result: MachineResult) => {
    setAgain(press);
    setFailed(result);
  };
  // What runs, before a press is sent. Not once a removal failed: its answer can come before the
  // word that it ended, and the host turns the press away itself while another change runs.
  const held = () => (failed === null ? why.current : null);
  const remove = () => {
    if (busy) return;
    const running = held();
    if (running !== null) return setRefused(running);
    setRefused(null);
    setBusy(true);
    if (drawn !== null) {
      bridge.invoke({ type: "backgroundEngineRemove", drawn }).then(
        (answer) => {
          // Done: Clawtrate restarts on its own engine, and the sheet stays as it is meanwhile.
          if (answer.kind === "done") return forgetComputer(engineId);
          setBusy(false);
          if (answer.kind === "busy" || answer.kind === "refused") setRefused(answer.message);
          else if (answer.kind === "working") setRefused(BACKGROUND_WORDS.working);
          else if (answer.kind === "changed") setRefused(BACKGROUND_ENGINE_SAYS["not-offered"]);
          else failedOn("remove", { state: "save-failed" });
        },
        () => {
          setBusy(false);
          failedOn("remove", UNCONFIRMED);
        },
      );
      return;
    }
    if (!ssh) {
      bridge.invoke({ type: "otherComputerForget", ...which }).then(
        (result) => {
          setBusy(false);
          if (unchanged(result)) return;
          if (result.state === "removed") {
            forgetComputer(engineId);
            onRemoved({ line: W.removedCode(name, from), lingerOffCommand: null });
          } else failedOn("remove", result);
        },
        () => {
          setBusy(false);
          failedOn("remove", UNCONFIRMED);
        },
      );
      return;
    }
    bridge.invoke({ type: "machineRemove", ...which }).then(
      (result) => {
        setBusy(false);
        if (unchanged(result)) return;
        if (result.state === "removed") {
          forgetComputer(engineId);
          onRemoved(removedSsh(name, result));
        } else failedOn("remove", result);
      },
      () => {
        setBusy(false);
        failedOn("remove", UNCONFIRMED);
      },
    );
  };
  const forget = () => {
    if (busy) return;
    setRefused(null);
    setBusy(true);
    bridge.invoke({ type: "machineForget", ...which }).then(
      (result) => {
        setBusy(false);
        if (unchanged(result)) return;
        if (result.state === "removed") {
          forgetComputer(engineId);
          onClose();
        } else failedOn("forget", result);
      },
      () => {
        setBusy(false);
        failedOn("forget", UNCONFIRMED);
      },
    );
  };
  // Once Clawtrate is gone there and only the list's write is left, Try again is all there is to do,
  // and so it is once Only remove it from here is what failed.
  const onlyHere = ssh && failed !== null && failed.state !== "save-failed" && again !== "forget";
  return (
    <Dialog
      kind="confirm"
      labelledBy="machine-remove-title"
      describedBy={[
        ...(machine.called === undefined ? [] : ["machine-remove-own"]),
        "machine-remove-line",
        ...(running === undefined ? [] : ["machine-remove-run"]),
        ...(typed === null ? [] : ["machine-remove-typed"]),
      ].join(" ")}
      onClose={() => {
        if (!busy) onClose();
      }}
      testId="machine-remove"
      role="alertdialog"
    >
      <div className="b-confirm">
        <div className="mh-remove-head">
          <h2 id="machine-remove-title" tabIndex={-1}>
            {ssh ? W.removeSshTitle(name) : W.removeCodeTitle(name, from)}
          </h2>
          {failed && (
            <button
              type="button"
              className="icon-button"
              aria-label="Close"
              title="Close"
              data-b-focus
              disabled={busy}
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          )}
        </div>
        {machine.called !== undefined && machine.ownName !== undefined && (
          <p id="machine-remove-own">{W.ownName(machine.ownName)}</p>
        )}
        {failed ? (
          <p id="machine-remove-line" className="form-error" role="alert">
            {removeFailed(failed, name, calledOf(machine, here, true))}
          </p>
        ) : (
          <p id="machine-remove-line">
            {ssh
              ? W.removeSshLine(name, here)
              : isThisMac(machine)
                ? joining === undefined || !machine.current
                  ? W.removeThisMacLine
                  : `${W.removeThisMacLine} ${W.removeThisMacBack(here)}`
                : W.removeCodeLine(name)}
          </p>
        )}
        <RunWarning lineId="machine-remove-run" warning={running} />
        {typed !== null && (
          <p id="machine-remove-typed" className="mh-remove-warning">
            {W.removeTyped(typed, from)}
          </p>
        )}
        {refused !== null && (
          <p className="form-error" role="alert" data-testid="setup-elsewhere">
            {refused}
          </p>
        )}
        {failed ? (
          // Failed: Try again first, then only here, one under the other; the ✕ closes it.
          <div className="mh-failed-actions">
            {failed.state === "installation-unverified" ? (
              <button type="button" className="button" disabled={busy} onClick={onClose}>
                {W.cancel}
              </button>
            ) : (
              <button
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={busy || undefined}
                onClick={again === "forget" ? forget : remove}
              >
                {busy ? W.removing : W.tryAgain}
              </button>
            )}
            {onlyHere && (
              <span className="mh-only">
                <button type="button" className="button" disabled={busy} onClick={forget}>
                  {W.onlyHere(here)}
                </button>
                <InfoTip id={infoId} about={W.onlyHere(here)} />
                <InfoCard id={infoId}>{W.onlyHereInfo(name, removalUnsure(failed))}</InfoCard>
              </span>
            )}
          </div>
        ) : (
          <div className="b-actions">
            <button type="button" className="button" data-b-focus disabled={busy} onClick={onClose}>
              {W.cancel}
            </button>
            <button
              type="button"
              className="button"
              data-tone="danger"
              aria-disabled={busy || undefined}
              onClick={remove}
            >
              {busy ? W.removing : typed === null ? W.remove : W.removeWithTyped}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Which entry a machine is, across renders: a machine over SSH by the name `ssh` reaches it by, which
 * stays while its client stops during a removal; any other by its id, or its kind and name.
 */
export const entryKey = (machine: Machine) =>
  machine.kind === "ssh" && machine.target
    ? `ssh ${machine.target}`
    : (machine.homeId ?? `${machine.kind} ${machine.name}`);

/**
 * What `name`'s page says of a setup code pasted there that was for another computer: one that isn't
 * connected yet is never said to be. `plain`: its name with no short code, as the answer names one.
 */
export const anotherLine = (
  {
    name: other,
    listed = other,
    was,
    connecting,
  }: Extract<OtherComputerAnswer, { kind: "another" }>,
  name: string,
  plain = name,
) => {
  const alike = other === plain || listed === plain;
  if (was === "new") return alike ? W.codeAddedAlike(plain) : W.codeAdded(other, name);
  if (connecting) return alike ? W.codeUsedAlike(plain) : W.codeUsed(other, name);
  if (was === "connected")
    return alike ? W.codeConnectedAlike(plain) : W.codeConnected(other, name);
  return alike ? W.codeReconnectedAlike(plain) : W.codeReconnected(other, name);
};

type At =
  /**
   * `added`: back from Add with a computer added, the keyboard on Add again. `from`: back from this
   * computer's page (`entryKey`), the keyboard on its row again.
   */
  | { page: "list"; added?: true; from?: string }
  | { page: "add" }
  /** A computer that runs the bots, by its id in the engine's list. */
  | { page: "work"; machineId: string }
  | {
      page: "machine" | "details";
      kind: Machine["kind"];
      homeId?: string | undefined;
      /** What to say of a code pasted on this page that was for another computer. */
      another?: string;
      /**
       * Settings › Your iPhone's ask, for this page's machine, until its row takes it. `name` tells
       * the machine apart only where it has no id.
       */
      phone?: { ask: number; name: string };
      /** Opened for this device's own row, which takes the keyboard. */
      ownMark?: true;
      /** Opened for the devices paired there, whose heading takes it. */
      devices?: true;
    };

/**
 * The section's view, one level at a time: the list, a machine's page, and its Details. `hereState`
 * is this computer's state as Settings says it; `toNav` goes back to Settings' list.
 */
export function useEngineMachines({
  active,
  connection,
  hereState,
  toNav,
  onClose,
  announce = null,
  initialMachine = null,
  initialOwnMark = false,
  initialDevices = false,
  initialComputer = null,
  ownMarkBack = null,
  phoneAsk,
  onPhone,
  machineAsk = null,
  pages,
}: {
  active: boolean;
  connection: ConnectionState;
  hereState: ReactNode;
  toNav: ReactNode;
  onClose: () => void;
  /** Settings' announcer: what a press on a machine's page did, said once it is known. */
  announce?: ((text: string) => void) | null;
  /** Open directly on this machine's page when present in the list. */
  initialMachine?: Machine["kind"] | null;
  /** Open on the page of the computer the bots live on, at this device's own row (`OwnMark`). */
  initialOwnMark?: boolean;
  /** Or on that same page, at the devices paired there. */
  initialDevices?: boolean;
  initialComputer?: { current: true } | { id: string } | null;
  /** Where Back leads from that row, when Connections opened it. */
  ownMarkBack?: (() => void) | null;
  /** Your iPhone's presses, counted: each opens the bots' machine's page and its code. */
  phoneAsk: number;
  /** Your iPhone pressed on the list: Settings counts it. */
  onPhone: () => void;
  /** The computer a row on another page opens here, a new one for each press. */
  machineAsk?: Pick<Machine, "kind" | "homeId"> | null;
  pages?: ComputerPages;
}): SectionView {
  const bridge = useBridge();
  const [at, setAt] = useState<At>(() =>
    initialMachine ? { page: "machine", kind: initialMachine } : { page: "list" },
  );
  const [removed, setRemoved] = useState<Removed | null>(null);
  // Said once: gone when Machines is left, so it isn't there when Machines is opened again.
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) setRemoved(null);
    // The way back to Connections is for the one visit it was opened for.
    if (!active && ownMarkBack) setAt({ page: "list" });
  }
  // The entry whose Remove sheet is open, by its key: it closes once that entry leaves the list.
  const [removing, setRemoving] = useState<string | null>(null);
  // Add a computer, open on this name.
  const [adding, setAdding] = useState<string | null>(null);
  // Add a computer, Remove or Connect again, pressed while another change runs.
  const { busyLine, why, turnAway, clear } = useTurnedAway();
  const elsewhere = useSetupElsewhere();
  if (why !== null && !active) clear();
  // A setup code's add under way here: Add a computer opens it again, as it does a run over SSH.
  const codeAdding = useCodeAddUnderWay();
  const openSetupCode = useOpenOtherComputer();
  /** Null until the look is over. */
  const [found, setFound] = useState<readonly FoundMachine[] | null>(null);
  const kept = keptMachines(connection);
  const keptNames = kept.map((each) => each.target).join("\n");
  // How an SSH machine connects comes from where it was found, and how Add a computer starts from
  // whether any was: listed only, nothing dialled.
  useEffect(() => {
    if (!active) return;
    let current = true;
    bridge.invoke({ type: "machinesFound" }).then(
      (machines) => current && setFound(machines),
      () => current && setFound([]),
    );
    return () => {
      current = false;
    };
  }, [active, bridge, keptNames]);
  const platform = bridge.info.setup?.platform;
  // The computers that run the bots of the one where they live now, from its engine's shell.
  const { botHomes, workMachines: work = [], botsElsewhere, engineCopied } = useClawtrateState();
  const here = hereIn(connection, platform, botHomes);
  const machines = machinesOf(connection, found ?? [], platform, botHomes);
  // A work code is offered only by an engine that runs its bots on the computer that joins with it,
  // and that can be managed from here.
  const canWork =
    connection.engine === true &&
    connection.canManage &&
    runsComputer(connection) &&
    connection.status === "connected" &&
    botsElsewhere === true;
  const [removingWork, setRemovingWork] = useState(false);
  // No longer for this person: what was open for it closes.
  if (!runsComputer(connection) && (at.page === "add" || removingWork)) {
    if (at.page === "add") setAt({ page: "list", added: true });
    setRemovingWork(false);
  }
  const [toRow, setToRow] = useState(initialOwnMark || initialDevices || initialComputer !== null);
  if (toRow) {
    setToRow(false);
    const machine = machines.find((each) =>
      initialComputer && "id" in initialComputer
        ? each.homeId === initialComputer.id
        : each.current,
    );
    if (machine)
      setAt({
        page: "machine",
        kind: machine.kind,
        homeId: machine.homeId,
        ...(initialOwnMark ? { ownMark: true } : initialDevices ? { devices: true } : {}),
      });
  }
  const [phoneAsked, setPhoneAsked] = useState(phoneAsk);
  if (phoneAsked !== phoneAsk) {
    setPhoneAsked(phoneAsk);
    setRemoved(null);
    const current = machines.find((each) => each.current)!;
    setAt({
      page: "machine",
      kind: current.kind,
      homeId: current.homeId,
      phone: { ask: phoneAsk, name: current.name },
    });
  }
  const [machineAsked, setMachineAsked] = useState(machineAsk);
  if (machineAsked !== machineAsk) {
    setMachineAsked(machineAsk);
    setRemoved(null);
    if (machineAsk) setAt({ page: "machine", kind: machineAsk.kind, homeId: machineAsk.homeId });
  }
  const shown =
    at.page === "list" || at.page === "add" || at.page === "work"
      ? null
      : machines.find(
          (each) =>
            each.kind === at.kind &&
            (!at.homeId ||
              each.homeId === at.homeId ||
              // An SSH machine an earlier host kept, with no id of its own.
              (at.kind !== "code" && each.homeId === undefined)),
        );
  // The ask is for the computer current at the press: away from it, or once another is current, it
  // is dropped, never kept for later.
  if (
    at.page === "machine" &&
    at.phone &&
    !(
      active &&
      shown?.current &&
      ((at.homeId !== undefined && shown.homeId === at.homeId) || shown.name === at.phone.name)
    )
  ) {
    setAt({ page: "machine", kind: at.kind, homeId: at.homeId });
  }
  const working = at.page === "work" ? work.find((each) => each.id === at.machineId) : undefined;
  // A machine no longer listed (removed, or forgotten) takes the page back to the list, and so does
  // Add a computer on an engine that runs no bots elsewhere.
  const adds = at.page === "add" && botsElsewhere === true;
  const page = shown || working || adds ? at : ({ page: "list" } as const);
  const living = machines.find((each) => each.current)!;
  // A sentence names this computer "this Mac", raised only at its head; another by its name as it is.
  const home = isThisMac(living) ? here : living.name;
  const homeAtStart = isThisMac(living) ? atStart(here) : living.name;
  // A computer connected with a setup code is the one in use now: Add is done, so the list shows it.
  // Only once its sheets are closed, or Add could not take the keyboard back behind them.
  const livingKey = living.homeId ?? living.kind;
  const [lived, setLived] = useState(livingKey);
  if (lived !== livingKey && adding === null && !codeAdding) {
    setLived(livingKey);
    if (at.page === "add") setAt({ page: "list", added: true });
  }
  /** Paste a setup code on `machine`'s page: it connects it again, in use or not as it was. */
  const pasteCode = (machine: Machine) => {
    const { homeId } = machine;
    const its = { page: "machine", kind: machine.kind, homeId } as const;
    setAt(its);
    openSetupCode(
      "",
      (answer) => {
        if (answer.kind !== "another") return;
        // Said on that page only, while it is the one open.
        setAt((was) =>
          was.page === "machine" && was.homeId === homeId
            ? {
                ...its,
                another: anotherLine(
                  answer,
                  machine.name,
                  machine.called ?? machine.ownName ?? machine.name,
                ),
              }
            : was,
        );
      },
      homeId
        ? { homeId, name: homeInside(machine), listed: machine.name, thisMac: machine.thisMac }
        : undefined,
    );
  };
  if (
    removing !== null &&
    !machines.some((each) => entryKey(each) === removing && removable(each, connection))
  )
    setRemoving(null);
  const refusal = why !== null && (
    <p className="settings-note" role="alert" data-testid="setup-elsewhere">
      {why}
    </p>
  );
  const other = connection.otherComputer ?? null;
  /** Opens a page with the keyboard on its title, as Settings' other pages do. */
  const open = (next: At) => {
    flushSync(() => setAt(next));
    document.getElementById("b-section-title")?.focus();
  };
  const back = (to: At | (() => void), label: string) => (
    <BackTo name={label} onClick={typeof to === "function" ? to : () => setAt(to)} />
  );
  /** Pressed on the page of a computer the list no longer has. */
  const onGone = () => {
    if (!shown) return;
    setRemoving(null);
    setRemoved({ line: W.gone(calledOf(shown, here, true)), lingerOffCommand: null });
    setAt({ page: "list" });
  };
  const sheets = (
    <>
      {shown && removable(shown, connection) && removing === entryKey(shown) && (
        <RemoveSheet
          machine={shown}
          here={here}
          removal={
            shown.kind === "ssh"
              ? (kept.find((each) => !each.id || each.id === shown.homeId)?.removal ?? null)
              : null
          }
          onRemoved={(line) => {
            setRemoving(null);
            setRemoved(line);
            setAt({ page: "list" });
          }}
          onGone={onGone}
          onClose={() => setRemoving(null)}
        />
      )}
      {adding !== null && (
        <WhereBotsLive
          here={here}
          run={connection.machine?.run ?? null}
          adding
          name={adding}
          onClose={() => {
            setAdding(null);
            // A computer set up: the list shows it.
            if (connection.machine?.run?.status === "done") setAt({ page: "list", added: true });
          }}
        />
      )}
    </>
  );
  const codeFirst = kept.length === 0 && namesNone(found);
  const openCode = () =>
    openSetupCode("", undefined, undefined, codeFirst ? () => setAdding("") : undefined);
  const openSetup = () => {
    setRemoved(null);
    clear();
    const run = connection.machine?.run;
    const connecting = run?.again === true && run.status === "running";
    // This window's own setup opens again; anything else that runs is only said.
    if (codeAdding && !codeAdding.again) openCode();
    else if (codeAdding || elsewhere || connecting || connection.machine?.setup?.removal)
      turnAway();
    // Nothing names another computer: its code comes first.
    else if (codeFirst && !opensOnRun(run)) openCode();
    else setAdding("");
  };
  const list: SectionView = {
    title: W.name,
    back: toNav,
    foot: null,
    body: (
      <>
        <ComputersList
          machines={machines}
          here={here}
          work={work}
          hereState={hereState}
          phones={machines[0]!.kind === "here" || machines[0]!.state === "connected"}
          removed={removed}
          from={at.page === "list" ? (at.from ?? null) : null}
          onOpen={(machine) => {
            setRemoved(null);
            open({ page: "machine", kind: machine.kind, homeId: machine.homeId });
          }}
          onWork={(machine) => {
            setRemoved(null);
            open({ page: "work", machineId: machine.id });
          }}
          onPhone={onPhone}
          add={
            <AddComputer
              added={at.page === "list" && at.added === true}
              onAdd={() => {
                setRemoved(null);
                // Without a work code to make, Add has only SSH left, so it opens straight away.
                if (canWork) open({ page: "add" });
                else openSetup();
              }}
            />
          }
        />
        {refusal}
        {sheets}
      </>
    ),
  };
  if (page.page === "add")
    return {
      title: W.add,
      back: back({ page: "list" }, W.name),
      foot: null,
      body: (
        <>
          <AddPage home={home} homeAtStart={homeAtStart} onSsh={openSetup} />
          {refusal}
          {sheets}
        </>
      ),
    };
  if (page.page === "work")
    return !working
      ? list
      : {
          title: (
            <span className="mh-head">
              <Mark machine={{ kind: "ssh" }} />
              <span className="mh-head-name">{working.name}</span>
            </span>
          ),
          back: back({ page: "list" }, W.name),
          foot: null,
          body: (
            <>
              <WorkPage
                machine={working}
                home={home}
                onRemove={() => setRemovingWork(true)}
                onClose={onClose}
              />
              {removingWork && (
                <WorkRemoveSheet
                  machine={working}
                  home={home}
                  onRemoved={() => {
                    setRemovingWork(false);
                    setRemoved({ line: W.removedCode(working.name, home), lingerOffCommand: null });
                    setAt({ page: "list" });
                  }}
                  onClose={() => setRemovingWork(false)}
                />
              )}
            </>
          ),
        };
  if (page.page === "list" || !shown) return list;
  const name = shown.kind === "here" ? atStart(shown.name) : shown.name;
  const version = shown.current ? connection.serverVersion : null;
  // Only the computer in use has details: once it isn't, its page is shown.
  if (page.page === "details" && shown.current)
    return {
      title: W.details,
      back: back({ page: "machine", kind: shown.kind, homeId: shown.homeId }, homeInside(shown)),
      foot: null,
      body: (
        <dl className="facts" data-testid="gateway-facts">
          <div>
            <dt>Version</dt>
            <dd>{version}</dd>
          </div>
        </dl>
      ),
    };
  return {
    title: (
      <span className="mh-head">
        <Mark machine={shown} />
        <span className="mh-head-name">{name}</span>
        {shown.current &&
          (shown.kind === "here" && engineCopied?.state !== undefined ? (
            hereState
          ) : (
            <span className="mh-tag">{W.yourBots}</span>
          ))}
      </span>
    ),
    back:
      page.ownMark && ownMarkBack
        ? back(ownMarkBack, ACCESS_WORDS.section)
        : back({ page: "list", from: entryKey(shown) }, W.name),
    foot: null,
    body: (
      <>
        <MachinePage
          machine={shown}
          pages={pages}
          connection={connection}
          here={here}
          hereState={hereState}
          other={shown.kind === "here" ? null : other}
          onDetails={
            version ? () => open({ page: "details", kind: shown.kind, homeId: shown.homeId }) : null
          }
          onRemove={() => {
            if (busyLine !== null) return turnAway();
            clear();
            setRemoving(entryKey(shown));
          }}
          onConnectAgain={() => {
            // A press while another change runs starts nothing, and is never kept for later.
            if (busyLine !== null) return turnAway();
            clear();
            if (shown.kind === "code") return pasteCode(shown);
            bridge
              .invoke({
                type: "machineConnectAgain",
                by: THIS_WINDOW,
                ...(shown.homeId ? { homeId: shown.homeId } : {}),
              })
              .then(
                (answer) => {
                  if (answer?.state === "busy") turnAway();
                },
                () => {},
              );
          }}
          onInstall={() => {
            if (busyLine !== null) return turnAway();
            clear();
            setAdding(shown.target ?? shown.name);
          }}
          onTurnedAway={turnAway}
          onGone={onGone}
          onClose={onClose}
          announce={announce}
          ownMark={page.ownMark === true}
          devices={page.devices === true}
          phoneAsk={page.phone?.ask ?? 0}
          onPhoneAsked={() => setAt({ page: "machine", kind: shown.kind, homeId: shown.homeId })}
        />
        {page.page === "machine" && page.another !== undefined && (
          <p className="settings-note" role="status" data-testid="code-another">
            {page.another}
          </p>
        )}
        {refusal}
        {sheets}
      </>
    ),
  };
}
