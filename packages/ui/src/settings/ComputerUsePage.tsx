// Settings › Computer use: which bots may use the Mac their engine runs on, each with the switch its
// own settings have (`setBotComputer`) and whether it may control that Mac or only look
// (`MacLevel.tsx`), whether macOS has given Clawtrate Screen Recording and
// Accessibility, and how a session is watched, taken over and stopped. The permissions are read
// without asking macOS for anything; a row opens its page in System Settings only at a press.
// While macOS says a permission isn't given, the first card offers to set this Mac up: the two
// permissions, then a bot's chat with words to try in its message field, unsent. Letting a bot go
// ahead without asking is offered last, and never needed. On this Mac's own engine all of it is here
// before there is a bot.

import {
  botMainConversationKey,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type MacPermission,
  type MacPermissions,
  type Task,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Avatar } from "../Avatar.tsx";
import { OPENING_SETTINGS, useRecordingSettings } from "../recording-settings.ts";
import { runsComputer } from "../access.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { hasMacLevel, MAC_LEVEL_WORDS, MacLevelChoice, useMacLevel } from "../bots/MacLevel.tsx";
import { isElsewhere, MAC_CHANGE_WORDS, useMacChange } from "../bots/mac-change.ts";
import { answerLost } from "../connections/words.ts";
import { useAnnouncer } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  allowedOn,
  availableMac,
  availableScreen,
  exactDate,
  fullDate,
  machineName,
  sentence,
} from "../format.ts";
import { ALLOWED_LABEL } from "../bots/rule-words.ts";
import { DOCS_URL } from "../help-prompt.ts";
import {
  BotIcon,
  CheckIcon,
  CloseIcon,
  GearIcon,
  HelpIcon,
  LockIcon,
  PointerIcon,
  ScreenIcon,
  ScreenShareIcon,
} from "../icons.tsx";
import { addLinkWords } from "../link-words.ts";
import { railTaskTitle } from "../rail-task-title.ts";
import { CoveredBot } from "../settings-close.ts";
import { botListStamp, sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { liveRead } from "../task-model.ts";
import mark from "../assets/logo-mark.png";
import type { OpenTask } from "./BotTeams.tsx";
import { InfoSheet } from "./InfoSheet.tsx";
import { useMacWaited } from "./mac-waited.ts";
import {
  RowState,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "./parts.tsx";
import "./computer-use.css";

/** The guide's part on letting a bot use a Mac. */
export const COMPUTER_USE_GUIDE = `${DOCS_URL}#watch-a-bot-s-computer`;

/** The bots whose engine lets them use its Mac: only those of that computer offer the switch. */
export const macBots = (bots: readonly Bot[]): Bot[] =>
  bots.filter((bot) => bot.canUseMac !== undefined);

type Host = Pick<ClawtrateBridge, "macPermissions">;

/**
 * The Mac app on its own engine, to the owner, where that engine's welcome offers its Mac: known
 * without a bot. Never in a browser, nor where another computer's engine is in use.
 */
const onOwnMac = ({ connection }: Pick<ClawtrateState, "connection">, host: Host): boolean =>
  host.macPermissions !== undefined &&
  connection.macComputer === true &&
  connection.scopes.includes("owner") &&
  !connection.otherComputer?.current;

/** On this Mac's own engine always, and elsewhere where the engine in use offers its Mac to its bots. */
const offersMac = (state: Pick<ClawtrateState, "connection" | "bots">, host: Host): boolean =>
  state.connection.engine === true && (onOwnMac(state, host) || macBots(state.bots).length > 0);

/** Whether Settings lists Computer use: where there is a Mac to use, for who may change its switches. */
export const computerUseShown = (
  state: Pick<ClawtrateState, "connection" | "bots">,
  host: Host,
): boolean => offersMac(state, host) && runsComputer(state.connection);

/** The engine in use has answered, and lets none of its bots use its Mac: the page has nothing to show. */
export const computerUseGone = (
  state: Pick<ClawtrateState, "connection" | "bots" | "discovery">,
  host: Host,
): boolean =>
  state.connection.status === "connected" &&
  (state.bots.length > 0 || botListStamp(state.connection, state.discovery) !== null) &&
  !offersMac(state, host);

/** The Mac as the page names it: this Mac, or the computer whose engine is in use. */
const macOf = (connection: ClawtrateState["connection"]): string =>
  connection.otherComputer?.current || !connection.scopes.includes("owner")
    ? machineName(connection)
    : "this Mac";

export const computerUseWords = {
  head: (mac: string) => `Let bots use ${mac}`,
  lead: (mac: string, mayChange: boolean) =>
    `A bot asks before it uses ${mac}, unless ${mayChange ? "you allowed the task or turned the bot on here" : "the task was allowed or the bot is on below"}. You stay in control of each session.`,
  guide: "How it works",
  permissionsGuide: "How Mac permissions work",
  section: "Computer use",
  // What "How it works" says, a step each.
  steps: [
    [
      "1. Choose what a bot may do",
      "Let it only see the screen, or use the pointer and keyboard too.",
    ],
    [
      "2. Set up the Mac",
      "Screen Recording lets a bot see the screen. Accessibility lets it click and type. Clawtrate needs both, even for a bot on View only.",
    ],
    [
      "3. Approve access",
      "Choose how long to allow access from the options shown. You can watch, take control or stop.",
    ],
  ],
  readGuide: "Read the guide",
  bots: (mac: string) => `Bots on ${mac}`,
  noBots: "No bots yet.",
  // Every bot works on another computer.
  noneHere: "None of your bots is on this Mac.",
  // What each bot's switch means, under its name.
  asks: "Ask every time",
  asksBut: (tasks: number) => `Asks, except in ${tasks === 1 ? "1 task" : `${tasks} tasks`}`,
  // Where the engine doesn't say which tasks were allowed.
  asksUntold: "Asks, unless its task was allowed",
  allowed: ALLOWED_LABEL,
  // On this Mac's own page, once a bot goes ahead everywhere; `tasks` are those of the others.
  goAheadHere: (bots: number, tasks: number) =>
    `${bots === 1 ? "1 bot" : `${bots} bots`}${tasks > 0 ? ` and ${tasks === 1 ? "1 task" : `${tasks} tasks`}` : ""} can start a session without asking.`,
  // The tasks whose own yes stands (“Allow for this task”), each with the way to end it.
  tasks: "Tasks allowed without asking",
  taskLine: (bot: string, mac: string, looks: boolean, apart = "", settled = false) =>
    sentence(
      `${bot} may ${looks ? "see" : "use"} ${mac} in this ${settled ? "settled " : ""}task${apart && `, ${apart}`}`,
    ),
  // What tells it from another of its bot with the same title.
  started: (when: string) => `started ${when}`,
  nth: (n: number, of: number) => `${n} of ${of}`,
  remove: "Remove",
  removeFrom: (task: string) => `Remove access from ${task}`,
  // To see first which chat it is.
  openThe: (task: string) => `Open task ${task}`,
  removed: "The bot asks again in that task.",
  tasksOlder: (mac: string) => `To remove one here, update the engine on ${mac}.`,
  // Said where this device may not change the switches: who can, and where.
  ownerOnly: (on: string) => `Only the owner can change this, on ${on}.`,
  on: "On",
  off: "Off",
  permissions: (mac: string) =>
    `The first time a bot needs Screen Recording or Accessibility, its task offers to open System Settings on ${mac}. Only you can approve a macOS permission.`,
  macPermissions: "Mac permissions",
  recording: "Screen Recording",
  recordingLine: "See the main display while it’s awake and the Mac is unlocked.",
  accessibility: "Accessibility",
  accessibilityLine: "Move the pointer, click and type.",
  // After it while a bot is on View only: what Clawtrate needs isn't what that bot may do.
  accessibilityViewOnly:
    "Clawtrate needs it for View only bots too. They still can’t click or type.",
  approve: "Only you can approve a macOS permission. Choose one to open it in System Settings.",
  session: "During a session",
  // The session that is running, above the rest: whose it is, in which chat, and what to do.
  using: (bot: string, looks: boolean, mac: string) =>
    `${bot} is ${looks ? "viewing" : "using"} ${mac}`,
  // Before its first picture: what is known then is only what it may do.
  mayUse: (bot: string, looks: boolean, mac: string) =>
    `${bot} may ${looks ? "see" : "use"} ${mac}`,
  needs: (bot: string, permission: string, mac: string) =>
    `${bot} is waiting for ${permission} on ${mac}`,
  waits: (mac: string) =>
    mac === "this Mac" ? "Waiting while you use the Mac" : `Waiting while someone uses ${mac}`,
  watchIt: "Watch",
  stopIt: "Stop",
  stopped: "Computer use stopped.",
  stopFailed: "Couldn’t stop computer use.",
  watch: "Watch, take over or stop",
  watchLine: (mac: string) =>
    `Open Computer beside a bot’s chat to watch. Use Take control to pause a bot immediately. Stop computer use, in the menu bar${mac === "this Mac" ? "" : ` on ${mac}`}, ends its session.`,
  // Where nobody can watch from here, only that computer's own menu bar stops a session.
  stop: "Stop a session",
  stopLine: (mac: string) => `Choose Stop computer use from the Clawtrate menu bar icon on ${mac}.`,
  failed: MAC_CHANGE_WORDS.failed,
  // The first card while macOS says a permission isn't given, and the card its button opens.
  setUp: "Set up this Mac",
  finish: "Finish setup",
  setUpLine:
    "Give Clawtrate two macOS permissions, so your bots can ask to use this Mac. You stay in control of each session.",
  getStarted: "Get started",
  continueSetup: "Continue setup",
  close: "Close",
  done: "Done",
  givePermissions: "Give two macOS permissions",
  macApp: "The Mac app runs on Apple silicon and Intel Macs with macOS 13 or later.",
  openSettings: "Open System Settings",
  openSettingsFor: (permission: string) => `Open System Settings for ${permission}`,
  turnOn:
    "Turn on Clawtrate in the list that opens. If macOS offers to quit and reopen Clawtrate, choose Later.",
  unknown: (permission: string) => `Clawtrate can’t tell right now whether ${permission} is on.`,
  tryIt: "Try it",
  // In its place where a task waited for this Mac while the page was open.
  back: "Go back to the task",
  backLine: (bot: string, task: string) =>
    `${bot} asked to use this Mac in “${task}”. Going back sends nothing.`,
  openTask: "Open task",
  // `already` is what the bot may do in that chat without asking, by the chat's own yes.
  tryLine: (bot: string, asks: boolean, already?: "use" | "see") =>
    `Opens ${bot}’s main chat with an example. ${already ? `${bot} may already ${already} this Mac in that chat. ` : asks ? `${bot} asks before it uses this Mac. ` : ""}Nothing is sent until you press Send.`,
  makeBotFirst: "Make a bot first, then try it here.",
  makeBotHere: "Make a bot on this Mac first, then try it here.",
  tryWords: "Take a screenshot and tell me what you see.",
  optional: "Optional",
  goAhead: "Let a bot go ahead without asking",
  goAheadLine:
    "Bots ask before they use this Mac, unless you turn one on here. You can change this any time.",
  // Some tasks have a yes of their own. One for a run ends with it, so the next run asks.
  goAheadBut: (tasks: number, ends: boolean) =>
    `Bots with their switch off ask in each run, except in ${tasks === 1 ? "1 task" : `${tasks} tasks`} you allowed. Turn a bot on for all its tasks, or close this to review${ends ? " or remove" : ""} the exceptions under “Tasks allowed without asking”.`,
  // Where the engine doesn't say which tasks were allowed.
  goAheadUntold:
    "Bots ask before they use this Mac, unless you allowed the task or turn one on here. You can change this any time.",
};
const W = computerUseWords;

/**
 * How bots with their switch off ask for the Mac, where `tasks` of theirs have a yes of their own: said
 * of a bot here and in its own settings, and of all of them on this Mac's page. Null where the engine
 * doesn't tell (`told`), for what each of those says then.
 */
export const asksForMac = (tasks: number, told: boolean): string | null =>
  tasks > 0 ? W.asksBut(tasks) : told ? W.asks : null;

/** The card's picture: a Mac at work, with Clawtrate's own mark and a pointer. The same in every theme. */
function MacPicture() {
  return (
    <div className="cu-mac" aria-hidden="true">
      <div className="cu-mac-screen">
        <div className="cu-mac-window">
          <img src={mark} alt="" width={28} height={28} />
          <span className="cu-mac-lines">
            <i />
            <i />
          </span>
        </div>
      </div>
      <PointerIcon className="cu-mac-pointer" />
      <div className="cu-mac-foot" />
    </div>
  );
}

/**
 * Whether macOS has given each permission, read when the page opens and again each time the window
 * comes back, as it does from System Settings. Null until a read answers, and where none is made.
 * An answer that comes after a newer read, or once the page is gone, is dropped, and none is kept
 * past the Mac it was read on. "failed": the last read did, so nothing is known of either.
 */
export function useMacPermissions(reads: boolean): MacPermissions | "failed" | null {
  const permissions = useBridge().macPermissions;
  const [read, setRead] = useState<MacPermissions | "failed" | null>(null);
  useEffect(() => {
    if (!reads || !permissions) return;
    let newest = 0;
    let open = true;
    const look = () => {
      const asked = ++newest;
      permissions.read().then(
        (answer) => open && asked === newest && setRead(answer),
        () => open && asked === newest && setRead("failed"),
      );
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      open = false;
      setRead(null);
      window.removeEventListener("focus", look);
    };
  }, [reads, permissions]);
  return reads && permissions ? read : null;
}

const PERMISSIONS: [MacPermission, string, string, typeof ScreenIcon][] = [
  ["recording", W.recording, W.recordingLine, ScreenShareIcon],
  ["accessibility", W.accessibility, W.accessibilityLine, PointerIcon],
];

/** What a permission is for, and why Accessibility is asked for where a bot may only look. */
function permissionLine(key: MacPermission, line: string, bots: readonly Bot[], opening: boolean) {
  if (key === "recording" && opening) return <span role="status">{OPENING_SETTINGS}</span>;
  return key === "accessibility" && bots.some((bot) => bot.macLevel === "view")
    ? `${line} ${W.accessibilityViewOnly}`
    : line;
}

function usePermissionPane() {
  const permissions = useBridge().macPermissions!;
  const recording = useRecordingSettings();
  const open = (key: MacPermission) => {
    if (key === "recording") void recording.open(() => permissions.open(key));
    else void Promise.resolve(permissions.open(key)).catch(() => {});
  };
  return { ...recording, open };
}

const STEP_ICONS = [BotIcon, GearIcon, PointerIcon];

/**
 * Each permission: a press opens its page in System Settings. They stand there from the start and say
 * On or Off once macOS answers, so nothing under them moves. One the app can't tell is said to be so
 * to a screen reader.
 */
function MacPermissionRows({
  bots,
  read,
  onHelp,
}: {
  bots: readonly Bot[];
  read: MacPermissions | null;
  onHelp: () => void;
}) {
  const pane = usePermissionPane();
  const note = !pane.busy && read?.recording !== true ? pane.message : null;
  return (
    <SettingsGroup
      heading={W.macPermissions}
      action={
        <button
          type="button"
          className="icon-button cu-help"
          data-variant="quiet"
          aria-label={W.permissionsGuide}
          title={W.permissionsGuide}
          onClick={onHelp}
        >
          <HelpIcon />
        </button>
      }
      foot={
        <span className="cu-lock">
          <LockIcon aria-hidden="true" />
          <span role={note ? "status" : undefined}>{note ?? W.approve}</span>
        </span>
      }
    >
      <SettingsCard testId="computer-use-permissions">
        {PERMISSIONS.map(([key, title, line, Mark]) => {
          const given = read?.[key];
          return (
            <SettingsOpenRow
              key={key}
              icon={<Mark />}
              title={title}
              line={permissionLine(key, line, bots, pane.busy)}
              value={
                given === undefined ? (
                  read && <span className="visually-hidden">{W.unknown(title)}</span>
                ) : (
                  <RowState tone={given ? "ok" : "off"}>{given ? W.on : W.off}</RowState>
                )
              }
              off={key === "recording" && pane.busy}
              onOpen={() => pane.open(key)}
              testId={`computer-use-${key}`}
            />
          );
        })}
      </SettingsCard>
    </SettingsGroup>
  );
}

/** One bot's row: its name, and the very choice and switch its own settings have, with the same writes. */
function BotRow({
  bot,
  mac,
  announce,
  at = "computer-use",
  choice = true,
  tasks = 0,
  onOn,
}: {
  bot: Bot;
  /** How many of its tasks have a yes of their own. */
  tasks?: number;
  /** The Mac as the bot's own switch names it; undefined where this device may not change it. */
  mac: string | undefined;
  announce: (text: string) => void;
  /** Where the row is drawn, for its test id: the page, or the setup card over it. */
  at?: string;
  /** Whether it offers View only; the setup card doesn't. */
  choice?: boolean;
  /** Told once this bot's access has been turned on here. */
  onOn?: (botId: string) => void;
}) {
  const { connection } = useClawtrateState();
  const { busy, change, clear, line } = useMacChange([bot], mac ?? "", announce);
  const on = bot.canUseMac === true;
  const told = mac !== undefined && connection.macTaskAccess === true;
  const how = on ? W.allowed : (asksForMac(tasks, told) ?? W.asksUntold);
  const level = useMacLevel(bot, mac ?? "", announce);
  const save = (next: boolean) => {
    // Never `disabled` while it saves: that would drop the keyboard from the row.
    if (busy) return;
    level.clear();
    change(bot, { canUseMac: next }, { type: "setBotComputer", on: next }, () => {
      announce(next ? "Mac access on" : "Mac access off");
      if (next) onOn?.(bot.id);
    });
  };
  if (mac === undefined)
    return (
      <SettingsRow
        icon={<Avatar bot={bot} />}
        title={bot.name}
        line={how}
        testId={`${at}-${bot.id}`}
      >
        {bot.macLevel === "view" && <span>{MAC_LEVEL_WORDS.view}</span>}
        <span>{on ? W.on : W.off}</span>
      </SettingsRow>
    );
  return (
    <SettingsSwitchRow
      icon={<Avatar bot={bot} />}
      title={bot.name}
      line={line(bot.id) ?? level.line ?? how}
      beside={
        choice &&
        hasMacLevel(bot) && (
          <MacLevelChoice
            bot={bot}
            mac={mac}
            onChoose={(next) => {
              clear();
              level.choose(next);
            }}
          />
        )
      }
      on={on}
      onToggle={() => save(!on)}
      busy={busy}
      testId={`${at}-${bot.id}-switch`}
    />
  );
}

/**
 * What this Mac's first card offers while macOS says a permission isn't given; null otherwise. One
 * the app couldn't tell never counts as missing.
 */
export function macOffer(read: MacPermissions): { title: string; button: string } | null {
  if (read.recording !== false && read.accessibility !== false) return null;
  return read.recording === true || read.accessibility === true
    ? { title: W.finish, button: W.continueSetup }
    : { title: W.setUp, button: W.getStarted };
}

/**
 * The bot Try it opens: one allowed already where there is one, else any. Of those, the one turned
 * on last in the card, then the one whose chat was open last, then the first.
 */
export function botToTry(
  bots: readonly Bot[],
  turnedOn: string | null,
  covered: string | null,
): Bot | undefined {
  const allowed = bots.filter((bot) => bot.canUseMac === true);
  const from = allowed.length > 0 ? allowed : bots;
  return (
    allowed.find((bot) => bot.id === turnedOn) ?? from.find((bot) => bot.id === covered) ?? from[0]
  );
}

/**
 * Try it: `botId`'s main chat opens with the words to try in its message field, for the person to
 * send. The field takes them only while it holds nothing: a draft stays as it is (`onlyEmpty`).
 */
export function tryMac(
  state: Pick<ClawtrateState, "connection" | "tasksByBot">,
  botId: string,
  openBot: (botId: string) => void,
): void {
  const { gatewayId } = state.connection;
  const taskKey = botMainConversationKey(botId, state.tasksByBot[botId]);
  if (gatewayId !== null) addLinkWords({ gatewayId, taskKey, text: W.tryWords, onlyEmpty: true });
  openBot(botId);
}

/** One step of the setup card: its number, or a tick once it is done; an optional one says so. */
function Step({
  n,
  done = false,
  title,
  line,
  testId,
  children,
}: {
  n: number | "optional";
  done?: boolean;
  title: string;
  line?: string | undefined;
  testId: string;
  children: ReactNode;
}) {
  const optional = n === "optional";
  return (
    <li
      className="cu-step"
      data-done={done || undefined}
      data-optional={optional || undefined}
      data-testid={testId}
    >
      <span className="cu-step-mark" aria-hidden={optional ? undefined : true}>
        {done ? <CheckIcon /> : optional ? W.optional : n}
      </span>
      <div className="cu-step-in">
        <h3 tabIndex={-1}>
          {title}
          {done && <span className="visually-hidden"> {W.done}</span>}
        </h3>
        {line && <p>{line}</p>}
        {children}
      </div>
    </li>
  );
}

/**
 * Setting this Mac up: macOS's two permissions, each with the way to its page in System Settings, a
 * chat to try it in, and the bots' own switches for whoever wants one to stop asking. The first is
 * ticked only on what macOS says, which is read again as the window comes back.
 */
function SetUpMac({
  bots,
  first,
  mac,
  read,
  waited,
  openBot,
  openTask,
  onClose,
  fallbackFocus,
}: {
  bots: readonly Bot[];
  /** Said in place of Try it's line once this Mac's engine has said that no bot works on it. */
  first: string | undefined;
  mac: string | undefined;
  read: MacPermissions;
  /** The task that waited for this Mac: the second step leads back to it, with no example. */
  waited: { bot: Bot; task: Task } | null;
  openBot: ((botId: string) => void) | null;
  openTask: OpenTask | null;
  onClose: () => void;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const state = useClawtrateState();
  const pane = usePermissionPane();
  const allowedTasks = macTasks(bots, state.tasksByBot);
  const told = state.connection.macTaskAccess === true;
  // Its own: what is said behind an open card isn't heard.
  const [announcer, announce] = useAnnouncer();
  const id = useId();
  const [turnedOn, setTurnedOn] = useState<string | null>(null);
  const chosen = botToTry(bots, turnedOn, useContext(CoveredBot));
  const asks = chosen?.canUseMac !== true;
  // The chat Try it opens can have a yes of its own, where the engine says so.
  const tasks = chosen && state.tasksByBot[chosen.id];
  const chat = chosen && botMainConversationKey(chosen.id, tasks);
  const goesAhead = asks && tasks?.some((task) => task.key === chat && task.mayUseMac === true);
  const already = goesAhead ? (chosen?.macLevel === "view" ? "see" : "use") : undefined;
  const given = read.recording === true && read.accessibility === true;
  const unknown = PERMISSIONS.filter(([key]) => read[key] === undefined);
  // The control in use can go: a permission's button once it is given, a removed bot's switch. The
  // keyboard then stays at its step, or at the last one left when the step went with the last bot.
  const steps = useRef<HTMLOListElement>(null);
  const step = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!step.current || document.activeElement !== document.body) return;
    if (!step.current.isConnected)
      step.current = steps.current?.querySelector<HTMLElement>("li:last-child h3") ?? null;
    step.current?.focus();
  });
  return (
    <Dialog
      kind="copy"
      labelledBy={id}
      onClose={onClose}
      testId="computer-use-setup"
      fallbackFocus={fallbackFocus}
    >
      <div className="b-sheet">
        <header className="b-head">
          <h2 id={id} tabIndex={-1}>
            {W.setUp}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label={W.close}
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          <ol
            className="cu-steps"
            ref={steps}
            onFocus={(event) => {
              step.current = event.target.closest("li")?.querySelector("h3") ?? null;
            }}
          >
            <Step
              n={1}
              done={given}
              title={W.givePermissions}
              line={W.macApp}
              testId="computer-use-setup-permissions"
            >
              <SettingsCard>
                {PERMISSIONS.map(([key, title, line, Mark]) => (
                  <SettingsRow
                    key={key}
                    icon={<Mark />}
                    title={title}
                    line={permissionLine(key, line, bots, pane.busy)}
                    testId={`computer-use-setup-${key}`}
                  >
                    {read[key] === true ? (
                      <span className="cu-given">
                        <CheckIcon aria-hidden="true" />
                        {W.on}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        aria-label={W.openSettingsFor(title)}
                        data-testid={`computer-use-setup-${key}-open`}
                        aria-disabled={(key === "recording" && pane.busy) || undefined}
                        onClick={() => pane.open(key)}
                      >
                        {W.openSettings}
                      </button>
                    )}
                  </SettingsRow>
                ))}
              </SettingsCard>
              {unknown.map(([key, title]) => (
                <p key={key}>{W.unknown(title)}</p>
              ))}
              {!given && <p>{W.turnOn}</p>}
              {!pane.busy && read.recording !== true && pane.message && (
                <p role="status">{pane.message}</p>
              )}
            </Step>
            {waited && openTask ? (
              <Step
                n={2}
                title={W.back}
                line={W.backLine(waited.bot.name, railTaskTitle(waited.task))}
                testId="computer-use-setup-try"
              >
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  data-testid="computer-use-back"
                  onClick={() => openTask(waited.bot.id, waited.task.key)}
                >
                  {W.openTask}
                </button>
              </Step>
            ) : (
              <Step
                n={2}
                title={W.tryIt}
                line={chosen ? W.tryLine(chosen.name, asks, already) : first}
                testId="computer-use-setup-try"
              >
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  data-testid="computer-use-try"
                  disabled={!given || !chosen || !openBot}
                  onClick={() => chosen && openBot && tryMac(state, chosen.id, openBot)}
                >
                  {W.tryIt}
                </button>
              </Step>
            )}
            {bots.length > 0 && (
              <Step
                n="optional"
                title={W.goAhead}
                line={
                  allowedTasks.length > 0
                    ? W.goAheadBut(allowedTasks.length, told)
                    : told
                      ? W.goAheadLine
                      : W.goAheadUntold
                }
                testId="computer-use-setup-bots"
              >
                <SettingsCard>
                  {bots.map((bot) => (
                    <BotRow
                      key={bot.id}
                      bot={bot}
                      mac={mac}
                      announce={announce}
                      tasks={allowedTasks.filter((each) => each.bot.id === bot.id).length}
                      at="computer-use-setup"
                      choice={false}
                      onOn={setTurnedOn}
                    />
                  ))}
                </SettingsCard>
              </Step>
            )}
          </ol>
        </div>
        {announcer}
      </div>
    </Dialog>
  );
}

