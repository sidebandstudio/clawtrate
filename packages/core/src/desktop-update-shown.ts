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

/**
 * Why the update source wasn't reached through the proxy this computer uses, after the line that
 * says what failed. `installer`: beside it the page has that of the version that didn't download.
 */
export function proxyLine(reason: string, device: string | undefined, installer: boolean) {
  const here = device === "Windows" ? "this PC" : device === "Mac" ? "this Mac" : "this computer";
  switch (reason) {
    case "proxy-sign-in":
      return (
        ` The proxy on ${here} asks for a sign-in, which Clawtrate can't do.` +
        (installer ? " You can download the new version in your browser." : "")
      );
    case "proxy-refused":
      return ` The proxy on ${here} refused the connection.`;
    case "proxy-unreachable":
      return ` The proxy set on ${here} didn't answer.`;
    case "proxy-unsupported":
      return ` Clawtrate can't use the kind of proxy set on ${here}.`;
    case "certificate-refused":
      return " The connection to the update source couldn't be verified.";
    default:
      return "";
  }
}
