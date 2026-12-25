// Settings › Updates: Clawtrate on this device (its check, track and background download, as
// `Updates.tsx` has them), OpenClaw's update on a gateway, and on the engine Your computers: the
// computer where the bots live, its engine's version and where its update stands, with today's
// engine update card under it, then each other computer with its engine's version. What an update
// does and its checks are `Updates.tsx`'s and the engine client's, unchanged.

import type { ConnectionState, EngineUpdateState } from "@clawtrate/core";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { UpdatesWithOpenClaw } from "../bots/UpdateOpenClaw.tsx";
import { NO_ANSWER, waitsForBots } from "../engine-update.ts";
import { useWait } from "../OtherComputer.tsx";
import { machineName } from "../format.ts";
import { LaptopIcon, ServerIcon } from "../setup/machine-icons.tsx";
import { entryKey, machinesOf, stateOf, titleOf, type Machine } from "../setup/MachinesSection.tsx";
import { appAheadOf, type useDesktopUpdateSnapshot } from "../update-reading.ts";
import {
  EngineUpdate,
  filledUpdate,
  shownUpdateAction,
  Updates,
  useEngineResult,
} from "../Updates.tsx";
import { RowState, SettingsCard, SettingsGroup, SettingsOpenRow, SettingsPage } from "./parts.tsx";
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
  /** As this app's own failed check says it. */
  checkFailed: "Couldn't check",
  available: "Update available",
  behind: "Older than this app",
  current: "Up to date",
  /** Older than this app, and its own check found nothing newer. */
  newest: "No newer version yet",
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
 * Up to date only when a check on record said so, and never for one older than this app (`behind`). Away from the engine, "Can't be reached" only once
 * the window's own line says so (`unreached`, the wait's stage); a connection still being made,
 * or one the person ended, says nothing.
 */
export function engineState(
  state: {
    connection: Pick<ConnectionState, "status">;
    engineUpdate?: EngineUpdateState | undefined;
  },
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
      return { words: waitsForBots(update) ? W.waiting : W.updating, tone: "off" };
    case "restarting":
      return { words: W.restarting, tone: "off" };
    case "rolled-back":
      return { words: W.failed, tone: "danger" };
    case "failed":
      if (update.asked === true) return { words: W.failed, tone: "danger" };
      // A check nobody asked for changed nothing: it couldn't look, as the card under the row says,
      // and looks again by itself, so nothing needs the person.
      if (!NO_ANSWER.includes(update.reason)) return { words: W.checkFailed, tone: "off" };
  }
  if (state.connection.status !== "connected")
    return unreached ? { words: W.unreachable, tone: "off" } : null;
  const newest = behind
    ? ({ words: W.newest, tone: "off" } as const)
    : ({ words: W.current, tone: "ok" } as const);
  switch (update?.phase) {
    case "updated":
      return update.atNextStart ? { words: W.ready, tone: "off" } : newest;
    case "available":
      return { words: W.available, tone: "warn" };
    case "current":
      return newest;
  }
  return behind ? { words: W.behind, tone: "warn" } : null;
}

/**
 * A computer where the bots don't live now: where its engine's update stands, by the same record
 * and in the same words as where they do, or, away from its engine, what Computers says of it. A
 * wait for its bots outlives a lost connection, so away it is no longer said.
 */
export function otherState(
  machine: Machine,
  behind: boolean,
): { words: string; tone: Tone } | null {
  const connected = machine.state === "connected";
  const { engineVersion: version, engineUpdate: last } = machine;
  // A check of a version it no longer has: it was updated from elsewhere since.
  const old =
    (last?.phase === "available" || last?.phase === "current") &&
    version !== undefined &&
    version !== last.current;
  const engineUpdate = old ? undefined : last;
  const update = engineState(
    { connection: { status: connected ? "connected" : "disconnected" }, engineUpdate },
    behind,
    false,
  );
  if (connected || (update && !waitsForBots(engineUpdate))) return update;
  const said = stateOf(machine, null);
  return said && { words: said.word, tone: said.tone ?? "off" };
}

/** One computer: its name, its engine's version and its state; it opens the computer's page. */
function ComputerRow({
  machine,
  name,
  version,
  state,
  testId,
  onOpen,
}: {
  machine: Machine;
  name: string;
  version: string | undefined;
  state: { words: string; tone: Tone } | null;
  testId: string;
  onOpen: (machine: Machine) => void;
}) {
  return (
    <SettingsOpenRow
      // The mark Computers gives it: this computer's own, or another's.
      icon={machine.kind === "here" || machine.thisMac ? <LaptopIcon /> : <ServerIcon />}
      title={name}
      line={version && UPDATES_PAGE_WORDS.engine(version)}
      value={
        state && (
          <span data-testid={`${testId}-state`}>
            <RowState tone={state.tone}>{state.words}</RowState>
          </span>
        )
      }
      onOpen={() => onOpen(machine)}
      testId={testId}
    />
  );
}

export function UpdatesPage({
  waitingMessages,
  onOpenComputer,
  ...reading
}: ReturnType<typeof useDesktopUpdateSnapshot> & {
  waitingMessages: string;
  /** Opens a computer's page, in Computers. */
  onOpenComputer: (machine: Machine) => void;
}) {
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
  const machines = machinesOf(connection, [], platform, state.botHomes);
  const living = machines.find((each) => each.current)!;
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
              <ComputerRow
                machine={living}
                // As Computers lists it, told apart from another of its name.
                name={living.homeId ? titleOf(living) : machineName(connection, true)}
                version={version ?? undefined}
                state={shown}
                testId="updates-computer"
                onOpen={onOpenComputer}
              />
              {/* Today's card for the engine's update, with its buttons, while it has something
                  to do or wait for. */}
              {!nothingToDo && (
                <EngineUpdate engine={reading.engine} quiet={appFilled} result={engineResult} />
              )}
              {machines
                .filter((each) => !each.current)
                .map((each) => (
                  <ComputerRow
                    key={entryKey(each)}
                    machine={each}
                    name={titleOf(each)}
                    version={each.engineVersion}
                    // This app's own engine is this app's version.
                    state={otherState(
                      each,
                      each.kind !== "here" &&
                        !!each.engineVersion &&
                        appAheadOf(each.engineVersion, reading.snapshot, info) !== null,
                    )}
                    testId="updates-other-computer"
                    onOpen={onOpenComputer}
                  />
                ))}
            </SettingsCard>
          </SettingsGroup>
        )}
      </div>
    </SettingsPage>
  );
}