/** The chat whose bot has this Mac now, as the engine says it to who may watch; none otherwise. */
export function macSession(
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | "tasksByBot">,
): { bot: Bot; task: Task } | null {
  const { connection, discovery, bots, tasksByBot } = state;
  // What is running is known only once the engine has given its chats on this very connection: after
  // a reconnect those from before stay in the list. An added Mac's is never shown here.
  if (!liveRead(discovery.tasksRead, connection) || connection.otherComputer?.current) return null;
  for (const bot of bots) {
    const task = tasksByBot[bot.id]?.find((each) => each.usesMac);
    if (task) return { bot, task };
  }
  return null;
}

type AllowedTask = {
  bot: Bot;
  task: Pick<Task, "key" | "title" | "isMain" | "createdAt">;
  settled?: boolean | undefined;
};

/**
 * Each task with a yes of its own to this Mac, whose bot asks everywhere else. A settled one keeps
 * its yes for when it is reopened, so it is here too, after the bot's open ones.
 */
export const macTasks = (
  bots: readonly Bot[],
  tasksByBot: ClawtrateState["tasksByBot"],
): AllowedTask[] =>
  macBots(bots)
    .filter((bot) => bot.canUseMac !== true)
    .flatMap((bot) => [
      ...(tasksByBot[bot.id] ?? [])
        .filter((task) => task.mayUseMac === true)
        .map((task) => ({ bot, task })),
      ...(bot.settledMac ?? []).map((task) => ({ bot, task, settled: true })),
    ]);

