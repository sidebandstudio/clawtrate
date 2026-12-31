import { runsComputer } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { appUpdatesIt, canRetryEngineCheck } from "../engine-update.ts";
import { ChevronIcon } from "../icons.tsx";
import type { Machine } from "../setup/MachinesSection.tsx";
import { MACHINES_WORDS } from "../setup/machine-words.ts";
import { botListStamp } from "../stamp.ts";
import type { useDesktopUpdateSnapshot } from "../update-reading.ts";
import { shownUpdateAction } from "../Updates.tsx";
import {
  asksForMac,
  computerUseShown,
  computerUseWords,
  macBots,
  macTasks,
} from "./ComputerUsePage.tsx";
import { RowState } from "./parts.tsx";
import { engineState, UPDATES_PAGE_WORDS } from "./UpdatesPage.tsx";

export type ComputerPages = {
  open: (page: "computer-use" | "updates") => void;
  updates?: ReturnType<typeof useDesktopUpdateSnapshot>;
};

function OpenRow({ title, line, open }: { title: string; line?: string; open: () => void }) {
  return (
    <div>
      <button type="button" className="b-open settings-card-row" onClick={open}>
        <span className="settings-card-text">
          <span className="settings-card-title">{title}</span>
          {line && <small>{line}</small>}
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

/** The switches on Computer use belong to the Mac in use, once it has given its bots. */
export function MacUse({ pages }: { pages: ComputerPages }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  if (
    bridge.info.setup?.platform !== "darwin" ||
    !computerUseShown(state, bridge) ||
    !botListStamp(state.connection, state.discovery)
  )
    return null;
  const bots = macBots(state.bots);
  const allowed = bots.filter((bot) => bot.canUseMac).length;
  const tasks = macTasks(bots, state.tasksByBot).length;
  const W = computerUseWords;
  const line = !bots.length
    ? state.bots.length
      ? W.noneHere
      : W.noBots
    : allowed === 0
      ? (asksForMac(tasks, state.connection.macTaskAccess === true) ?? W.asks)
      : W.goAheadHere(allowed, tasks);
  return (
    <div className="facts settings-card">
      <OpenRow title={W.section} line={line} open={() => pages.open("computer-use")} />
    </div>
  );
}

/** A check always goes to the engine in use. The bundled engine updates with the app. */
export function ComputerDetails({
  machine,
  live,
  pages,
  onDetails,
}: {
  machine: Machine;
  live: boolean;
  pages: ComputerPages | undefined;
  onDetails: (() => void) | null;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, engineUpdate } = state;
  const version = machine.current
    ? live && connection.status === "connected" && !connection.saved && connection.serverVersion
    : machine.state === "connected" && machine.engineVersion;
  if (!version && !onDetails) return null;
  const reading = pages?.updates;
  const app = machine.kind === "here" && connection.bundledEngine;
  const manage = machine.current && connection.canManage && runsComputer(connection);
  const failed = engineUpdate?.phase === "failed" && !engineUpdate.asked && !engineUpdate.ssh;
  const byApp = manage && !app && failed && engineUpdate.detail === "in-app";
  const status =
    manage && !app && engineUpdate && !byApp
      ? failed
        ? { tone: "danger" as const, words: "Couldn't check for updates." }
        : engineState(state, !!reading?.engine, false)
      : null;
  const snapshot = reading?.snapshot;
  const check = app
    ? reading &&
      !reading.working &&
      shownUpdateAction(reading.snapshot, reading.pending) === "Check for updates"
    : !engineUpdate ||
      (failed && canRetryEngineCheck(engineUpdate.reason)) ||
      engineUpdate.phase === "current";
  return (
    <div className="facts settings-card">
      {version && (
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">
              {UPDATES_PAGE_WORDS.engine(version)}
            </span>
            {byApp && <small role="status">{appUpdatesIt(connection)}</small>}
            {status && (
              <small role="status">
                <RowState tone={status.tone}>{status.words}</RowState>
              </small>
            )}
          </span>
          {manage && pages && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                if (check && !app) {
                  void bridge.invoke({ type: "checkEngineUpdate" }).catch(() => {});
                  return;
                }
                if (check && snapshot?.selectedTrack)
                  void reading?.check(snapshot.selectedTrack, snapshot.revision);
                pages.open("updates");
              }}
            >
              {check ? "Check for updates" : "View updates"}
            </button>
          )}
        </div>
      )}
      {onDetails && <OpenRow title={MACHINES_WORDS.details} open={onDetails} />}
    </div>
  );
}
