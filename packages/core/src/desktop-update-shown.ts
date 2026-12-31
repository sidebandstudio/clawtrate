// What Settings › Updates shows of a snapshot that the desktop's host says too, when a bot asked
// (#3873): one wording and one rule for both.
import type {
  DesktopUpdateSnapshot,
  DesktopUpdateState,
  FailedUpdateTry,
  UpdateTrack,
} from "./desktop-updates.ts";

/** What the person calls each track. */
export const UPDATE_TRACK_NAMES = { stable: "Stable", nightly: "Beta" } as const;

/**
 * How a version reads to a person (F-561). A Beta build numbered with three
 * numbers shows its channel beside the number: "Beta · 0.2.3". Every other
 * version reads as it is, the dated Beta form included, which names Beta itself.
 */
export function versionLabel(version: string, track: UpdateTrack | null): string {
  return track === "nightly" && /^\d+\.\d+\.\d+$/.test(version) ? `Beta · ${version}` : version;
}

/** Whether a try at the update itself failed, and not a check for one. */
export function updateTryFailed(state: DesktopUpdateState): state is FailedUpdateTry {
  return state.kind === "handoff-failed" || (state.kind === "failed" && state.stage === "download");
}

/** Whether nothing here would install what a download fetched, so none is offered. */
export function downloadBlocked(install: DesktopUpdateSnapshot["install"]) {
  return (
    install.kind === "unavailable-in-this-build" &&
    (install.reason === "build-not-signed" ||
      install.reason === "windows-install-pending-trial" ||
      install.reason === "windows-all-users" ||
      install.reason === "no-installer-path" ||
      install.reason === "windows-folder-quote" ||
      install.reason === "mac-translocated" ||
      install.reason === "mac-translocated-finder" ||
      install.reason === "mac-in-applications")
  );
}