/**
 * What tells each of those tasks from another with its title and its bot's name, by key: when it was
 * started, to the second where the minute is the same, and where even that is, its number, the oldest
 * first. The order of the rows changes none of it. A task that only one row could mean has none.
 */
function macTasksApart(tasks: AllowedTask[]): Map<string, string> {
  const apart = new Map<string, string>();
  const madeAt = (row: AllowedTask) => row.task.createdAt ?? null;
  const named = Map.groupBy(tasks, ({ bot, task }) =>
    JSON.stringify([bot.name, railTaskTitle(task)]),
  );
  for (const alike of named.values()) {
    if (alike.length === 1) continue;
    const minutes = Map.groupBy(alike, (row) => fullDate(madeAt(row)));
    const times = Map.groupBy(alike, (row) => {
      const minute = fullDate(madeAt(row));
      return minutes.get(minute)!.length > 1 ? exactDate(madeAt(row)) : minute;
    });
    for (const [time, rows] of times) {
      const keys = rows
        .toSorted((a, b) => madeAt(a)! - madeAt(b)! || (a.task.key < b.task.key ? -1 : 1))
        .map(({ task }) => task.key);
      for (const [index, key] of keys.entries()) {
        const number = keys.length > 1 && W.nth(index + 1, keys.length);
        apart.set(key, [time && W.started(time), number].filter(Boolean).join(", "));
      }
    }
  }
  return apart;
}

