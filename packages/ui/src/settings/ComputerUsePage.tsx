// Settings › Computer use: which bots may use the Mac their engine runs on, each with the switch its
// own settings have (`setBotComputer`), whether macOS has given Clawtrate Screen Recording and
// Accessibility, and how a session is watched, taken over and stopped. The permissions are read
// without asking macOS for anything; a row opens its page in System Settings only at a press.

import type { Bot, ClawtrateState, MacPermission, MacPermissions } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { allowedOn, availableMac, availableScreen, machineName } from "../format.ts";
import { ALLOWED_LABEL } from "../bots/rule-words.ts";
import { DOCS_URL } from "../help-prompt.ts";
import { LockIcon, PointerIcon, ScreenIcon, ScreenShareIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import mark from "../assets/logo-mark.png";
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

export const COMPUTER_USE_TITLE = "Computer use";

/** The guide's part on letting a bot use a Mac. */
export const COMPUTER_USE_GUIDE = `${DOCS_URL}#watch-a-bot-s-computer`;

/** The bots whose engine lets them use its Mac: only those of that computer offer the switch. */
export const macBots = (bots: readonly Bot[]): Bot[] =>
  bots.filter((bot) => bot.canUseMac !== undefined);

/** Whether Settings lists Computer use: the engine in use offers its Mac to its bots. */
export const computerUseShown = (state: Pick<ClawtrateState, "connection" | "bots">): boolean =>
  state.connection.engine === true && macBots(state.bots).length > 0;

/** The engine in use has answered, and lets none of its bots use its Mac: the page has nothing to show. */
export const computerUseGone = (state: Pick<ClawtrateState, "connection" | "bots">): boolean =>
  state.connection.status === "connected" && state.bots.length > 0 && !computerUseShown(state);

/** The Mac as the page names it: this Mac, or the computer whose engine is in use. */
const macOf = (connection: ClawtrateState["connection"]): string =>
  connection.otherComputer?.current || !connection.scopes.includes("owner")
    ? machineName(connection)
    : "this Mac";

export const computerUseWords = {
  head: (mac: string) => `Let bots use ${mac}`,
  lead: (mac: string, mayChange: boolean) =>
    `A bot asks before it uses ${mac}, unless ${mayChange ? "you turn it on here" : "it’s on below"}. You stay in control of each session.`,
  guide: "How it works",
  bots: (mac: string) => `Bots on ${mac}`,
  // What each bot's switch means, under its name.
  asks: "Ask every time",
  allowed: ALLOWED_LABEL,
  // Said where this device may not change the switches: who can, and where.
  ownerOnly: (on: string) => `Only the owner can change this, on ${on}.`,
  on: "On",
  off: "Off",
  permissions: (mac: string) =>
    `The first time a bot needs Screen Recording or Accessibility, its task offers to open System Settings on ${mac}. Only you can approve a macOS permission.`,
  macPermissions: "Mac permissions",
  recording: "Screen Recording",
  recordingLine: "See what’s on the screen.",
  accessibility: "Accessibility",
  accessibilityLine: "Move the pointer, click and type.",
  approve: "Only you can approve a macOS permission. Choose one to open it in System Settings.",
  session: "During a session",
  watch: "Watch, take over or stop",
  watchLine: (mac: string) =>
    `Open Computer beside a bot’s chat to watch. Use Take control to pause a bot immediately. Stop computer use, in the menu bar${mac === "this Mac" ? "" : ` on ${mac}`}, ends its session.`,
  // Where nobody can watch from here, only that computer's own menu bar stops a session.
  stop: "Stop a session",
  stopLine: (mac: string) => `Choose Stop computer use from the Clawtrate menu bar icon on ${mac}.`,
  failed: "Couldn’t change Mac access.",
};
const W = computerUseWords;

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
 * past the Mac it was read on. A read that fails says nothing of either.
 */
export function useMacPermissions(reads: boolean): MacPermissions | null {
  const permissions = useBridge().macPermissions;
  const [read, setRead] = useState<MacPermissions | null>(null);
  useEffect(() => {
    if (!reads || !permissions) return;
    let newest = 0;
    let open = true;
    const look = () => {
      const asked = ++newest;
      permissions.read().then(
        (answer) => open && asked === newest && setRead(answer),
        () => open && asked === newest && setRead({}),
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

/** Each permission macOS answered for: a press opens its page in System Settings. */
function MacPermissionRows({ read }: { read: MacPermissions }) {
  const permissions = useBridge().macPermissions!;
  return (
    <SettingsGroup
      heading={W.macPermissions}
      foot={
        <span className="cu-lock">
          <LockIcon aria-hidden="true" />
          <span>{W.approve}</span>
        </span>
      }
    >
      <SettingsCard testId="computer-use-permissions">
        {PERMISSIONS.map(([key, title, line, Mark]) => {
          const given = read[key];
          return (
            <SettingsOpenRow
              key={key}
              icon={<Mark />}
              title={title}
              line={line}
              value={
                given === undefined ? undefined : (
                  <RowState tone={given ? "ok" : "off"}>{given ? W.on : W.off}</RowState>
                )
              }
              onOpen={() => permissions.open(key)}
              testId={`computer-use-${key}`}
            />
          );
        })}
      </SettingsCard>
    </SettingsGroup>
  );
}

/** One bot's row: its name and the very switch its own settings have, with the same write. */
function BotRow({
  bot,
  mac,
  announce,
}: {
  bot: Bot;
  /** The Mac as the bot's own switch names it; undefined where this device may not change it. */
  mac: string | undefined;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = bot.canUseMac === true;
  const how = on ? W.allowed : W.asks;
  const save = (next: boolean) => {
    // Never `disabled` while it saves: that would drop the keyboard from the row.
    if (busy) return;
    setError(null);
    setBusy(true);
    screenStamp(bridge, shownStamp(connection))
      .then((stamp) => bridge.invoke({ type: "setBotComputer", botId: bot.id, on: next, stamp }))
      .then(
        () => announce(next ? "Mac access on" : "Mac access off"),
        () => {
          setError(W.failed);
          announce(W.failed);
        },
      )
      .finally(() => setBusy(false));
  };
  if (mac === undefined)
    return (
      <SettingsRow
        icon={<Avatar bot={bot} />}
        title={bot.name}
        line={how}
        testId={`computer-use-${bot.id}`}
      >
        <span>{on ? W.on : W.off}</span>
      </SettingsRow>
    );
  return (
    <SettingsSwitchRow
      icon={<Avatar bot={bot} />}
      title={bot.name}
      line={error ?? how}
      on={on}
      onToggle={() => save(!on)}
      busy={busy}
      testId={`computer-use-${bot.id}-switch`}
    />
  );
}

export function ComputerUsePage({ announce }: { announce: (text: string) => void }) {
  const { connection, bots } = useClawtrateState();
  const mac = availableMac(connection);
  const shown = macOf(connection);
  const listed = macBots(bots);
  const on = allowedOn(connection);
  const added = connection.otherComputer?.current === true;
  // The same rule as the Computer view beside a chat: an added Mac's engine offers none yet.
  const watched = listed.some((bot) => availableScreen(connection, bot) !== undefined);
  // macOS's answers are this Mac's: only its owner, on its own engine, sees them.
  const read = useMacPermissions(connection.scopes.includes("owner") && !added);
  const answered =
    read !== null && (read.recording !== undefined || read.accessibility !== undefined);
  return (
    <div className="cu-page" data-testid="computer-use">
      <SettingsPage>
        <div className="sp-group">
          <section className="sp-card cu-hero" aria-labelledby="cu-hero-head">
            <div className="cu-hero-in">
              <MacPicture />
              <div className="cu-hero-words">
                <h4 id="cu-hero-head">{W.head(shown)}</h4>
                <p>{W.lead(shown, mac !== undefined)}</p>
                <a
                  className="button cu-guide"
                  data-variant="quiet"
                  data-size="sm"
                  href={COMPUTER_USE_GUIDE}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {W.guide}
                </a>
              </div>
            </div>
          </section>
        </div>
        {listed.length > 0 && (
          <SettingsGroup
            heading={W.bots(shown)}
            foot={mac === undefined && on !== undefined ? W.ownerOnly(on) : null}
          >
            <SettingsCard>
              {listed.map((bot) => (
                <BotRow key={bot.id} bot={bot} mac={mac} announce={announce} />
              ))}
            </SettingsCard>
          </SettingsGroup>
        )}
        {answered ? (
          <MacPermissionRows read={read} />
        ) : (
          <div className="sp-group">
            <p className="sp-group-foot cu-lock">
              <LockIcon aria-hidden="true" />
              <span>{W.permissions(shown)}</span>
            </p>
          </div>
        )}
        <SettingsGroup heading={W.session}>
          <SettingsCard>
            <SettingsRow
              icon={<ScreenIcon />}
              title={watched ? W.watch : W.stop}
              line={watched ? W.watchLine(shown) : W.stopLine(shown)}
              testId="computer-use-session"
            />
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
    </div>
  );
}
