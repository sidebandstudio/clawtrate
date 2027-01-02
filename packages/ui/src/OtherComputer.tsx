// Bots on another computer: the way in, the sheet that pastes the other computer's setup link, and
// the cards Settings › Machines and the window draw while the app works with that computer's bots. The host holds the
// link's session; the screens only say what was pressed, and draw the connection they are given.

import {
  firstChoice,
  readWorkInvitation,
  isWorkInvitationText,
  type WorkInvitation,
  GIVE_UP_MS,
  longRestartLine,
  loopbackHost,
  type AvatarChoice,
  type AvatarVariation,
  type BotHome,
  type BridgeCommand,
  type ChatLinkDelivery,
  type ClawtrateState,
  type ConnectionState,
  type DiscoveryState,
  type JoinWait,
  type KeptMachineEntry,
  type MachineCheck,
  type MachineRun,
  type MachineWait,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  type OtherComputerRead,
  type Transcript,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import {
  type ContextType,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Creature } from "./Avatar.tsx";
import { backgroundStopped } from "./background-engine.ts";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { choseElsewhere } from "./chat-link-ready.ts";
import { Dialog, FromSettings } from "./bots/Dialog.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { homeInside, otherInside } from "./computer-title.ts";
import { CommandLine } from "./ConnectScreen.tsx";
import {
  askedAgain,
  KEY_WORDS,
  keyLine,
  keyUnreadable,
  MakeNewKey,
  makesKeyHere,
} from "./EngineKey.tsx";
import { restartingOn } from "./engine-update.ts";
import { marksOnOf, PHONE_SHEET_WORDS, usePressOnAsk } from "./PhoneCodeSheet.tsx";
import { clockTime, daysAgo, fullDate, hereOf } from "./format.ts";
import { ChevronIcon, CloseIcon, MachineIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { JOIN_WORDS, waitingJoin } from "./join-words.ts";
import { JoinButtons, JoinWaiting, OpenedLinkTaker } from "./JoinWait.tsx";
import {
  KEY_FOUND,
  whereToMakeCode,
  keyByHand,
  MACHINE_WORDS,
  MACHINES_WORDS,
  passphraseWords,
  sshProblem,
  stopWords,
  type LinePart,
  type StopWords,
} from "./setup/machine-words.ts";
import { cannotMark, OWN_MARK_WORDS } from "./setup/own-mark-words.ts";
import { problemLine, WIFI_WORDS } from "./ThisMacPhone.tsx";
import { WorkConsent } from "./setup/WorkConsent.tsx";
import { CodeFirst, WhereCode } from "./WhereCode.tsx";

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
  lede: "Paste the setup code or link from the computer your bots run on.",
  field: "Setup code",
  paste: "Paste",
  leadsTo: (host: string) => `It leads to ${host}, over an encrypted connection.`,
  /** A code for the same Wi-Fi: by the computer's name there, never by numbers. */
  leadsToLan: (computer: string) =>
    `It leads to ${/^[\d.]+$/.test(computer) ? "a computer" : computer} on your Wi-Fi.`,
  leadsHere: (host: string, here: string) => `It leads to ${host}, on ${here}.`,
  /** A link that computer made for itself, and what it is called until it is known. */
  leadsThere: "It leads to the computer that made it.",
  thatComputer: "that computer",
  where: "Where do I get one?",
  phones: "Phones and other computers",
  phone: "Connect a phone or computer",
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
      : "Check that the computer is online.",
  /** The same, for an engine at this computer's own address. */
  checkHere: (here: string) =>
    `Check that its engine is running on ${here}. If you set it up again, connect with a new setup code.`,
  /** The same, for one on the local network. */
  checkLan: (here: string) =>
    `Check that it's awake with Clawtrate open, and on the same Wi-Fi as ${here}.`,
  /** The same, where macOS seems to hold the app back from that network; `button`: what to press then. */
  checkHeldBack: (button: string) =>
    `macOS may be blocking Clawtrate on your local network. Allow access, then press ${button}.`,
  openSettings: "Open Local Network",
  /** Before a Mac's first connection to its local network, which macOS asks the person about. */
  asksForLan: (here: string) => `If ${here} asks to find devices on local networks, choose Allow.`,
  tryNow: "Try now",
  tryAgain: "Try again",
  /** This computer's own engine, away past the host's limit, and its one fix. */
  engineStopped: "Clawtrate's engine stopped responding",
  engineStoppedShort: "Engine stopped responding",
  restartEngine: "Restart engine",
  /** A full disk keeps that engine closed: its host looks again by itself, and Try again at once. */
  diskFull: "The disk is full",
  diskFullOn: (name: string) => `The disk is full on ${name}`,
  diskFullLine: "Make some room and your bots come back by themselves.",
  notResponding: "Not responding",
  /** The rail's own word for this state; and for a wait before its long stage. */
  trying: "Reconnecting…",
  connectingWord: "Connecting…",
  restartingWord: "Restarting…",
  ended: (here: string, name: string) => `${sentence(here)} is no longer connected to ${name}`,
  endedLine:
    "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
  /** The person this device is was removed there: only a new invite lets them back in. */
  noAccess: (name: string) => `You no longer have access to ${name}`,
  noAccessLine: "An Owner removed you. If they invite you again, paste the new code.",
  /** The same, once the app saw that another engine answers at its address. */
  replacedLine:
    "Another Clawtrate answers at its address now. If you installed it again there, paste a new setup code.",
  /** The ended title and line for this Mac's background engine, listed beside the app's own. */
  endedHere: (name: string) => `This app is no longer connected to your bots on ${name}`,
  endedHereLine:
    "It was removed there, or went unused for 30 days. To use them again, paste a new setup code.",
  pasteCode: "Paste a setup code",
  problems: {
    invalid: "That isn't a setup code Clawtrate can use.",
    newer: "This code needs a newer Clawtrate. Update Clawtrate, then try again.",
    expired: "This code has expired.",
    used: "This code couldn't be used. It may have expired or been used already.",
    phone: "Clawtrate couldn't make a code.",
  },
  /** A link another computer made for itself, which only a connection to that computer can use. */
  notReached: "Clawtrate can't reach the computer that made this link.",
  notReachedLine:
    "The code in it wasn't sent. Connect to that computer over SSH first. While it waits for your yes, press Enter link and paste the link.",
  unreachable: (name: string, here: string) => `Can't reach ${name} from ${here}.`,
  /** The same, for a setup code that leads to this computer's own address. */
  unconfirmed: (address: string, here: string) =>
    `Clawtrate couldn't confirm an engine at ${address} on ${here}. Check that it's running. If it's on another computer, use that computer's address or SSH.`,
  /**
   * It was added and is kept, but its bots aren't here yet, so the app stays where it is: while
   * they load; once it can't be reached, with Retry as in Computers; and once it ended the session,
   * with Paste a setup code as on its page.
   */
  added: (name: string) => `${name} was added. Its bots are still loading.`,
  /** Let in by a yes that came later: listed, with nothing switched to. */
  nowBeside: "You're let in. Those bots are now beside yours.",
  addedOffline: (name: string) => `${name} was added, but it's offline now.`,
  addedEnded: (name: string) =>
    `${name} was added, but it's no longer connected. To use it again, paste a new setup code.`,
  /** A setup that finished before the computer ended its session. */
  addedEndedSsh: (name: string) => `${name} was added, but it's no longer connected.`,
  retry: "Retry",
  failed: (name: string) => `Couldn't connect to ${name}.`,
  /** When Try now can't start a fresh connection (saved details gone, or refused for good). */
  removeAndAddAgain: "Remove it and add it again with a new setup code.",
  openMachineSettings: "Open computer settings",
  /** The view kept of it, shown at once while it answers; and why Send waits meanwhile. */
  syncing: "Syncing…",
  /** In the chat of a kept view whose words weren't kept, until they come. */
  loadingMessages: "Loading messages…",
  away: "Can't reach this bot's computer right now.",
  /** The same while this computer's own disk is full (`ConnectionState.diskFull`). */
  awayDiskFull: "This bot can't answer until the disk has room.",
  /** The same while its engine is known to restart: it is back by itself, and so is Send. */
  awayRestarting: "You can keep writing. Sending works again after the restart.",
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

/**
 * What the sheet says went wrong: its line, and the reason under it when one was given. `added`:
 * nothing did, and its code is used up; the bot home of the computer whose bots are still loading,
 * which `AddedNote` draws as it goes on.
 */
export type SheetProblem = {
  line: string;
  reason?: string;
  /** macOS seems to hold the app back from the local network: a button opens System Settings there. */
  settings?: true;
  /** `waited`: let in by a yes, so nothing was switched to. */
  added?: { homeId: string; name: string; waited?: true };
};

/**
 * What is said of a computer that was added while its bots weren't here yet, as its bot home is
 * now, never as a failure to open it; null once its bots are here. `press`: the way on, which
 * Computers offers too.
 */
export function addedNote(
  home: BotHome | undefined,
  name: string,
): { line: string; press?: "retry" | "paste" | "setup" } | null {
  if (home === undefined) return { line: MACHINES_WORDS.gone(name) };
  if (home.connected) return null;
  if (home.ended && home.kind === "ssh")
    return { line: OTHER_WORDS.addedEndedSsh(name), press: "setup" };
  if (home.ended) return { line: OTHER_WORDS.addedEnded(name), press: "paste" };
  if (home.connecting) return { line: OTHER_WORDS.added(name) };
  return { line: OTHER_WORDS.addedOffline(name), press: "retry" };
}

/**
 * `addedNote`, with its button, of the computer called `name`; without one, empty. It is there
 * before it is filled: a screen reader can skip a region that comes with its words. `waited`: it was
 * let in by a yes, so once connected its bots are beside, and nothing was switched to. `onPasteCode`
 * makes room for a new setup code.
 */
export function AddedNote({
  home,
  name,
  waited,
  onPasteCode,
}: {
  home: BotHome | undefined;
  name: string | undefined;
  waited?: true | undefined;
  onPasteCode?: () => void;
}) {
  const came: ReturnType<typeof addedNote> =
    waited && home?.connected ? { line: OTHER_WORDS.nowBeside } : null;
  const note = name === undefined ? null : (came ?? addedNote(home, name));
  return (
    <div className="other-added" data-testid="added-note">
      <p role="status">{note?.line}</p>
      {note?.press === "setup" && home && <SetupAgain key={home.id} home={home} />}
      {note?.press === "retry" && home && (
        <RetryHome homeId={home.id} name={homeInside({ ...home, name: name! })} />
      )}
      {note?.press === "paste" && onPasteCode && (
        <button type="button" className="button" data-size="sm" onClick={onPasteCode}>
          {OTHER_WORDS.pasteCode}
        </button>
      )}
    </div>
  );
}

/** Repeat the Add this sheet can follow, including its trust and join questions. */
function SetupAgain({ home }: { home: BotHome }) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const { busyLine, why, turnAway, clear } = useTurnedAway();
  const [failed, setFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const machine = connection.machine;
  const entry = machine?.list?.find((each) => each.id === home.id);
  const run = machine?.run;
  if (
    !entry?.revoked ||
    entry.unfinished ||
    entry.removal ||
    home.replaced ||
    run?.status !== "done" ||
    run.opened !== false ||
    run.again ||
    run.name !== entry.target
  )
    return null;
  const start = async () => {
    if (starting) return;
    // The saved computer or the add on screen could have changed before the press.
    const current = bridge.getState().connection.machine;
    if (current !== machine) return setFailed(true);
    if (busyLine) return turnAway();
    clear();
    setFailed(false);
    setStarting(true);
    const result = await bridge
      .invoke({ type: "machineAdd", name: entry.target, by: THIS_WINDOW })
      .catch(() => null);
    setStarting(false);
    if (result?.state === "busy") turnAway();
    else if (result?.state !== "started") setFailed(true);
  };
  return (
    <>
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-disabled={starting || undefined}
        onClick={() => void start()}
      >
        Set up again
      </button>
      {why && <p role="alert">{why}</p>}
      {failed && <p role="alert">{OTHER_WORDS.failed(homeInside(home))}</p>}
    </>
  );
}

/** Retry, as the computer's row in Computers has it. */
function RetryHome({ homeId, name }: { homeId: string; name: string }) {
  const bridge = useBridge();
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      aria-label={`${OTHER_WORDS.retry} ${name}`}
      onClick={() => void bridge.send({ type: "retryBotHome", homeId })}
    >
      {OTHER_WORDS.retry}
    </button>
  );
}

/** Whether an address, with or without a port, is this computer's own. */
function isOwnAddress(host: string): boolean {
  try {
    return loopbackHost(new URL(`wss://${host}`).hostname);
  } catch {
    return false;
  }
}

/** An answer the sheet closes on: its code connected a computer, or is still connecting it. */
type Connected = Extract<OtherComputerAnswer, { kind: "connected" | "connecting" | "another" }>;
const isConnected = (answer: OtherComputerAnswer): answer is Connected =>
  answer.kind === "connected" || answer.kind === "connecting" || answer.kind === "another";

/**
 * What a refused Connect says. `again`: the computer whose page the code was for; `busy`: what runs
 * meanwhile, when another window's setup does; `name`: what the sheet calls the link's computer;
 * `platform`: the host's, for an engine at this computer's own address.
 */
export function connectProblem(
  answer: Exclude<OtherComputerAnswer, Connected | { kind: "cancelled" }>,
  here: string,
  again?: ConnectAgain,
  busy: string | null = null,
  name = again?.name ?? "",
  platform?: string,
): SheetProblem {
  switch (answer.kind) {
    case "busy":
      return { line: busy ?? MACHINES_WORDS.busy };
    case "gone":
      return { line: MACHINES_WORDS.gone(again?.listed ?? "") };
    case "not-let-in": {
      if (answer.ended !== "nobody")
        return {
          line: JOIN_WORDS.ended[answer.ended],
          reason: `${JOIN_WORDS.codeUsed} ${whereToMakeCode(here)}`,
        };
      // This Mac's background engine, or an engine at this computer's own address, on any system.
      // Only a Mac's engine lets an administrator's account in (`markAdministrator` in the engine).
      const { title, line } = again?.thisMac
        ? JOIN_WORDS.nobody.here("this Mac", true)
        : isOwnAddress(name)
          ? JOIN_WORDS.nobody.here(here, platform === "darwin")
          : JOIN_WORDS.nobody.there(name, "connect again");
      return { line: `${title}.`, reason: line };
    }
    case "unreachable":
      return {
        line: isOwnAddress(answer.name)
          ? OTHER_WORDS.unconfirmed(answer.name, here)
          : OTHER_WORDS.unreachable(answer.name, here),
        ...(answer.lan && lanCheck(answer.heldBack, here, OTHER_WORDS.connect)),
      };
    case "key":
      return KEY_FOUND.sheet[answer.found](answer.name, here);
    case "not-reached":
      return { line: OTHER_WORDS.notReached, reason: OTHER_WORDS.notReachedLine };
    case "added":
      return {
        line: OTHER_WORDS.added(answer.name),
        added: {
          homeId: answer.homeId,
          name: answer.name,
          ...(answer.waited && { waited: true }),
        },
      };
    case "failed":
      return {
        line: OTHER_WORDS.failed(answer.name),
        ...(answer.reason ? { reason: answer.reason } : {}),
      };
    case "expired":
    case "used":
      return { line: `${OTHER_WORDS.problems[answer.kind]} ${whereToMakeCode(here)}` };
    default:
      return { line: OTHER_WORDS.problems[answer.kind] };
  }
}

/** What to check of a computer on the local network that didn't answer. */
const lanCheck = (
  heldBack: true | undefined,
  here: string,
  button: string,
): { reason: string; settings?: true } =>
  heldBack
    ? { reason: OTHER_WORDS.checkHeldBack(button), settings: true }
    : { reason: OTHER_WORDS.checkLan(here) };

/** Opens System Settings where the person lets the app use the local network. */
export function LocalNetworkButton() {
  const bridge = useBridge();
  return (
    <button
      type="button"
      className="button"
      onClick={() => void bridge.invoke({ type: "otherComputerLocalNetwork" })}
    >
      {OTHER_WORDS.openSettings}
    </button>
  );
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

/**
 * A wait for the engine before it connects: opening, then slow at `SLOW_MS`, as one wait through
 * every try; trying while a press of Try now is under way; unreached once the host stopped trying
 * by itself (it gave up, or stopped on an error of its own), and never from a clock alone; stopped
 * when Try now could not start a fresh connection. `seen`: what the window has seen of a wait whose
 * host doesn't say when it began (this computer's own engine): past `SLOW_MS`, and past `GIVE_UP_MS`.
 */
export type WaitStage = "opening" | "slow" | "trying" | "unreached" | "stopped";

export function waitStage(
  connection: ConnectionState,
  now: number,
  trying = false,
  seen: SeenAway = { slow: false, long: false },
): WaitStage {
  const { wait } = connection;
  if (wait?.stopped) return "stopped";
  // It tries nothing more by itself, or only quietly: what stopped it, and Try again, at once;
  // never a try shown as under way. This computer's own engine, seen away past the host's limit.
  if (wait?.gaveUp || connection.status === "error") return "unreached";
  // A full disk keeps this computer's own engine closed: its host looks again only now and then.
  if (connection.diskFull) return "unreached";
  if (wait === undefined && connection.engine && seen.long) return "unreached";
  if (trying) return "trying";
  const slow = wait ? now - wait.since >= SLOW_MS : seen.slow;
  return slow ? "slow" : "opening";
}

/** What a full disk is said as: where the window lists several computers, with the name of this one. */
export function diskFullTitle(homes: readonly BotHome[] | undefined): string {
  const home = homes?.find((each) => each.current);
  return home && homes!.length > 1
    ? OTHER_WORDS.diskFullOn(homeInside(home))
    : OTHER_WORDS.diskFull;
}

/** The card once the host stopped trying: the cause, and the one thing that fixes it. */
export type UnreachedWords = {
  title: string;
  /** Its one line; a command in it is in its own face. */
  line: LinePart[];
  /** A command to run once, with Copy. */
  code?: string;
  info?: LinePart[];
  /** Beside Try again, a button opens System Settings (`LocalNetworkButton`). */
  settings?: true;
  /**
   * Its engine didn't show its key, or `ssh` knows none of the computer's, or another: trying again
   * is the app's to do, and the button is the ended card's, a new setup code or Connect again
   * (`EndedCard`). Its command is for that computer.
   */
  key?: true;
  /** What that button says, in place of its own words. */
  button?: string;
  checkSsh?: string;
  byCode?: true;
  others?: StopWords["others"];
  newKey?: StopWords["newKey"];
};

/**
 * What the card says when the other machine in use is unreached: why the host stopped trying, by
 * what it found; null for an ended session or another version, which have screens of their own.
 * `ssh` and its settings know the machine by its `host`, whatever it is called here.
 */
export function unreachedWords(connection: ConnectionState): UnreachedWords | null {
  const other = connection.otherComputer;
  if (!other?.current || connection.status === "connected" || connection.wait?.stopped) return null;
  const { name, host, here } = otherInside(other, connection.computer);
  // A machine over SSH is named as `ssh` knows it, whatever that name is.
  const own = connection.machine?.kept?.current !== true && isOwnAddress(host);
  const gaveUp = connection.wait?.gaveUp;
  switch (gaveUp?.why) {
    case "unreachable":
      if (other.lan) {
        const { reason, ...rest } = lanCheck(gaveUp.heldBack, here, OTHER_WORDS.tryAgain);
        return { title: MACHINE_WORDS.unreachable(name), line: [reason], ...rest };
      }
      return {
        title: MACHINE_WORDS.unreachable(name),
        line: [own ? OTHER_WORDS.checkHere(here) : OTHER_WORDS.check(name, isTailscaleHost(host))],
      };
    case "host-unknown":
      return {
        title: MACHINE_WORDS.waitsForOk(name),
        line: [MACHINE_WORDS.waitsForOkLine],
        key: true,
        button: MACHINE_WORDS.connect,
      };
    case "key-not-kept":
      return {
        title: MACHINE_WORDS.keyNotKept(name),
        line: [MACHINE_WORDS.keyNotKeptLine(host)],
        info: [MACHINE_WORDS.keyNotKeptInfo(host)],
        byCode: true,
      };
    case "sign-in-failed":
      if (gaveUp.passphrase) {
        const words = passphraseWords(name, here);
        return { ...words, button: MACHINE_WORDS[words.button] };
      }
      return sshProblem(MACHINE_WORDS.signInFailed(name), host);
    case "other-key": {
      // As a Connect again that stops at that key says it.
      const { title, line, others } = stopWords(
        { name: host, step: "connect", status: "stopped", results: {} },
        { call: "connect", result: gaveUp.result },
        here,
        isTailscaleHost(host),
        true,
        name,
      );
      return { title, line: line ?? [], key: true, button: MACHINE_WORDS.tryAgain, others };
    }
    case "key": {
      const ssh = connection.machine?.kept?.current === true;
      const { line, ...words } = KEY_FOUND.words(gaveUp.found, name, ssh, other.name, here);
      return { ...words, line: [line], key: true };
    }
  }
  const code = connection.error?.code;
  if (connection.status !== "error" || code === SESSION_ENDED || code === "PROTOCOL_MISMATCH")
    return null;
  return { title: OTHER_WORDS.failed(name), line: [MACHINE_WORDS.pressTryAgain] };
}

/** A line's words as text, a command as it is typed: for where it is one string. */
export const lineText = (line: readonly LinePart[]) =>
  line.map((part) => (typeof part === "string" ? part : part.command)).join("");

/** A line, with a command in its own face. */
export function Line({ parts }: { parts: readonly LinePart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        typeof part === "string" ? part : <code key={index}>{part.command}</code>,
      )}
    </>
  );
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
/**
 * The wait Try now was pressed in; and, for an engine whose host doesn't say when its wait began,
 * how many times the window started it afresh (Restart engine).
 */
type Presses = {
  pressed: MachineWait | null;
  press: (wait: MachineWait) => void;
  afresh: number;
  startAfresh: () => void;
};
const Pressed = createContext<Presses>({
  pressed: null,
  press: () => {},
  afresh: 0,
  startAfresh: () => {},
});

export function WaitPressProvider({ children }: { children: ReactNode }) {
  const [pressed, press] = useState<MachineWait | null>(null);
  const [afresh, setAfresh] = useState(0);
  const presses = useMemo(
    () => ({ pressed, press, afresh, startAfresh: () => setAfresh((was) => was + 1) }),
    [pressed, afresh],
  );
  return <Pressed.Provider value={presses}>{children}</Pressed.Provider>;
}

/** What the window has seen of a wait whose host doesn't say when it began. */
export type SeenAway = { slow: boolean; long: boolean };

/**
 * Whether the window has seen this connection away for `SLOW_MS`, and for `GIVE_UP_MS`, through
 * every try: for one whose host doesn't say when its wait began (this computer's own engine, which
 * its host keeps starting meanwhile). A wait is this target's, on this computer, since its latest
 * hello and the latest Restart engine: pointed elsewhere, back and gone again, or restarted, it is
 * a new one.
 */
function useSeenAway(connection: ConnectionState, afresh: number): SeenAway {
  const { target, computer, connectedAt } = connection;
  const key = `${target}\n${computer ?? ""}\n${connectedAt ?? ""}\n${afresh}`;
  const away = connection.status !== "connected";
  const [seen, setSeen] = useState<{ key: string; long: boolean } | null>(null);
  useEffect(() => {
    if (!away) return;
    const slow = setTimeout(() => setSeen({ key, long: false }), SLOW_MS);
    const long = setTimeout(() => setSeen({ key, long: true }), GIVE_UP_MS);
    return () => {
      clearTimeout(slow);
      clearTimeout(long);
    };
  }, [away, key]);
  const now = away && seen?.key === key ? seen : null;
  return { slow: now !== null, long: now?.long === true };
}

/**
 * The clock a wait's stage is read at, moved on only when it passes `SLOW_MS`; the wait's stage;
 * and Try now, which shows trying until that try ends (one more failed, or another wait), and
 * starts nothing while it is under way. After the host gave up, it starts a new wait.
 */
export function useWait(connection: ConnectionState) {
  const bridge = useBridge();
  const { wait } = connection;
  const [now, setNow] = useState(Date.now);
  const { pressed, press: setPressed, afresh, startAfresh } = useContext(Pressed);
  const trying =
    pressed !== null &&
    wait !== undefined &&
    !wait.stopped &&
    !wait.gaveUp &&
    connection.status !== "connected" &&
    connection.status !== "error" &&
    pressed.since === wait.since &&
    pressed.failed === wait.failed;
  const seen = useSeenAway(connection, afresh);
  const since = wait?.since;
  useEffect(() => {
    if (since === undefined || since + SLOW_MS <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), since + SLOW_MS - Date.now());
    return () => clearTimeout(timer);
  }, [since, now]);
  // An engine that restarts on its own update may be away longer: the end of that wait says so.
  const restarting = bridge.getState?.()?.engineUpdate?.phase === "restarting";
  const stage = waitStage(connection, now, trying, restarting ? { ...seen, long: false } : seen);
  const tryNow = () => {
    if (backgroundStopped(connection)) return void bridge.send({ type: "retry" });
    if (trying || wait?.stopped) return;
    // Restart engine: the host starts it again at once, and the window's wait starts afresh.
    if (wait === undefined && stage === "unreached" && connection.status !== "error") startAfresh();
    else if (wait !== undefined && !wait.gaveUp) setPressed(wait);
    else if (connection.status !== "error" && !wait?.gaveUp) return;
    void bridge.send({ type: "retry" });
  };
  return { now, trying, tryNow, stage };
}