/** Why a task still stands there after Remove: refused, or with no answer, so nobody knows yet. */
type NotRemoved = "failed" | "unsure";

/**
 * Remove of a task's own yes, and what became of each that got no plain answer, by its key. Kept by
 * the page: the row goes with the yes, and could then no longer say that it is gone. The task's own
 * field tells, never its row, which a bot turned on for all its tasks loses too.
 */
function useTaskRemovals(mac: string, announce: (text: string) => void) {
  const bridge = useBridge();
  const { connection, discovery, bots, tasksByBot } = useClawtrateState();
  const [left, setLeft] = useState<
    Readonly<Record<string, { at: ShownStamp; why: NotRemoved } | undefined>>
  >({});
  useEffect(() => {
    const may = (key: string) =>
      Object.values(tasksByBot).some((tasks) =>
        tasks.some((task) => task.key === key && task.mayUseMac === true),
      ) || bots.some((bot) => bot.settledMac?.some((task) => task.key === key));
    const read = liveRead(discovery.tasksRead, connection) ? discovery.tasksRead : null;
    const next = { ...left };
    const said: string[] = [];
    for (const [key, one] of Object.entries(left)) {
      if (one === undefined) continue;
      if (isElsewhere(connection, one.at)) delete next[key];
      // Only an engine that tells this device of each task's yes can say what became of one.
      else if (read === null || connection.macTaskAccess !== true) continue;
      else if (!may(key)) {
        delete next[key];
        if (one.why === "unsure") said.push(W.removed);
      } else if (one.why === "unsure" && !sameShown(read, one.at)) {
        next[key] = { ...one, why: "failed" };
        said.push(W.failed);
      } else continue;
    }
    if (Object.keys(left).every((key) => next[key] === left[key])) return;
    setLeft(next);
    for (const words of said) announce(words);
  }, [left, connection, discovery.tasksRead, bots, tasksByBot, announce]);
  return {
    why: (key: string): NotRemoved | null => {
      const one = left[key];
      return one === undefined || isElsewhere(connection, one.at) ? null : one.why;
    },
    async remove(key: string): Promise<void> {
      const at = shownStamp(connection);
      setLeft(({ [key]: _before, ...rest }) => rest);
      try {
        const stamp = await screenStamp(bridge, at);
        await bridge.invoke({ type: "endTaskMac", key, stamp });
      } catch (error) {
        const lost = answerLost(error);
        setLeft((all) => ({ ...all, [key]: { at, why: lost ? "unsure" : "failed" } }));
        return announce(lost ? MAC_CHANGE_WORDS.unsure(mac) : W.failed);
      }
      announce(W.removed);
    },
  };
}

