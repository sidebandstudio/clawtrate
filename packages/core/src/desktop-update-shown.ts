// What Settings › Updates and the Mac menu both say about an update.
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
      install.reason === "mac-in-applications" ||
      install.reason === "linux-package")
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

type Reason = Extract<DesktopUpdateState, { kind: "handoff-failed" }>["reason"];
const CANT_HERE = "Clawtrate can't update itself from where it is now.";
const IN_APPLICATIONS = "Clawtrate is in Applications now.";
export const WINDOWS_INSTALL_STEPS =
  "To update, download the new installer, quit Clawtrate, then run it.";
export const LINUX_INSTALL_STEPS =
  "To update, download the new package, quit Clawtrate, then install it.";
const reasons: Record<Exclude<Reason, "no-verified-download">, string> = {
  "windows-install-pending-trial": "Restart to update on Windows is unavailable in this build.",
  "windows-all-users": WINDOWS_INSTALL_STEPS,
  "windows-registration-failed": "Clawtrate couldn't check how it's installed on this PC.",
  "build-not-signed": "This build can't install updates itself.",
  "no-installer-path": "Clawtrate can't install updates on this system.",
  "windows-folder-quote":
    "This copy can't update itself because the path to its folder has an apostrophe. Download the new installer from clawtrate.dev/download/windows, quit Clawtrate, then run it.",
  "mac-translocated": `${CANT_HERE} Move it to Applications.`,
  "mac-translocated-finder": `${CANT_HERE} Quit Clawtrate and drag it to Applications in Finder.`,
  "mac-in-applications": `${IN_APPLICATIONS} Quit and open it again to finish.`,
  "linux-package": "On Linux, Clawtrate can't install updates itself.",
  "artifact-changed": "Couldn't verify the saved update again.",
  "mac-designated-requirement": "The update doesn't meet this app's macOS signing requirement.",
  "inspection-failed": "Couldn't finish checking the downloaded update.",
  "running-signature-untrusted": "Couldn't verify the signature of the running app.",
  "installer-version": "The downloaded app's version doesn't match the offered version.",
  "mac-archive": "The downloaded archive can't be used for this update.",
  "mac-bundle-identifier": "The downloaded Mac app has a different app identifier.",
  "mac-architecture": "The downloaded Mac app is for a different processor.",
  "attempt-not-saved": "Couldn't save the restart attempt on this device.",
  "installer-failed": "Couldn't hand the update to the installer.",
  "mac-updater-refused":
    "The macOS updater refused the update before receiving it. Nothing was installed.",
};

const MOVES = {
  "mac-translocated": "Move to Applications",
  "mac-translocated-finder": null,
  "mac-in-applications": "Quit and open",
} as const;

/** What to do where this copy can't update itself, and its button (#5730); null anywhere else. */
export function misplacedLines(install: DesktopUpdateSnapshot["install"]) {
  if (install.kind !== "unavailable-in-this-build") return null;
  const { reason } = install;
  const button = Object.hasOwn(MOVES, reason) ? MOVES[reason as keyof typeof MOVES] : undefined;
  if (button === undefined) return null;
  const title = button === "Quit and open" ? IN_APPLICATIONS : CANT_HERE;
  return { title, line: reasons[reason as keyof typeof MOVES].slice(title.length + 1), button };
}

export function refusalLine(reason: Reason) {
  if (reason === "no-verified-download") return "";
  return Object.hasOwn(reasons, reason)
    ? reasons[reason]
    : "This update can't be installed from here.";
}

export function restartCapability(s: DesktopUpdateSnapshot) {
  return s.state.kind === "verified" &&
    s.install.kind === "restart-available" &&
    s.state.offerId === s.install.offerId
    ? s.install
    : null;
}

export function handoffLocked(state: DesktopUpdateState) {
  return (
    state.kind === "preparing" ||
    state.kind === "handing-off" ||
    state.kind === "handed-to-system" ||
    state.kind === "handoff-unconfirmed"
  );
}