/**
 * Opens Tailscale's check prompt, and asks for a fresh check once one ended: for `check`, a
 * machine's own (its `id`, or its `target` while it is first added), else the window's. It repeats
 * what the person started: an Add, or Install again, where the check has a `target`; else a connect.
 */
const CheckPrompt = createContext<{
  show: (check?: MachineCheck) => void;
  again: (check?: MachineCheck) => void;
}>({
  show: () => {},
  again: () => {},
});

// Keys are times. Two computers can start a check in the same millisecond.
const sameCheck = (a: MachineCheck | null, b: MachineCheck | undefined) =>
  a !== null && b !== undefined && a.key === b.key && a.id === b.id && a.target === b.target;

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
  const machine = connection.machine;
  // The machine whose own check a page opened the prompt for; null: the window's.
  const [chosen, setChosen] = useState<string | null>(null);
  const check =
    chosen === null ? machine?.check : machine?.list?.find((each) => each.id === chosen)?.check;
  const [open, setOpen] = useState<MachineCheck | null>(null);
  const [opened, setOpened] = useState<MachineCheck[]>([]);
  // When the check clears, an older ended check can be there again. Close the prompt either way.
  if (open && !sameCheck(open, check)) setOpen(null);
  const waiting = machine?.check;
  if (waiting?.state === "waiting" && !opened.some((each) => sameCheck(each, waiting))) {
    // Between retries a computer can still be in the same wait without a check. Keep the
    // last key for each listed computer so another prompt doesn't undo Later in that gap.
    const held = opened.filter(
      (each) => each.id !== waiting.id && machine?.list?.some((entry) => entry.id === each.id),
    );
    setOpened([...held, waiting]);
    setChosen(null);
    setOpen(waiting);
  }
  // Try again pressed on the prompt while another change runs.
  const { why, turnAway, clear } = useTurnedAway();
  // Read when pressed: what each machine's entry says then.
  const list = useRef(machine?.list);
  useEffect(() => {
    list.current = machine?.list;
  }, [machine?.list]);
  const prompt = useMemo(() => {
    const show = (check?: MachineCheck) => {
      setChosen(check?.id ?? null);
      setOpen(check ?? null);
    };
    return {
      show,
      // A try Try again starts may open the prompt again for its own check. A machine's own is
      // tried again on that machine only: added again where an Add asked, which needs no code or
      // key typed before, or paired again if its session there ended.
      again: (check?: MachineCheck) => {
        setOpened((before) => before.filter((each) => !sameCheck(each, check)));
        clear();
        const press = (
          command:
            | { type: "machineAdd"; name: string }
            | { type: "machineConnectAgain"; homeId: string },
        ) =>
          void bridge.invoke({ ...command, by: THIS_WINDOW }).then(
            (answer) => {
              if (answer?.state !== "busy") return;
              // Pressed on a page, the prompt is closed: it says why there.
              show(check);
              turnAway();
            },
            () => {},
          );
        if (check?.target !== undefined) return press({ type: "machineAdd", name: check.target });
        const homeId = check?.id;
        if (homeId === undefined) return void bridge.send({ type: "retry" });
        if (list.current?.find((each) => each.id === homeId)?.revoked)
          return press({ type: "machineConnectAgain", homeId });
        void bridge.send({ type: "retryBotHome", homeId });
      },
    };
  }, [bridge, turnAway, clear]);
  return (
    <CheckPrompt.Provider value={prompt}>
      {children}
      {open && check !== undefined && (
        <TailscaleCheckSheet
          name={check.name}
          check={check.state}
          busy={why}
          onVerify={() => {
            void bridge.send({
              type: "machineVerify",
              key: check.key,
              ...(check.id === undefined ? { target: check.target! } : { homeId: check.id }),
            });
            setOpen(null);
          }}
          onAgain={() => prompt.again(check)}
          onClose={() => setOpen(null)}
        />
      )}
    </CheckPrompt.Provider>
  );
}