/** One of those tasks, and Remove, which leaves the bot's switch and its other tasks as they are. */
function TaskAccessRow({
  bot,
  task,
  settled = false,
  apart = "",
  mac,
  why,
  onRemove,
  onOpen,
  heading,
}: AllowedTask & {
  /** What tells it from another of its title (`macTasksApart`): it then has a way to its chat too. */
  apart?: string | undefined;
  mac: string;
  /** Null where this window has no chat to show. */
  onOpen: OpenTask | null;
  /** Why it is still there after Remove; null where nothing was tried. */
  why: NotRemoved | null;
  onRemove: () => Promise<void>;
  /** The bots' heading, which takes the keyboard when the row goes with it. */
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { connection } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const row = useRef<HTMLSpanElement>(null);
  useLayoutEffect(
    () => () => {
      if (row.current?.contains(document.activeElement)) heading.current?.focus();
    },
    [heading],
  );
  const remove = () => {
    // Never `disabled` while it saves: that would drop the keyboard from the row.
    if (busy) return;
    setBusy(true);
    void onRemove().finally(() => setBusy(false));
  };
  const title = railTaskTitle(task);
  const which = [title, bot.name, apart].filter(Boolean).join(", ");
  const words = why === "unsure" ? MAC_CHANGE_WORDS.unsure(mac) : W.failed;
  const failure = apart ? `${words} ${sentence(apart[0]!.toUpperCase() + apart.slice(1))}` : words;
  return (
    <SettingsRow
      icon={<Avatar bot={bot} />}
      title={title}
      line={
        why !== null ? failure : W.taskLine(bot.name, mac, bot.macLevel === "view", apart, settled)
      }
      testId={`computer-use-task-${task.key}`}
    >
      {connection.macTaskAccess === true && (
        <span className="cu-running" data-apart={apart ? "" : undefined} ref={row}>
          {apart && onOpen && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={W.openThe(which)}
              onClick={() => onOpen(bot.id, task.key)}
            >
              {W.openTask}
            </button>
          )}
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={W.removeFrom(which)}
            aria-busy={busy || undefined}
            onClick={remove}
          >
            {W.remove}
          </button>
        </span>
      )}
    </SettingsRow>
  );
}

