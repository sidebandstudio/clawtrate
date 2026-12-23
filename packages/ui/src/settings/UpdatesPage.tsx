// Settings › Updates: Clawtrate on this device (its check, track and background download, as
// `Updates.tsx` has them), OpenClaw's update on a gateway, and on the engine Your computers: the
// computer where the bots live, its engine's version and where its update stands, with today's
// engine update card under it. What an update does and its checks are `Updates.tsx`'s and the
// engine client's, unchanged.

import type { ClawtrateState } from "@clawtrate/core";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { UpdatesWithOpenClaw } from "../bots/UpdateOpenClaw.tsx";
import { NO_ANSWER } from "../engine-update.ts";
import { useWait } from "../OtherComputer.tsx";
import { machineName } from "../format.ts";
import { LaptopIcon, ServerIcon } from "../setup/machine-icons.tsx";
import { machinesOf } from "../setup/MachinesSection.tsx";
import type { useDesktopUpdateSnapshot } from "../update-reading.ts";
import {
  EngineUpdate,
  filledUpdate,
  shownUpdateAction,
  Updates,
  useEngineResult,
} from "../Updates.tsx";
import { RowState, SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "./parts.tsx";
import "./UpdatesPage.css";

/** The words of this page that no other screen says. */
export const UPDATES_PAGE_WORDS = {
  computers: "Your computers",
  engine: (version: string) => `Engine ${version}`,
  checking: "Checking",
  waiting: "Waiting for bots",
  updating: "Updating",
  restarting: "Restarting",
  ready: "Ready at next restart",
  failed: "Couldn't update",
  available: "Update available",
  behind: "Older than this app",
  current: "Up to date",
  unreachable: "Can't be reached",
} as const;

/** This device in a word, by the host's platform. */
const DEVICES: Record<string, string> = { darwin: "Mac", win32: "Windows", linux: "Linux" };

/** The dot: well, something to do, went wrong, or under way or out of reach. */
type Tone = "ok" | "warn" | "danger" | "off";

/**
 * Where the engine's update stands, in words and a dot, by what the engine and its client
 * recorded; null when nothing is known of it. A failure the engine never answered (no such call,
 * not allowed, not connected) isn't an update that failed: the card under the row says what to do.
 * Up to date only when a check on record said so. Away from the engine, "Can't be reached" only once
 * the window's own line says so (`unreached`, the wait's stage); a connection still being made,
 * or one the person ended, says nothing.
 */
export function engineState(
  state: Pick<ClawtrateState, "connection" | "engineUpdate">,
  behind: boolean,
  unreached: boolean,
): { words: string; tone: Tone } | null {
  const W = UPDATES_PAGE_WORDS;
  const update = state.engineUpdate;
  switch (update?.phase) {
    case "checking":
      return { words: W.checking, tone: "off" };
    case "waiting":
      return { words: W.waiting, tone: "off" };
    case "updating":
      return { words: W.updating, tone: "off" };
    case "restarting":
      return { words: W.restarting, tone: "off" };
    case "rolled-back":
      return { words: W.failed, tone: "danger" };
    case "failed":
      if (update.asked === true || !NO_ANSWER.includes(update.reason))
        return { words: W.failed, tone: "danger" };
  }
  if (state.connection.status !== "connected")
    return unreached ? { words: W.unreachable, tone: "off" } : null;
  switch (update?.phase) {
    case "updated":
      return update.atNextStart
        ? { words: W.ready, tone: "off" }
        : { words: W.current, tone: "ok" };
    case "available":
      return { words: W.available, tone: "warn" };
    case "current":
      return { words: W.current, tone: "ok" };
  }
  return behind ? { words: W.behind, tone: "warn" } : null;
}

export function UpdatesPage({
  waitingMessages,
  ...reading
}: ReturnType<typeof useDesktopUpdateSnapshot> & { waitingMessages: string }) {
  const { info } = useBridge();
  const platform = info.setup?.platform;
  const state = useClawtrateState();
  const { connection } = state;
  const engineResult = useEngineResult(true);
  const appFilled = filledUpdate(shownUpdateAction(reading.snapshot, reading.pending)) === "app";
  const { stage } = useWait(connection);
  // The version of the engine this window is connected to now, never one of an earlier session.
  const version =
    engineResult ?? (connection.status === "connected" ? connection.serverVersion : undefined);
  // The mark Computers gives it: this computer's own, or another's.
  const living = machinesOf(connection, [], platform, state.botHomes).find((each) => each.current);
  const own = living?.kind === "here" || living?.thisMac;
  const shown = engineState(state, !!reading.engine, stage === "unreached");
  // An engine its check found on the newest release has nothing to do or wait for: its row alone.
  const nothingToDo = engineResult === null && state.engineUpdate?.phase === "current";
  return (
    <SettingsPage>
      <div className="settings-updates">
        <UpdatesWithOpenClaw
          filled={!appFilled}
          app={
            <Updates
              waitingMessages={waitingMessages}
              version={info.version}
              device={platform && DEVICES[platform]}
              {...reading}
            />
          }
        />
        {connection.engine && (
          <SettingsGroup heading={UPDATES_PAGE_WORDS.computers}>
            <SettingsCard testId="updates-computers">
              <SettingsRow
                icon={own ? <LaptopIcon /> : <ServerIcon />}
                title={machineName(connection, true)}
                line={version ? UPDATES_PAGE_WORDS.engine(version) : undefined}
                testId="updates-computer"
              >
                {shown && (
                  <span data-testid="updates-computer-state">
                    <RowState tone={shown.tone}>{shown.words}</RowState>
                  </span>
                )}
              </SettingsRow>
              {/* Today's card for the engine's update, with its buttons, while it has something
                  to do or wait for. */}
              {!nothingToDo && (
                <EngineUpdate engine={reading.engine} quiet={appFilled} result={engineResult} />
              )}
            </SettingsCard>
          </SettingsGroup>
        )}
      </div>
    </SettingsPage>
  );
}