/** Tailscale's check: verify in the browser, or later; once it ended, try again for a new one. */
export function TailscaleCheckSheet({
  name,
  check,
  busy = null,
  onVerify,
  onAgain,
  onClose,
}: {
  name: string;
  check: "waiting" | "ended";
  /** Why Try again started nothing, while another change to the computers runs. */
  busy?: string | null;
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
        {!waiting && busy !== null && (
          <p className="form-error" role="alert" data-testid="setup-elsewhere">
            {busy}
          </p>
        )}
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

/**
 * `own`: a computer's own check (null when it has none), in place of the window's: its button
 * opens and tries again that check only.
 */
export function useCheckLine(
  connection: ConnectionState | undefined,
  own?: MachineCheck | null,
): CheckLine | null {
  const { show, again } = useContext(CheckPrompt);
  const check = own === undefined ? connection?.machine?.check : (own ?? undefined);
  if (check === undefined) return null;
  return check.state === "waiting"
    ? {
        line: MACHINES_WORDS.checkWaiting(check.name),
        label: MACHINES_WORDS.verifyShow,
        press: () => show(check),
      }
    : {
        line: MACHINES_WORDS.checkEnded(check.name),
        label: MACHINES_WORDS.checkAgain,
        press: () => again(check),
      };
}

/** This window, as its setup presses name it, so another window can tell a setup isn't its own. */
export const THIS_WINDOW =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

/** A setup runs that another window pressed: this window's Add and Remove only say so. */
export function useSetupElsewhere() {
  const { connection } = useClawtrateState();
  const setup = connection.machine?.setup;
  return setup !== undefined && !setup.removal && setup.by !== THIS_WINDOW;
}

/**
 * Why a press on the computers does nothing now, while a change to them runs: another window's
 * setup, or anything else, a removal or a setup in this window. Null while none runs.
 */
export function useBusyLine(): string | null {
  const { connection } = useClawtrateState();
  const elsewhere = useSetupElsewhere();
  const setup = connection.machine?.setup;
  if (setup === undefined) return null;
  // One that no window pressed for, as this Mac's own card's, is in no other window.
  return elsewhere && setup.by !== undefined ? MACHINES_WORDS.setupElsewhere : MACHINES_WORDS.busy;
}

/**
 * A press on the computers turned away while another change to them runs: `why`, said until that
 * change ends or `clear`. Nothing of the press is kept for later.
 */
export function useTurnedAway() {
  const busyLine = useBusyLine();
  const [turned, setTurned] = useState(false);
  const [was, setWas] = useState(busyLine);
  if (was !== busyLine) {
    setWas(busyLine);
    if (busyLine === null) setTurned(false);
  }
  return {
    busyLine,
    // The host may turn a press away before the window hears of the change that runs.
    why: turned ? (busyLine ?? MACHINES_WORDS.busy) : null,
    turnAway: useCallback(() => setTurned(true), []),
    clear: useCallback(() => setTurned(false), []),
  };
}

/** Connect again of one computer, over SSH or by a setup code, as its card draws it. */
export type Again = {
  /** Its run, a setup of it or Retry is under way. */
  connecting: boolean;
  /** It is a Connect again that Cancel ends (`useCancelAgain`): by a code, only while it waits. */
  cancels: boolean;
  /** Its wait for a yes there, while it is in one. */
  join: JoinWait | undefined;
  /** Why the latest one failed, in the words an add of it says. */
  failed: StopWords | null;
};

/** `entry`: that computer's; `here`: this one, as the app says it. */
export function againOf(
  connection: ConnectionState,
  entry: Pick<KeptMachineEntry, "name" | "target" | "trying" | "failed"> | undefined,
  here: string,
  tailscale = entry !== undefined && isTailscaleHost(entry.target),
): Again {
  const run = connection.machine?.run;
  const runs = entry !== undefined && run?.status === "running" && run.name === entry.target;
  const connecting = runs || entry?.trying === true;
  const result = connecting ? undefined : entry?.failed;
  return {
    connecting,
    cancels: runs && run.again === true,
    join: runs && run.again ? waitingJoin(connection.machine?.setup?.join) : undefined,
    failed:
      entry === undefined || result === undefined
        ? null
        : stopWords(
            { name: entry.target, step: "connect", status: "stopped", results: {} },
            { call: "connect", result },
            here,
            tailscale,
            true,
            entry.name,
          ),
  };
}

/** The button of a Connect again that failed: as an add says it, or Connect again where it has none. */
export const againLabel = (failed: StopWords | null) =>
  failed?.button ? MACHINE_WORDS[failed.button] : MACHINES_WORDS.connectAgain;

/**
 * Make a new key's question for a computer reached over SSH (`homeId`; without it, the one in use):
 * its engine makes one there, and the app connects it again. Where that then fails, it closes, as
 * the computer's page says why.
 */
export function MakeNewKeyThere({
  name,
  homeId,
  ...rest
}: {
  name: string;
  homeId?: string | undefined;
} & Omit<Parameters<typeof MakeNewKey>[0], "here" | "there">) {
  const bridge = useBridge();
  const renew = async () => {
    const { state } = await bridge.invoke({
      type: "machineConnectAgain",
      by: THIS_WINDOW,
      newKey: true,
      ...(homeId === undefined ? {} : { homeId }),
    });
    if (state === "done") return { kind: "made" } as const;
    if (state === "no-new-key") return { kind: "failed" } as const;
    if (state === "other-installation") return { kind: "replaced" } as const;
    if (state === "key-unconfirmed")
      return { line: `Couldn't check the key on ${name}. Check the connection and try again.` };
    return state === "busy" ? { line: MACHINES_WORDS.busy } : null;
  };
  return <MakeNewKey here={name} there={{ name, renew }} {...rest} />;
}

/** What a person who knows why can do in Terminal: closed until it is asked for. */
export function OtherWays({
  others: { line, code },
}: {
  others: NonNullable<StopWords["others"]>;
}) {
  return (
    <details className="b-disclosure other-ways" data-testid="other-ways">
      <summary>
        <ChevronIcon />
        {MACHINE_WORDS.otherWays}
      </summary>
      <div className="b-disclosure-body">
        <p>{line}</p>
        <CommandLine command={code} label="Copy command" />
      </div>
    </details>
  );
}

/** Why a Connect again failed, in a card's text: its title, its line under it, and the rest behind an "i". */
export function AgainFailed({ words }: { words: StopWords }) {
  const infoId = useId();
  return (
    <>
      <small data-testid="again-failed">
        {/* A line above another here, so it ends as one; a heading elsewhere has no full stop. */}
        {/[.!?]$/.test(words.title) ? words.title : `${words.title}.`}
        {words.info && <InfoTip id={infoId} about={words.title} />}
      </small>
      {words.line && (
        <small>
          <Line parts={words.line} />
        </small>
      )}
      {words.info && (
        <InfoCard id={infoId}>
          <Line parts={words.info} />
        </InfoCard>
      )}
    </>
  );
}

/**
 * Connect again of the computer `homeId` by a setup code from this window: under way with its sheet
 * open or closed, its wait for a yes there, and why the latest code failed.
 */
export function useCodeAgain(homeId: string | undefined): Again {
  const { connection } = useClawtrateState();
  const adding = useCodeAddUnderWay();
  const failed = useCodeLeft(homeId);
  const setup = connection.machine?.setup;
  const connecting = homeId !== undefined && adding?.again?.homeId === homeId;
  const join = connecting && setup?.by === THIS_WINDOW ? waitingJoin(setup.join) : undefined;
  return { connecting, cancels: join !== undefined, join, failed };
}

/**
 * Ends the Connect again under way for `homeId`'s computer, or for the one in use; `code`: by a
 * setup code, whose wait for a yes it ends.
 */
export function useCancelAgain(code: boolean) {
  const bridge = useBridge();
  return (homeId?: string) =>
    void bridge
      .invoke(
        code
          ? { type: "otherComputerCancel" }
          : { type: "machineConnectAgain", cancel: true, ...(homeId ? { homeId } : {}) },
      )
      .catch(() => {});
}

/**
 * Holds the keyboard's place through a press on a computer's card. Once the words of its state
 * (`said`) change and the button pressed is gone with the old ones, focus left nowhere goes to
 * `place`, and `announce` says the new state, until one that `rests`; what it said goes with the
 * card. Gives the press's listener.
 */
export function useHeldPress({
  said,
  rests,
  place,
  announce,
}: {
  said: string | null;
  rests: boolean;
  place: () => HTMLElement | null;
  announce?: ((text: string) => void) | null;
}) {
  const pressed = useRef<Element | null>(null);
  const last = useRef(said);
  const spoke = useRef(false);
  const latest = useRef({ rests, place, announce });
  useEffect(() => {
    latest.current = { rests, place, announce };
  });
  useEffect(() => {
    if (last.current === said) return;
    last.current = said;
    if (pressed.current === null || pressed.current.isConnected) return;
    const { rests, place, announce } = latest.current;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) place()?.focus();
    if (said !== null) {
      announce?.(said);
      spoke.current = true;
    }
    if (rests) pressed.current = null;
  }, [said]);
  useEffect(
    () => () => {
      if (spoke.current) latest.current.announce?.("");
    },
    [],
  );
  return (event: ReactMouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    // A name's own buttons (Rename, Save) keep the keyboard's place themselves.
    if (button !== null && !button.closest(".pd-acts")) pressed.current = button;
  };
}

/**
 * The check the cards of the computer in use read: a machine over SSH reads its own only, as its
 * entry says it, never one another machine's setup holds; a computer by setup code reads none. A
 * host that lists no entries says it by name.
 */
export function ownCheck(connection: ConnectionState): MachineCheck | null {
  const machine = connection.machine;
  if (machine?.kept?.current !== true) return null;
  const used = machine.list?.find((each) => each.current);
  if (used !== undefined) return used.check ?? null;
  return machine.check?.name === machine.kept.name ? machine.check : null;
}

/**
 * The finished setup of the machine over SSH in use, if it is the latest run: a run goes by the
 * name ssh knows, whatever the machine is called here.
 */
export function addedInUse({ machine }: ConnectionState): MachineRun | null {
  if (machine?.kept?.current !== true || machine.run?.status !== "done") return null;
  const target = machine.list?.find((each) => each.current)?.target ?? machine.kept.name;
  return machine.run.name === target ? machine.run : null;
}

/**
 * Whether the window shows the machine over SSH in use. Until that machine's client is up, the
 * window shows this computer's engine: told apart by id, as both may be called the same. A host
 * that gives no ids says it by name.
 */
export function onSavedMachine({
  botHomeId,
  connection: { machine, computer },
}: Pick<ClawtrateState, "botHomeId" | "connection">): boolean {
  if (machine?.kept?.current !== true) return false;
  const id = machine.list?.find((each) => each.current)?.id;
  return id === undefined || botHomeId === undefined
    ? machine.kept.name === computer
    : id === botHomeId;
}

/**
 * The listed computer a sheet's code is for, whose session there ended: its home's id and name, and
 * whether it is this Mac's background engine. `name` is as a sentence has it inside, `listed` as the
 * list has it, for the head of one.
 */
export type ConnectAgain = {
  homeId: string;
  name: string;
  listed: string;
  thisMac?: true | undefined;
};

/**
 * Opens the sheet from anywhere in the window, filled in with a link when one came. `onConnected`:
 * called with the answer once its code connects, before the sheet closes, for a sheet under it to
 * close too. `again`: the computer its code connects again. `addsOverSsh`: the sheet is Add a
 * computer itself, where nothing names another one: it says where to get a code from the start, and
 * this goes on over SSH instead.
 */
const SheetOpener = createContext<
  (
    link?: string,
    onConnected?: (answer: Connected) => void,
    again?: ConnectAgain,
    addsOverSsh?: () => void,
  ) => void
>(() => {});
export const useOpenOtherComputer = () => useContext(SheetOpener);

/** The window can reopen Add a computer with the saved SSH target filled in. */
const CheckSsh = createContext<((target: string) => void) | undefined>(undefined);

/**
 * A code adds a connection of its own. An SSH entry is not a code session to renew. Without a
 * `target` there is no name to check, and the code is the first way on.
 */
export function SshChoices({
  target,
  primaryCode = target === undefined,
  onCheck,
  onConnected,
}: {
  target?: string | undefined;
  primaryCode?: boolean;
  onCheck?: ((target: string) => void) | undefined;
  onConnected?: (() => void) | undefined;
}) {
  const open = useOpenOtherComputer();
  const add = useContext(CheckSsh);
  const check = onCheck ?? add;
  return (
    <>
      {check && target !== undefined && (
        <button type="button" className="button" onClick={() => check(target)}>
          {MACHINE_WORDS.checkSsh}
        </button>
      )}
      <button
        type="button"
        className="button"
        data-variant={primaryCode ? "primary" : undefined}
        onClick={() => open("", onConnected)}
      >
        {MACHINE_WORDS.connectByCode}
      </button>
    </>
  );
}

/**
 * Enter link: ends the wait for a yes that `cancel` ends and, once it is over, opens the sheet for
 * the link its command printed. No sheet when there was no wait any more, as one let in meanwhile.
 * `link`: one that was opened, which the sheet opens with, whether or not the wait was over.
 */
const LinkEnterer = createContext<
  (
    cancel: "otherComputerCancel" | "backgroundEngineCancel",
    link?: string,
    again?: ConnectAgain,
    onConnected?: (answer: Connected) => void,
  ) => void
>(() => {});
export const useEnterLink = () => useContext(LinkEnterer);

/**
 * A setup code's add this window started, until its answer comes: its text, name and answer. For a
 * computer connected again (`again`), never the text: its code isn't shown twice.
 */
type CodeAdd = {
  text: string;
  name: string;
  again?: ConnectAgain | undefined;
  answer: Promise<OtherComputerAnswer>;
};
const CodeAddUnderWay = createContext<CodeAdd | null>(null);
/** The setup code's add from this window that is under way: Add a computer opens it again. */
export const useCodeAddUnderWay = () => useContext(CodeAddUnderWay);

/**
 * Why the latest setup code for the computer `homeId` failed, for its page once the sheet is
 * closed. Gone at the next code, and once that computer connects.
 */
type CodeLeft = { homeId: string; failed: SheetProblem };
const CodeLeftOver = createContext<CodeLeft | null>(null);

/** That, for the computer `homeId`, as its card draws a failed Connect again. */
export function useCodeLeft(homeId: string | undefined): StopWords | null {
  const left = useContext(CodeLeftOver);
  if (left === null || left.homeId !== homeId) return null;
  const { line, reason } = left.failed;
  return { title: line, ...(reason ? { line: [reason] } : {}) };
}

/**
 * The latest chat link the host gave, held until the sidebar can open it: one that launched the app
 * arrives before there is a sidebar. `done` lets go of that link, not of a newer one.
 */
const HeldChatLink = createContext<{
  link: Exclude<ChatLinkDelivery, { status: "pair" }> | null;
  done: (id: number) => void;
}>({ link: null, done: () => {} });
export const useHeldChatLink = () => useContext(HeldChatLink);

/** Held to come to the window, these do nothing in it. */
const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);