/**
 * What the running session is called: the permission it waits for, and that the bot is at the Mac only
 * once the engine says a picture reached it.
 */
const sessionTitle = (bot: Bot, task: Task, mac: string): string =>
  task.macNeeds
    ? W.needs(bot.name, W[task.macNeeds], mac)
    : (task.sawMac ? W.using : W.mayUse)(bot.name, bot.macLevel === "view", mac);

/** The session that is running: whose, in which chat, and Watch and Stop. */
function RunningRow({
  bot,
  task,
  announce,
  onWatch,
  heading,
}: {
  bot: Bot;
  task: Task;
  announce: (text: string) => void;
  /** Null where this window has no chat to show. */
  onWatch: ((botId: string, key: string) => void) | null;
  /** The group's heading, which takes the keyboard when the row goes with it. */
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const mac = macOf(connection);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useId();
  const row = useRef<HTMLSpanElement>(null);
  // Before the row leaves the page: a focus gone with it would start again at the top.
  useLayoutEffect(
    () => () => {
      if (row.current?.contains(document.activeElement)) heading.current?.focus();
    },
    [heading],
  );
  const stop = () => {
    // Never `disabled` while it stops: that would drop the keyboard from the row.
    if (busy) return;
    setFailed(false);
    setBusy(true);
    screenStamp(bridge, shownStamp(connection))
      .then((stamp) => bridge.invoke({ type: "stopMac", key: task.key, stamp }))
      .then(
        // Nothing is said when its session was over by then: the row goes by itself.
        (stopped) => stopped && announce(W.stopped),
        () => {
          setFailed(true);
          announce(W.stopFailed);
        },
      )
      .finally(() => setBusy(false));
  };
  return (
    <SettingsRow
      icon={<Avatar bot={bot} />}
      title={<span id={id}>{sessionTitle(bot, task, mac)}</span>}
      line={failed ? W.stopFailed : task.personAtMac ? W.waits(mac) : railTaskTitle(task)}
      testId="computer-use-running"
    >
      <span className="cu-running" ref={row}>
        {onWatch && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-describedby={id}
            onClick={() => onWatch(bot.id, task.key)}
          >
            {W.watchIt}
          </button>
        )}
        {connection.scopes.includes("owner") && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-describedby={id}
            aria-busy={busy || undefined}
            onClick={stop}
          >
            {W.stopIt}
          </button>
        )}
      </span>
    </SettingsRow>
  );
}

export function ComputerUsePage({
  announce,
  openBot = null,
  openTask = null,
  onWatch = null,
}: {
  announce: (text: string) => void;
  /** Closes Settings and opens a bot's chat with its Computer tab; null where there is none. */
  onWatch?: ((botId: string, key: string) => void) | null;
  /** Closes Settings and opens a bot's main chat; null where there is no chat to show. */
  openBot?: ((botId: string) => void) | null;
  /** The same for one of its tasks. */
  openTask?: OpenTask | null;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, bots } = state;
  const running = macSession(state);
  const waited = useMacWaited(state);
  const session = useRef<HTMLHeadingElement>(null);
  const botsHead = useRef<HTMLHeadingElement>(null);
  const allowedTasks = macTasks(bots, state.tasksByBot);
  const apart = macTasksApart(allowedTasks);
  const mac = availableMac(connection);
  const shown = macOf(connection);
  const removals = useTaskRemovals(shown, announce);
  const listed = macBots(bots);
  const own = onOwnMac(state, bridge);
  // Said only once this Mac's engine has given its bots: there are none, or all work elsewhere.
  const none =
    own && listed.length === 0 && botListStamp(connection, state.discovery) !== null
      ? bots.length === 0
        ? { line: W.noBots, first: W.makeBotFirst }
        : { line: W.noneHere, first: W.makeBotHere }
      : null;
  const on = allowedOn(connection);
  const added = connection.otherComputer?.current === true;
  const foot = [
    mac === undefined && on !== undefined ? W.ownerOnly(on) : null,
    listed.some((bot) => bot.macLevel === "view") ? MAC_LEVEL_WORDS.note(shown) : null,
  ].filter((line) => line !== null);
  // The same rule as the Computer view beside a chat: an added Mac's engine offers none yet.
  const watched =
    listed.length === 0
      ? own && !connection.macAccessOnly
      : listed.some((bot) => availableScreen(connection, bot) !== undefined);
  // macOS's answers are this Mac's: only its owner, on its own engine, sees them.
  const reads = connection.scopes.includes("owner") && !added;
  const told = useMacPermissions(reads);
  const failed = told === "failed";
  const read = failed ? {} : told;
  const answered =
    read !== null && (read.recording !== undefined || read.accessibility !== undefined);
  const asking = reads && read === null && bridge.macPermissions !== undefined;
  // One answer that says nothing is a Mac no bot can use: the rows go. A read that failed keeps them.
  const rows = answered || asking || failed;
  const offer = answered ? macOffer(read) : null;
  // The setup card belongs to the computer it was opened on: it closes once another is in use.
  const [settingUp, setSettingUp] = useState<string | null>(null);
  if (settingUp !== null && (settingUp !== connection.gatewayId || !reads)) setSettingUp(null);
  // The button that opened it goes once both permissions are on: the keyboard then lands beside it.
  const guide = useRef<HTMLButtonElement>(null);
  const [explaining, setExplaining] = useState(false);
  return (
    <div className="cu-page" data-testid="computer-use">
      <SettingsPage>
        <div className="sp-group">
          <section className="sp-card cu-hero" aria-labelledby="cu-hero-head">
            <div className="cu-hero-in">
              <MacPicture />
              <div className="cu-hero-words">
                <h4 id="cu-hero-head">{offer ? offer.title : W.head(shown)}</h4>
                <p data-reads={rows ? "" : undefined}>
                  {offer ? W.setUpLine : W.lead(shown, mac !== undefined)}
                </p>
                {/* The same button in both, so the keyboard can land on it. */}
                <div className="cu-hero-actions" data-offer={offer ? "" : undefined}>
                  {offer && (
                    <button
                      type="button"
                      className="button"
                      data-variant="primary"
                      data-testid="computer-use-set-up"
                      onClick={() => setSettingUp(connection.gatewayId)}
                    >
                      {offer.button}
                    </button>
                  )}
                  <button
                    ref={guide}
                    type="button"
                    className="button cu-guide"
                    data-variant="quiet"
                    data-size="sm"
                    onClick={() => setExplaining(true)}
                  >
                    {W.guide}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
        {rows ? (
          <MacPermissionRows bots={listed} read={read} onHelp={() => setExplaining(true)} />
        ) : (
          <div className="sp-group">
            <p className="sp-group-foot cu-lock">
              <LockIcon aria-hidden="true" />
              <span>{W.permissions(shown)}</span>
            </p>
          </div>
        )}
        {listed.length > 0 && (
          <SettingsGroup heading={W.bots(shown)} headingRef={botsHead} foot={foot.join(" ")}>
            <SettingsCard>
              {listed.map((bot) => (
                <BotRow
                  key={bot.id}
                  bot={bot}
                  mac={mac}
                  tasks={allowedTasks.filter((each) => each.bot.id === bot.id).length}
                  announce={announce}
                />
              ))}
            </SettingsCard>
          </SettingsGroup>
        )}
        {allowedTasks.length > 0 && (
          <SettingsGroup
            heading={W.tasks}
            foot={connection.macTaskAccess === true ? undefined : W.tasksOlder(shown)}
          >
            <SettingsCard testId="computer-use-tasks">
              {allowedTasks.map(({ bot, task, settled }) => (
                <TaskAccessRow
                  key={task.key}
                  bot={bot}
                  task={task}
                  settled={settled}
                  apart={apart.get(task.key)}
                  mac={shown}
                  why={removals.why(task.key)}
                  onRemove={() => removals.remove(task.key)}
                  // A settled task opens only by reopening it, which a look at its access never does.
                  onOpen={settled ? null : openTask}
                  heading={botsHead}
                />
              ))}
            </SettingsCard>
          </SettingsGroup>
        )}
        {none && (
          <SettingsGroup heading={W.bots(shown)}>
            <p className="sp-group-foot">{none.line}</p>
          </SettingsGroup>
        )}
        <SettingsGroup heading={W.session} headingRef={session}>
          <SettingsCard>
            {running && (
              <RunningRow
                key={running.task.key}
                {...running}
                announce={announce}
                onWatch={onWatch}
                heading={session}
              />
            )}
            <SettingsRow
              icon={<ScreenIcon />}
              title={watched ? W.watch : W.stop}
              line={watched ? W.watchLine(shown) : W.stopLine(shown)}
              testId="computer-use-session"
            />
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
      {explaining && (
        <InfoSheet
          title={W.section}
          testId="computer-use-guide"
          onClose={() => setExplaining(false)}
        >
          <SettingsCard>
            {W.steps.map(([title, line], at) => {
              const Mark = STEP_ICONS[at]!;
              return <SettingsRow key={title} icon={<Mark />} title={title} line={line} />;
            })}
          </SettingsCard>
          <p className="cu-read-guide">
            <a href={COMPUTER_USE_GUIDE} target="_blank" rel="noopener noreferrer">
              {W.readGuide}
            </a>
          </p>
        </InfoSheet>
      )}
      {settingUp !== null && (
        <SetUpMac
          bots={listed}
          first={none?.first}
          mac={mac}
          read={read ?? {}}
          waited={waited}
          openBot={openBot}
          openTask={openTask}
          onClose={() => setSettingUp(null)}
          fallbackFocus={guide}
        />
      )}
    </div>
  );
}