/** Closing the warning leaves the same action on the computer's page. */
export function SavePairing({ home, later }: { home: BotHome; later?: () => void }) {
  const bridge = useBridge();
  const [state, setState] = useState<"ready" | "saving" | "failed">("ready");
  const save = async () => {
    if (state === "saving") return;
    setState("saving");
    const saved = await bridge
      .invoke({ type: "otherComputerSave", homeId: home.id })
      .catch(() => false);
    setState(saved ? "ready" : "failed");
  };
  const line = `The connection to ${homeInside(home)} lasts only until you quit Clawtrate.`;
  const problem = state === "failed" && (
    <span role="alert" className="form-error">
      Couldn’t save the connection. Try again when secure storage is available.
    </span>
  );
  const button = (
    <button
      type="button"
      className="button"
      data-variant="primary"
      aria-disabled={state === "saving"}
      onClick={() => void save()}
    >
      {state === "saving" ? "Saving…" : "Save again"}
    </button>
  );
  if (!later)
    return (
      <div className="facts settings-card">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{line}</span>
            {problem}
          </span>
          {button}
        </div>
      </div>
    );
  return (
    <Dialog
      kind="confirm"
      labelledBy="save-pair-title"
      describedBy="save-pair-line"
      focusSelf
      onClose={later}
      testId="temporary-computer"
    >
      <div className="b-confirm">
        <h2 id="save-pair-title">Couldn’t save this connection</h2>
        <p id="save-pair-line">{line}</p>
        {problem}
        <div className="b-actions">
          <button type="button" className="button" onClick={later}>
            Later
          </button>
          {button}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Holds the sheet for the window, and opens it for a setup link from another app. A chat link is
 * held for the sidebar (`useHeldChatLink`). `onSsh` goes on to adding a computer over SSH, once the
 * sheet is closed.
 */
export function OtherComputerSheetProvider({
  here,
  onSsh,
  settingsOpen = false,
  children,
}: {
  here: string;
  onSsh?: (target?: string) => void;
  settingsOpen?: boolean;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const [open, setOpen] = useState<{
    link: string;
    at: number;
    onConnected?: ((answer: Connected) => void) | undefined;
    again?: ConnectAgain | undefined;
    addsOverSsh?: (() => void) | undefined;
  } | null>(null);
  const [chatLink, setChatLink] = useState<Exclude<ChatLinkDelivery, { status: "pair" }> | null>(
    null,
  );
  // The add stays under way when its sheet is closed: the sheet opened again shows it.
  const [adding, setAdding] = useState<CodeAdd | null>(null);
  const [left, setLeft] = useState<CodeLeft | null>(null);
  // How an add's wait for a yes ended while its sheet was closed, for the next sheet to say.
  const [missed, setMissed] = useState<SheetProblem | null>(null);
  const { botHomes } = useClawtrateState();
  const [later, setLater] = useState<string[]>([]);
  const temporary = botHomes?.find((home) => home.unsavedPairing && !later.includes(home.id));
  if (later.some((id) => !botHomes?.some((home) => home.id === id && home.unsavedPairing)))
    setLater(later.filter((id) => botHomes?.some((home) => home.id === id && home.unsavedPairing)));
  // Once it is connected, nothing is left to say of its code.
  if (left !== null && botHomes?.some((home) => home.id === left.homeId && home.connected))
    setLeft(null);
  // Read when an answer comes: a sheet that is open says itself why it failed.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = open !== null;
  }, [open]);
  const add = useCallback(
    (text: string, name: string, again?: ConnectAgain) => {
      const held: CodeAdd = {
        text: again ? "" : text,
        name,
        again,
        answer: bridge.invoke(connectCommand(text, again)),
      };
      setAdding(held);
      setLeft(null);
      const done = (failed: SheetProblem | null, waited = false) => {
        setAdding((now) => (now === held ? null : now));
        if (!failed || failed.added || shown.current) return;
        if (again) setLeft({ homeId: again.homeId, failed });
        else if (waited) setMissed(failed);
      };
      held.answer.then(
        (answer) =>
          done(
            isConnected(answer) || answer.kind === "cancelled"
              ? null
              : connectProblem(
                  answer,
                  here,
                  again,
                  null,
                  again?.name ?? name,
                  bridge.info.setup?.platform,
                ),
            answer.kind === "not-let-in",
          ),
        () => done({ line: OTHER_WORDS.failed(name) }),
      );
      return held;
    },
    [bridge, here],
  );
  const taker = useRef<((link: string) => void) | null>(null);
  // Counts the links and the presses that open the sheet: the latest one counts.
  const opened = useRef(0);
  useEffect(
    () =>
      bridge.onChatLink?.((delivery) => {
        if (delivery.status !== "pair") return setChatLink(delivery);
        // Its sheet takes the window, so a chat link still waiting is offered instead of opening.
        choseElsewhere();
        // One a command printed has its engine's key: it is for the wait that shows the command.
        const { link } = delivery;
        const at = ++opened.current;
        if (taker.current && link.includes("&key=")) {
          // A sheet about to open for a link from a moment before opens with this one.
          setOpen((now) => (now?.link ? { ...now, link } : now));
          taker.current(link);
        } else setOpen({ link, at });
      }),
    [bridge],
  );
  const done = useCallback(
    (id: number) => setChatLink((held) => (held?.id === id ? null : held)),
    [],
  );
  const held = useMemo(() => ({ link: chatLink, done }), [chatLink, done]);
  // One that shows what waits gives way to anything the person does before it can.
  const waitingId = chatLink?.status === "waiting" ? chatLink.id : null;
  useEffect(() => {
    if (waitingId === null) return;
    const acted = (event: Event) => {
      if (event instanceof KeyboardEvent && MODIFIERS.has(event.key)) return;
      done(waitingId);
    };
    window.addEventListener("pointerdown", acted, true);
    window.addEventListener("keydown", acted, true);
    return () => {
      window.removeEventListener("pointerdown", acted, true);
      window.removeEventListener("keydown", acted, true);
    };
  }, [waitingId, done]);
  const enter = useCallback<ContextType<typeof LinkEnterer>>(
    (type, link, again, onConnected) => {
      // Without a link it counts once it opens the sheet: pressed twice, the first one still does.
      const since = link ? ++opened.current : opened.current;
      void bridge
        .invoke(
          type === "otherComputerCancel"
            ? { type: "otherComputerCancel" }
            : { type: "backgroundEngineCancel" },
        )
        .then(
          (ended) => {
            // Not over the sheet of a link that was opened since.
            if ((ended || link) && since === opened.current)
              setOpen({ link: link ?? "", at: ++opened.current, onConnected, again });
          },
          () => {},
        );
    },
    [bridge],
  );
  const close = () => {
    // One for a computer or a link of its own didn't say it: the next plain one does.
    if (!open?.again && !open?.link) setMissed(null);
    setOpen(null);
  };
  const overSsh = open?.addsOverSsh ?? onSsh;
  return (
    <SheetOpener.Provider
      value={(link = "", onConnected, again, addsOverSsh) =>
        setOpen({ link, at: ++opened.current, onConnected, again, addsOverSsh })
      }
    >
      <CodeAddUnderWay.Provider value={adding}>
        <CodeLeftOver.Provider value={left}>
          <LinkEnterer.Provider value={enter}>
            <HeldChatLink.Provider value={held}>
              <OpenedLinkTaker.Provider value={taker}>
                <CheckSsh.Provider value={onSsh}>{children}</CheckSsh.Provider>
              </OpenedLinkTaker.Provider>
            </HeldChatLink.Provider>
          </LinkEnterer.Provider>
        </CodeLeftOver.Provider>
      </CodeAddUnderWay.Provider>
      {!open && !adding && temporary && (
        <SavePairing
          key={temporary.id}
          home={temporary}
          later={() => setLater((ids) => [...ids, temporary.id])}
        />
      )}
      {open && (
        <OpenedLinkTaker.Provider value={taker}>
          <FromSettings.Provider value={settingsOpen}>
            <ConnectOtherSheet
              key={open.at}
              here={here}
              initial={open.link}
              adding={adding}
              onAdd={add}
              onConnected={open.onConnected}
              again={open.again}
              missed={open.again || open.link ? null : missed}
              adds={open.addsOverSsh !== undefined}
              onSsh={
                overSsh &&
                (() => {
                  // Closed first: the keyboard is back where it was before the next sheet takes it.
                  flushSync(close);
                  overSsh();
                })
              }
              onClose={close}
            />
          </FromSettings.Provider>
        </OpenedLinkTaker.Provider>
      )}
    </SheetOpener.Provider>
  );
}

const connectCommand = (
  text: string,
  again?: ConnectAgain,
): Extract<BridgeCommand, { type: "otherComputerConnect" }> => ({
  type: "otherComputerConnect",
  text,
  by: THIS_WINDOW,
  ...(again && { homeId: again.homeId }),
});

/**
 * Panels 2 and 3: paste the link; it says where it leads before anything connects. `adding`: an add
 * this window started, still under way, which the sheet shows; `onAdd` starts one. `again`: the
 * computer it connects again; a press while another change runs then says why and sends nothing,
 * and what was typed stays.
 */
export function ConnectOtherSheet({
  here,
  initial,
  adding = null,
  onAdd,
  onConnected,
  again,
  missed = null,
  adds = false,
  onSsh,
  onClose,
}: {
  here: string;
  initial: string;
  adding?: CodeAdd | null;
  onAdd?: (text: string, name: string, again?: ConnectAgain) => CodeAdd;
  /** Once its code connects, before it closes. */
  onConnected?: ((answer: Connected) => void) | undefined;
  again?: ConnectAgain | undefined;
  /** What it opens saying. */
  missed?: SheetProblem | null;
  /** It is Add a computer itself (`SheetOpener`). */
  adds?: boolean;
  onSsh?: (() => void) | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const busyLine = useBusyLine();
  // Read when an answer comes: what runs then, not at the press.
  const why = useRef(busyLine);
  useEffect(() => {
    why.current = busyLine;
  }, [busyLine]);
  const [text, setText] = useState(adding?.text ?? initial);
  // Only an edit or Paste opens a work invitation. Never a link delivered by the system.
  const [work, setWork] = useState<{ text: string; invitation: WorkInvitation } | null>(null);
  // What the host read, for the text it read: a read of older text is never shown.
  const [held, setRead] = useState<{ text: string; read: OtherComputerRead } | null>(null);
  const read = held?.text === text && text.trim() !== "" ? held.read : null;
  const [problem, setProblem] = useState<SheetProblem | null>(missed);
  // The add this sheet waits on: its own, or the one under way when it opened.
  const [mine, setMine] = useState<CodeAdd | null>(adding);
  // A link opened while that add goes on, in the field once it is over, unless it connected.
  const next = useRef(adding ? initial : "");
  const busy = mine !== null;
  const setup = connection.machine?.setup;
  const join = busy && setup?.by === THIS_WINDOW ? waitingJoin(setup.join) : undefined;
  const [where, setWhere] = useState(false);
  const fieldId = useId();
  // The link is read by the host as it is pasted or typed; nothing dials until Connect.
  useEffect(() => {
    if (text.trim() === "") return;
    if (isWorkInvitationText(text)) {
      setRead({ text, read: { kind: "invalid" } });
      return;
    }
    let current = true;
    bridge.invoke({ type: "otherComputerRead", text }).then(
      (answer) => current && setRead({ text, read: answer }),
      () => current && setRead({ text, read: { kind: "invalid" } }),
    );
    return () => {
      current = false;
    };
  }, [bridge, text]);
  useEffect(() => {
    if (mine === null) return;
    let current = true;
    mine.answer.then(
      (answer) => {
        if (!current) return;
        setMine(null);
        const link = next.current;
        next.current = "";
        if (answer.kind === "cancelled" || (link && !isConnected(answer))) return setText(link);
        if (!isConnected(answer))
          return setProblem(
            connectProblem(
              answer,
              here,
              again,
              why.current,
              again?.name ?? mine.name,
              bridge.info.setup?.platform,
            ),
          );
        onConnected?.(answer);
        onClose();
      },
      () => {
        if (!current) return;
        setMine(null);
        setProblem({ line: OTHER_WORDS.failed(mine.name) });
      },
    );
    return () => {
      current = false;
    };
  }, [mine, here, again, onConnected, onClose]);
  // Its bots came: the sheet closes, as it does on a code that connects. After a wait for a yes it
  // stays, and says where they are.
  const { botHomes } = useClawtrateState();
  const added = problem?.added;
  const addedHome = added && botHomes?.find((home) => home.id === added.homeId);
  const loaded = addedHome?.connected === true && !added?.waited;
  useEffect(() => {
    if (!loaded) return;
    onConnected?.({ kind: "connected" });
    onClose();
  }, [loaded, onConnected, onClose]);
  const connect = () => {
    if (read?.kind !== "read" || busy || problem?.added) return;
    if (again && why.current !== null) return setProblem({ line: why.current });
    const name = read.there ? OTHER_WORDS.thatComputer : computerAt(read.host);
    setProblem(null);
    setMine(
      onAdd?.(text, name, again) ?? {
        text,
        name,
        answer: bridge.invoke(connectCommand(text, again)),
      },
    );
  };
  // A newer paste or an edit supersedes the clipboard read, including its error.
  const pasteTurn = useRef(0);
  const changeCode = (value: string) => {
    if (busy) return;
    pasteTurn.current++;
    setProblem(null);
    const invitation = readWorkInvitation(value);
    if (invitation) {
      setText("");
      const platform = bridge.info.setup?.platform;
      if ((platform && platform !== "darwin") || !bridge.joinWork)
        return setProblem({
          line: "Paste this code in Clawtrate on the Mac where the bots will work.",
        });
      setWork({ text: value, invitation });
    } else setText(value);
  };
  // Only a setup link or work invitation comes back through the host.
  const notALink = { line: OTHER_WORDS.problems.invalid };
  const paste = () => {
    if (!bridge.pasteSetupLink) return document.getElementById(fieldId)?.focus();
    const turn = ++pasteTurn.current;
    bridge.pasteSetupLink().then(
      (link) => {
        if (turn !== pasteTurn.current) return;
        if (link === null) return setProblem(notALink);
        changeCode(link);
      },
      () => {
        if (turn === pasteTurn.current) setProblem(notALink);
      },
    );
  };
  if (work) return <WorkConsent {...work} onClose={onClose} />;
  return (
    <Dialog kind="confirm" labelledBy="other-title" onClose={onClose} testId="other-computer">
      <ConnectOtherBody
        here={here}
        text={text}
        read={read}
        problem={problem}
        addedHome={addedHome}
        busy={busy}
        wait={join && { join, computer: again?.name ?? mine!.name }}
        where={where}
        adds={adds}
        fieldId={fieldId}
        onCancel={() => void bridge.invoke({ type: "otherComputerCancel" })}
        onEnter={(link) => {
          if (link) next.current = link;
          void bridge.invoke({ type: "otherComputerCancel" });
        }}
        onText={changeCode}
        onPaste={paste}
        onConnect={connect}
        onWhere={() => setWhere(true)}
        onSsh={again ? undefined : onSsh}
        onClose={onClose}
      />
    </Dialog>
  );
}

function SheetHead({ adds, onClose }: { adds: boolean; onClose: () => void }) {
  return (
    <div className="other-sheet-head">
      <h2 id="other-title" tabIndex={-1}>
        {adds ? MACHINE_WORDS.addTitle : OTHER_WORDS.title}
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
  );
}

/** The sheet's content for one state of it: what the tests and pictures draw. */
export function ConnectOtherBody({
  here,
  text,
  read,
  problem,
  addedHome,
  busy,
  wait,
  where,
  adds = false,
  fieldId,
  onCancel = () => {},
  onEnter = () => {},
  onText,
  onPaste,
  onConnect,
  onWhere,
  onSsh,
  onClose,
}: {
  here: string;
  text: string;
  read: OtherComputerRead | null;
  problem: SheetProblem | null;
  /** The bot home of `problem.added`. */
  addedHome?: BotHome | undefined;
  busy: boolean;
  /** Its wait for a yes there: in place of the code's field, with Cancel. */
  wait?: { join: JoinWait; computer: string } | undefined;
  where: boolean;
  /** It is Add a computer itself: where to get a code shows from the start, before SSH. */
  adds?: boolean;
  fieldId: string;
  onCancel?: () => void;
  onEnter?: (link?: string) => void;
  onText: (text: string) => void;
  onPaste: () => void;
  onConnect: () => void;
  onWhere: () => void;
  onSsh?: (() => void) | undefined;
  onClose: () => void;
}) {
  const ready = read?.kind === "read" && !busy && !problem?.added;
  const shown =
    problem ?? (read && read.kind !== "read" ? { line: OTHER_WORDS.problems[read.kind] } : null);
  // The field goes with the wait and comes back after it: the keyboard's place goes along.
  const waiting = wait !== undefined;
  const waits = useRef(waiting);
  const title = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (waits.current === waiting) return;
    waits.current = waiting;
    (waiting ? title.current : document.getElementById(fieldId))?.focus();
  }, [waiting, fieldId]);
  if (wait)
    return (
      <div className="b-confirm other-sheet">
        <SheetHead adds={adds} onClose={onClose} />
        <JoinWaiting {...wait} title={title} />
        <div className="b-actions other-sheet-foot">
          {/* The code's field comes back either way, for the link. */}
          <JoinButtons join={wait.join} onCancel={onCancel} onEnter={onEnter} />
        </div>
      </div>
    );
  return (
    <div className="b-confirm other-sheet">
      <SheetHead adds={adds} onClose={onClose} />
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
          readOnly={busy}
          data-b-focus
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            // A link from another app opens this filled in: a key held since then connects nothing
            // (#5578).
            if (!event.repeat) onConnect();
          }}
        />
        {text === "" && !busy && (
          <button type="button" className="button" onClick={onPaste}>
            {OTHER_WORDS.paste}
          </button>
        )}
      </div>
      {read?.kind === "read" && !shown && (
        <p className="other-fine" data-testid="other-leads">
          {read.there
            ? OTHER_WORDS.leadsThere
            : read.here
              ? OTHER_WORDS.leadsHere(read.host, here)
              : read.lan
                ? OTHER_WORDS.leadsToLan(shownComputer(computerAt(read.host)))
                : OTHER_WORDS.leadsTo(read.host)}
        </p>
      )}
      {read?.kind === "read" && read.asks && !shown && (
        <p className="other-fine" data-testid="other-asks">
          {OTHER_WORDS.asksForLan(here)}
        </p>
      )}
      <AddedNote
        home={addedHome}
        name={shown?.added?.name}
        waited={shown?.added?.waited}
        onPasteCode={() => {
          onText("");
          document.getElementById(fieldId)?.focus();
        }}
      />
      {shown && !shown.added && (
        <div role="alert" data-testid="other-problem">
          <p className="form-error">{shown.line}</p>
          {shown.reason && <p className="other-fine">{shown.reason}</p>}
          {shown.settings && <LocalNetworkButton />}
        </div>
      )}
      {adds ? (
        <CodeFirst here={here} onSsh={onSsh} />
      ) : (
        where && <WhereCode here={here} onSsh={onSsh} />
      )}
      <div className="b-actions other-sheet-foot">
        {!where && !adds && (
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
  const { botHomes } = useClawtrateState();
  const remembered = connection.otherComputer;
  const home = botHomes?.find((each) => each.thisMac && each.name === remembered?.name);
  // Only the desktop app on its own engine works with another computer.
  if (bridge.info?.kind !== "desktop") return null;
  return (
    <div className="facts settings-card" data-testid="other-way-in">
      <div className="settings-card-row">
        <Mark />
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap">
            {remembered
              ? OTHER_WORDS.remembered(home ? homeInside(home) : remembered.name)
              : OTHER_WORDS.wayIn}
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
 * when the card shows, and never out of a dialog that is open over it. A key the person is still
 * pressing must not press that: whatever had the keyboard and is still on screen keeps it, and the
 * card is said by `announce` instead; what went with the chat gives it to the card's title.
 */
export function useFocusOnShow(focus: boolean, announce: (text: string) => void) {
  const main = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  // Read as the card is first drawn, while the chat it takes the place of is still there.
  const [held] = useState(() => {
    const active = focus && typeof document !== "undefined" ? document.activeElement : null;
    return active === null || active === document.body ? null : active;
  });
  useEffect(() => {
    if (!focus) return;
    if (held?.isConnected && held.getClientRects().length > 0)
      return announce(title.current?.textContent ?? "");
    if (document.activeElement?.closest("dialog, [role=dialog], [role=alertdialog]")) return;
    (held ? title : main).current?.focus({ preventScroll: true });
  }, [focus, held, announce]);
  return { main, title };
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
 * The rail foot's word for the other machine while its bots load: connecting, reconnecting while
 * Try now is under way, not connected once nothing tries, then connected; null once they are there.
 */
export function loadingWord(view: MachineView): string | null {
  if (view === "opening" || view === "slow") return OTHER_WORDS.connectingWord;
  if (view === "trying") return OTHER_WORDS.trying;
  if (view === "unreached" || view === "stopped") return MACHINES_WORDS.notConnected;
  return view === "connected" ? MACHINES_WORDS.connectedWord : null;
}

/**
 * The rail foot's word for the engine while it is away, under the computer's name, so it doesn't
 * say the name again as the strip does: the wait's, or the restart of its own update
 * (`restarting`), or this computer's own engine not responding; null for anything else, which says
 * its own.
 */
export function footWords(
  connection: ConnectionState,
  stage: WaitStage,
  restarting = false,
): string | null {
  if (!connection.engine || connection.status === "connected") return null;
  if (stage === "opening" || stage === "slow" || stage === "trying")
    return restarting ? OTHER_WORDS.restartingWord : loadingWord(stage);
  return stage === "unreached" && connection.wait === undefined && connection.status !== "error"
    ? OTHER_WORDS.notResponding
    : null;
}

/** A wait's line: connecting, still connecting, or trying again. */
export const waitLine = (stage: WaitStage, name: string) =>
  stage === "opening"
    ? OTHER_WORDS.connecting(name)
    : stage === "trying"
      ? OTHER_WORDS.tryingAgain(name)
      : OTHER_WORDS.stillConnecting(name);

/**
 * The machine's page in Settings while the app waits for it: the wait's line and Try now, there
 * all along; once nothing tries, what stopped it and Try again. While its engine restarts on its
 * own update (`restarting`, and `long` once that takes longer than usual) it says so, with nothing
 * to press: the app tries every second until the engine is back. Focus stays where it is.
 */
export function WaitCard({
  connection,
  restarting = false,
  long = false,
  check,
  nameRow,
}: {
  connection: ConnectionState;
  restarting?: boolean;
  long?: boolean;
  /** Its Name row, on its page. */
  nameRow?: ReactNode;
  /** The check of the computer in use, in place of the window's (`ownCheck`). */
  check?: MachineCheck | null;
}) {
  const other = otherInside(connection.otherComputer!, connection.computer);
  const { stage, trying, tryNow } = useWait(connection);
  const checked = useCheckLine(connection, check);
  const stopped = stage === "stopped";
  const unreached = stage === "unreached" && checked === null ? unreachedWords(connection) : null;
  const infoId = useId();
  const choices = unreached?.checkSsh || unreached?.byCode;
  const under = unreached?.settings || unreached?.code || choices;
  const restart = restarting && checked === null && unreached === null && !stopped;
  const press = (checked !== null || !stopped) && !restart && (
    <button
      type="button"
      className="button"
      data-variant={unreached?.byCode ? undefined : "primary"}
      aria-disabled={(checked === null && trying) || undefined}
      onClick={checked?.press ?? tryNow}
    >
      {checked?.label ??
        (unreached ? (unreached.button ?? OTHER_WORDS.tryAgain) : OTHER_WORDS.tryNow)}
    </button>
  );
  return (
    <div className="facts settings-card" data-testid="other-waiting">
      <div className="settings-card-row">
        <span className="settings-card-text" role="status" aria-atomic="true">
          <span className="settings-card-title other-wrap">
            {checked?.line ??
              (stopped
                ? OTHER_WORDS.failed(other.name)
                : (unreached?.title ??
                  (restart ? restartingOn(other.name) : waitLine(stage, other.name))))}
            {unreached?.info && <InfoTip id={infoId} about={unreached.title} />}
          </span>
          {unreached?.info && (
            <InfoCard id={infoId}>
              <Line parts={unreached.info} />
            </InfoCard>
          )}
          {checked === null &&
            (stopped ? (
              <small>{OTHER_WORDS.removeAndAddAgain}</small>
            ) : restart ? (
              long && <small>{longRestartLine()}</small>
            ) : (
              unreached && (
                <small>
                  <Line parts={unreached.line} />
                </small>
              )
            ))}
        </span>
        {!under && press}
      </div>
      {unreached?.code && (
        <div className="other-code">
          <CommandLine command={unreached.code} label="Copy command" />
        </div>
      )}
      {under && (
        <div className="settings-card-row other-actions">
          {unreached?.settings && <LocalNetworkButton />}
          {choices && <SshChoices target={unreached?.checkSsh} />}
          {press}
        </div>
      )}
      {unreached?.others && <OtherWays others={unreached.others} />}
      {nameRow}
    </div>
  );
}

/** The three characters the loader shows, the app's own pink Lantern, blue Clawling and yellow Shellfolk. */
export const CREW: Array<{ choice: AvatarChoice; variation: AvatarVariation }> = [
  { choice: firstChoice("lantern", "pink"), variation: { gaze: [0.75, 0.18], blink: 1800 } },
  { choice: firstChoice("clawling", "blue"), variation: { gaze: [0, 0.18], blink: 0 } },
  { choice: firstChoice("shellfolk", "yellow"), variation: { gaze: [-0.7, 0.18], blink: 3600 } },
];

/**
 * Loading the other machine's bots: the characters, still under reduced motion, over a title and
 * one line, said in one polite status region, as one wait through every try. Once the host stopped
 * trying, what stopped it and Try again, which takes no focus when it comes.
 */
function LoadingBots({
  other,
  view,
  unreached,
  checked,
  onTry,
  onOpenMachine,
}: {
  other: OtherComputer;
  view: Exclude<MachineView, "bots" | "ended" | "mismatch">;
  unreached: UnreachedWords | null;
  checked: CheckLine | null;
  onTry: () => void;
  onOpenMachine?: (() => void) | undefined;
}) {
  const title =
    view === "stopped"
      ? OTHER_WORDS.failed(other.name)
      : view === "unreached" && unreached
        ? unreached.title
        : OTHER_WORDS.loading;
  const line =
    checked?.line ??
    (view === "connected" ? (
      OTHER_WORDS.connected(other.name)
    ) : view === "stopped" ? (
      OTHER_WORDS.removeAndAddAgain
    ) : view === "unreached" && unreached ? (
      <Line parts={unreached.line} />
    ) : (
      waitLine(view, other.name)
    ));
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
      {(checked !== null || view === "unreached") && (
        <button
          type="button"
          className="button"
          data-variant="primary"
          onClick={checked?.press ?? onTry}
        >
          {checked?.label ?? OTHER_WORDS.tryAgain}
        </button>
      )}
      {checked === null && unreached?.settings && <LocalNetworkButton />}
      {view === "stopped" && checked === null && (
        <button type="button" className="button" data-variant="primary" onClick={onOpenMachine}>
          {OTHER_WORDS.openMachineSettings}
        </button>
      )}
    </div>
  );
}

/** Why a session there ended, and the way back that its card's button takes. */
export const endedLineOf = (it: {
  ssh: boolean;
  replaced?: boolean | undefined;
  thisMac?: true | undefined;
}): string => {
  const words = it.ssh ? MACHINES_WORDS : OTHER_WORDS;
  if (it.replaced) return words.replacedLine;
  return it.thisMac ? OTHER_WORDS.endedHereLine : words.endedLine;
};

/**
 * Panel 8: that engine let this computer go; or, with `keyed`, it didn't show its key, and those
 * words take the place of the card's own. A machine added over SSH (`ssh`) connects again by
 * itself while it is the one in use (`again`); one added with a code takes a new code. `cover` as
 * above. While Connect again's try runs (`connection`) it says so, with Cancel, and with Verify
 * while Tailscale's check holds it; one that failed says why.
 */
export function EndedCard({
  other,
  cover = false,
  ssh = false,
  again = true,
  keyed = null,
  connection,
  check,
  tailscale,
  onAgain,
  onNewKey,
  onInstall,
  nameRow,
}: {
  other: Pick<OtherComputer, "name" | "here">;
  cover?: boolean;
  ssh?: boolean;
  again?: boolean;
  keyed?: UnreachedWords | null;
  connection?: ConnectionState;
  /** The check of the computer in use, in place of the window's (`ownCheck`). */
  check?: MachineCheck | null;
  /** Whether `ssh` reaches it over Tailscale, where its page knows; else its name says. */
  tailscale?: boolean | undefined;
  /** Connect again, or Paste a setup code, as its page presses it; else for the computer in use. */
  onAgain?: () => void;
  /** Make a new key pressed, for one over SSH that has none to show. */
  onNewKey: () => void;
  /** Sets it up again, once Clawtrate isn't there any more; the cover opens its page. */
  onInstall?: (() => void) | undefined;
  /** Its Name row, on its page. */
  nameRow?: ReactNode;
}) {
  const [announcer, announce] = useAnnouncer();
  const { main, title } = useFocusOnShow(cover, announce);
  const bridge = useBridge();
  const { botHomeId, botHomes, connection: inUse } = useClawtrateState();
  const home = botHomes?.find((each) => each.current);
  const { replaced, thisMac } = home ?? {};
  const removed = inUse.error?.removed === true;
  const itself = botHomeId && {
    homeId: botHomeId,
    name: other.name,
    listed: home?.name ?? other.name,
    thisMac,
  };
  const codeAgain = useCodeAgain(ssh ? undefined : botHomeId);
  const open = useOpenOtherComputer();
  const enterLink = useEnterLink();
  const cancelAgain = useCancelAgain(!ssh);
  const { busyLine, why, turnAway, clear } = useTurnedAway();
  const line = useCheckLine(connection, check);
  const entry =
    ssh && connection ? connection.machine?.list?.find((each) => each.current) : undefined;
  const { connecting, cancels, join, ...last } =
    connection && ssh ? againOf(connection, entry, other.here, tailscale) : codeAgain;
  // Its window was cancelled, and it still waits for the OK the card asks for; or it stopped at
  // what the card says already.
  const said = last.failed?.asked ? keyed?.button : keyed?.title === last.failed?.title;
  // An inconclusive retry cannot clear a changed-key warning.
  const gaveUp = connection?.wait?.gaveUp;
  const changedKey =
    gaveUp?.why === "other-key" || (gaveUp?.why === "key" && gaveUp.found === "other");
  const failed = said || (keyed && changedKey && last.failed?.checkSsh) ? null : last.failed;
  // Its check that ended is what failed: said once, with Connect again's own button.
  const checked = failed === null ? line : null;
  const waits = connecting && checked === null;
  const { code: command, others, newKey } = failed ?? (waits || checked ? null : keyed) ?? {};
  const connectAgain = () => {
    if (busyLine !== null) return turnAway();
    clear();
    bridge.invoke({ type: "machineConnectAgain", by: THIS_WINDOW }).then(
      (answer) => {
        if (answer?.state === "busy") turnAway();
      },
      () => {},
    );
  };
  const pasteCode = () => {
    if (busyLine !== null) return turnAway();
    clear();
    open("", undefined, itself || undefined);
  };
  const installs = failed?.button === "installAgain" && onInstall !== undefined;
  const label = installs
    ? cover
      ? OTHER_WORDS.openMachineSettings
      : againLabel(failed)
    : (checked?.label ??
      (failed === null && keyed?.button
        ? keyed.button
        : ssh
          ? againLabel(failed)
          : OTHER_WORDS.pasteCode));
  const press = installs
    ? onInstall
    : (checked?.press ?? onAgain ?? (ssh ? connectAgain : pasteCode));
  // Its page holds its own presses.
  const held = useHeldPress({
    said: checked?.line ?? (waits ? OTHER_WORDS.connectingWord : (failed?.title ?? "")),
    rests: !connecting && checked === null,
    place: () => (cover ? title.current : null),
  });
  return (
    <div className="facts settings-card" data-testid="other-ended" onClickCapture={held}>
      <div className="settings-card-row">
        <span className="settings-card-text" role={cover ? "status" : undefined}>
          <span
            className="settings-card-title other-wrap"
            ref={title}
            tabIndex={cover ? -1 : undefined}
          >
            {keyed?.title ??
              (removed
                ? OTHER_WORDS.noAccess(other.name)
                : thisMac
                  ? OTHER_WORDS.endedHere(other.name)
                  : OTHER_WORDS.ended(other.here, other.name))}
          </span>
          {failed ? (
            <AgainFailed words={failed} />
          ) : (
            <small>
              {checked?.line ??
                (waits
                  ? OTHER_WORDS.connectingWord
                  : keyed
                    ? lineText(keyed.line)
                    : removed
                      ? OTHER_WORDS.noAccessLine
                      : endedLineOf({ ssh, replaced, thisMac }))}
            </small>
          )}
        </span>
      </div>
      {command && (
        <div className="other-code">
          <CommandLine command={command} label="Copy command" />
        </div>
      )}
      {others && <OtherWays others={others} />}
      {join && <JoinWaiting join={join} computer={other.name} />}
      {(again || checked !== null || cancels) && (!waits || cancels) && (
        <div className="settings-card-row other-actions">
          {cancels && ssh && (
            <button
              key={MACHINES_WORDS.cancel}
              type="button"
              className="button"
              onClick={() => cancelAgain(entry?.id)}
            >
              {MACHINES_WORDS.cancel}
            </button>
          )}
          {join && itself && (
            <JoinButtons
              join={join}
              onCancel={ssh ? undefined : () => cancelAgain(undefined)}
              onEnter={(link) => enterLink("otherComputerCancel", link, itself)}
            />
          )}
          {newKey && !waits && (
            <button key={KEY_WORDS.make} type="button" className="button" onClick={onNewKey}>
              {KEY_WORDS.make}
            </button>
          )}
          {(failed?.checkSsh || failed?.byCode) && <SshChoices target={failed.checkSsh} />}
          {!waits && (
            <button
              key={label}
              type="button"
              className="button"
              data-variant={failed?.byCode ? undefined : "primary"}
              ref={main}
              onClick={press}
            >
              {label}
            </button>
          )}
        </div>
      )}
      {why !== null && (
        <p className="form-error" role="alert" data-testid="setup-elsewhere">
          {why}
        </p>
      )}
      {nameRow}
      {cover && announcer}
    </div>
  );
}

/** A phone's code for the other computer, and where its sharing is turned off. */
export function OtherPhone({
  other,
  sharingOff = <p className="settings-note">{OTHER_WORDS.doneThere(other.name)}</p>,
  ask,
  onAsked,
}: {
  other: Pick<OtherComputer, "name">;
  /** What says how its sharing is turned off. */
  sharingOff?: ReactNode;
  /** Settings › Your iPhone's press (`usePressOnAsk`). */
  ask: number;
  onAsked: () => void;
}) {
  const bridge = useBridge();
  const { connection, botHomes } = useClawtrateState();
  const [askingKey, setAskingKey] = useState(false);
  const [code, setCode] = useState<
    | Extract<OtherComputerPhoneCode, { kind: "made" | "no-key" | "no-mark" }>
    | "asking"
    | "failed"
    | "expired"
    | null
  >(null);
  const made = typeof code === "object" && code?.kind === "made" ? code : null;
  const noKey = typeof code === "object" && code?.kind === "no-key" ? code : null;
  // Its key is made again here: from the button that otherwise makes a code when it is gone, and
  // under Try again when it can't be read.
  const keyHere = makesKeyHere(bridge.info, connection, botHomes);
  const makesKey = noKey !== null && keyHere;
  const unreadable = makesKey && keyUnreadable(noKey);
  const main = useRef<HTMLButtonElement>(null);
  const noMark = typeof code === "object" && code?.kind === "no-mark" ? code : null;
  const marksOn = made ? marksOnOf(made, connection) : undefined;
  // What stopped the last ask on this Mac: the button says Try again until another answer comes.
  const [stop, setStop] = useState<Extract<
    OtherComputerPhoneCode,
    { kind: "port-taken" | "no-network" | "no-key" }
  > | null>(null);
  // A code past its time is no use: Make a code takes its place.
  useEffect(() => {
    if (made === null) return;
    const left = Math.max(0, made.expiresAtMs - Date.now());
    const timer = setTimeout(() => setCode("expired"), left);
    return () => clearTimeout(timer);
  }, [made]);
  // One ask at a time, from the button or Your iPhone, until it settles: state alone lags a render.
  const asking = useRef(false);
  const make = () => {
    if (asking.current) return;
    asking.current = true;
    setCode("asking");
    const settled = (next: typeof code) => {
      asking.current = false;
      setCode(next);
    };
    bridge.invoke({ type: "otherComputerPhoneCode" }).then(
      (answer) => {
        setStop(
          answer.kind === "port-taken" ||
            answer.kind === "no-network" ||
            (keyHere && keyUnreadable(answer))
            ? answer
            : null,
        );
        settled(
          answer.kind === "made" || answer.kind === "no-key" || answer.kind === "no-mark"
            ? askedAgain(noKey, answer)
            : "failed",
        );
      },
      () => {
        setStop(null);
        settled("failed");
      },
    );
  };
  usePressOnAsk(ask, made === null && code !== "asking", make, onAsked);
  return (
    <>
      <div className="facts settings-card" data-testid="other-phone">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{OTHER_WORDS.phone}</span>
            {code === "expired" ? (
              <small role="status">{PHONE_SHEET_WORDS.expired}</small>
            ) : (
              <small>
                {marksOn === undefined
                  ? OTHER_WORDS.phoneLine(other.name)
                  : OWN_MARK_WORDS.onceJoined(marksOn)}
              </small>
            )}
          </span>
          {made === null && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              ref={main}
              aria-disabled={code === "asking" || undefined}
              onClick={makesKey && !unreadable ? () => setAskingKey(true) : make}
            >
              {makesKey && !unreadable
                ? KEY_WORDS.make
                : stop === null
                  ? OTHER_WORDS.makeCode
                  : WIFI_WORDS.tryAgain}
            </button>
          )}
        </div>
        {made && (
          <div className="other-code">
            <CommandLine command={made.link} label={OTHER_WORDS.copyCode} />
          </div>
        )}
        {(code === "failed" || noKey || noMark) && (
          <div className="form-error">
            <p role="alert">
              {noMark
                ? cannotMark(noMark.why, other.name)
                : noKey
                  ? makesKey
                    ? keyLine(noKey)
                    : KEY_WORDS.there[noKey.why](other.name)
                  : stop === null
                    ? OTHER_WORDS.problems.phone
                    : problemLine(stop, hereOf(connection, bridge.info.setup?.platform))}
            </p>
            {unreadable && (
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => setAskingKey(true)}
              >
                {KEY_WORDS.make}
              </button>
            )}
          </div>
        )}
        {noKey && !makesKey && <OtherWays others={keyByHand(other.name)} />}
      </div>
      {sharingOff}
      {askingKey && (
        <MakeNewKey
          here={hereOf(connection, bridge.info.setup?.platform)}
          after={main}
          onMade={make}
          onClose={() => setAskingKey(false)}
        />
      )}
    </>
  );
}

/**
 * Over the view kept of the machine, while Tailscale's check holds its try: the check's line and its
 * button, in line above the composer and never over the chat. The wait, and what stopped it, are
 * the strip's.
 */
export function SavedWait({ connection }: { connection: ConnectionState }) {
  const checked = useCheckLine(connection, ownCheck(connection));
  if (checked === null) return null;
  return (
    <div className="saved-wait" role="status" data-testid="saved-wait">
      <span className="other-wrap">{checked.line}</span>
      <button type="button" className="button" data-size="sm" onClick={checked.press}>
        {checked.label}
      </button>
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
  const other = otherInside(connection.otherComputer!, connection.computer);
  const { now, trying, tryNow } = useWait(connection);
  // Only its own check: another computer's waits on that computer's page.
  const checked = useCheckLine(connection, ownCheck(connection));
  /** Asked here, as the card goes while the computer is connected again. */
  const [askingKey, setAskingKey] = useState(false);
  const view = machineView(state, now, trying);
  // While Tailscale's check holds a try, its line is the cover's.
  const unreached = view === "unreached" && checked === null ? unreachedWords(connection) : null;
  return (
    <div className="other-screen" data-testid="other-screen">
      {view === "ended" || unreached?.key ? (
        <div className="other-screen-card">
          <EndedCard
            other={other}
            cover
            keyed={view === "ended" ? null : unreached}
            ssh={connection.machine?.kept?.current === true}
            connection={connection}
            check={ownCheck(connection)}
            onNewKey={() => setAskingKey(true)}
            onInstall={onOpenMachine}
          />
        </div>
      ) : unreached?.code || unreached?.checkSsh || unreached?.byCode ? (
        <div className="other-screen-card">
          <WaitCard connection={connection} check={ownCheck(connection)} />
        </div>
      ) : (
        <LoadingBots
          other={other}
          view={view === "bots" || view === "mismatch" ? "connected" : view}
          unreached={unreached}
          checked={checked}
          onTry={tryNow}
          onOpenMachine={onOpenMachine}
        />
      )}
      {askingKey && <MakeNewKeyThere name={other.name} onClose={() => setAskingKey(false)} />}
    </div>
  );
}
