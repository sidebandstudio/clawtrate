// The title bar's update button (docs/design/titlebar.md, section 3): what the
// host's update snapshot says, in one button's words. An app update takes
// precedence over the engine so its action stays in the same place.

import type { DesktopUpdateSnapshot, UpdateTrack } from "@clawtrate/core";
import { cutEnd } from "@clawtrate/core/web-address";
import { atStart } from "./format.ts";
import { downloadBlocked, misplacedLines, restartCapability } from "./update-restart.ts";
import { showUpdateFooter } from "./Updates.tsx";

export type UpdateEntry = {
  /** One word per state, for tests and styles. */
  state:
    | "engine"
    | "engine-updating"
    | "engine-waiting"
    | "engine-updated"
    | "offered"
    | "downloading"
    | "verifying"
    | "ready"
    | "needs-room"
    | "downloaded"
    | "restarting"
    | "on-quit"
    | "unconfirmed"
    | "check-failed"
    | "download-failed"
    | "install-failed";
  /** The visible words. */
  text: string;
  /** The accessible name, which begins with the visible words, so asking for them finds it. */
  name: string;
  /** An engine's in full, with Clawtrate and the computer named: its tooltip and description. */
  full?: string;
  tone: "plain" | "ready" | "warn";
  icon: "download" | "restart" | "clock" | "warn" | "busy" | "check";
  press: "updates" | "panel" | "none";
  /** Downloading: the share received, 0 to 100, rounded down to tens. */
  received?: number;
};

const OPEN = ". Open Updates";

/** The longest name of a computer the button shows whole. */
export const BUTTON_NAME_CHARS = 20;

/** Null while the update has nothing to say: the button is not shown. */
export function updateEntry(
  s: DesktopUpdateSnapshot | null,
  pending: UpdateTrack | null = s?.pendingTrack ?? null,
  engineOfferOrFailure = false,
  /** The engine's own update is under way, or restarting the engine. */
  engineUpdating = false,
  /** Hold the button under its open panel until the person dismisses the result. */
  engineUpdated = false,
  /** The engine's own update waits for its bots before it restarts. */
  engineWaits = false,
  /** The computer that engine runs on, as `machineName` names it; `own` for this computer's own. */
  on: { name: string; own?: boolean } = { name: "your computer" },
): UpdateEntry | null {
  const named = (text: string, version?: string, press: UpdateEntry["press"] = "updates") =>
    `${text}${version ? `: Clawtrate ${version}` : ""}${press === "updates" ? OPEN : ""}`;
  const entry = (
    kind: UpdateEntry["state"],
    text: string,
    icon: UpdateEntry["icon"],
    tone: UpdateEntry["tone"] = "plain",
    version?: string,
    press: UpdateEntry["press"] = "updates",
  ): UpdateEntry => ({ state: kind, text, name: named(text, version, press), tone, icon, press });
  if (
    !s ||
    !showUpdateFooter(s, pending) ||
    (s.state.kind === "downloading" && s.state.background)
  ) {
    // This computer's own is named Clawtrate: "Update this Mac" would sound like macOS.
    const its = on.own ? "Clawtrate" : cutEnd(on.name, BUTTON_NAME_CHARS);
    const engine = (
      kind: UpdateEntry["state"],
      text: string,
      full: string,
      icon: UpdateEntry["icon"],
    ): UpdateEntry => ({
      state: kind,
      text,
      name: text,
      full,
      tone: "plain",
      icon,
      press: "panel",
    });
    // A name cut short, or one that ends that way itself, has its "…" already.
    const goingOn = (words: string) => `${words.replace(/…$/, "")}…`;
    if (engineWaits)
      return engine(
        "engine-waiting",
        on.own ? "Update waiting" : `${atStart(its)} update waiting`,
        `Clawtrate update waiting on ${on.name}`,
        "busy",
      );
    if (engineUpdating)
      return engine(
        "engine-updating",
        goingOn(`Updating ${its}`),
        goingOn(`Updating Clawtrate on ${on.name}`),
        "busy",
      );
    if (engineUpdated)
      return engine(
        "engine-updated",
        `${atStart(its)} updated`,
        `Clawtrate updated on ${on.name}`,
        "check",
      );
    return engineOfferOrFailure
      ? engine("engine", `Update ${its}`, `Update Clawtrate on ${on.name}`, "download")
      : null;
  }
  const state = s.state;
  switch (state.kind) {
    case "offered":
      return entry(
        "offered",
        "Update available",
        "download",
        "plain",
        state.version,
        (s.install.kind === "unavailable-in-this-build" &&
          s.install.reason === "windows-registration-failed") ||
          (downloadBlocked(s.install) && !misplacedLines(s.install)?.button)
          ? "updates"
          : "panel",
      );
    case "downloading": {
      if (state.received >= state.expected)
        return {
          ...entry("verifying", "Checking download…", "download", "plain", state.version),
          received: 100,
        };
      const received = Math.floor((10 * state.received) / state.expected) * 10;
      return {
        ...entry("downloading", `Downloading ${received}%`, "download", "plain", state.version),
        received,
      };
    }
    case "verified":
      if (restartCapability(s)?.needsRoom)
        return entry("needs-room", "Update needs space", "warn", "warn", state.version, "panel");
      return restartCapability(s)
        ? entry("ready", "Restart to Update", "restart", "ready", state.version, "panel")
        : entry("downloaded", "Update downloaded", "download", "plain", state.version);
    case "preparing":
    case "handing-off":
      return entry("restarting", "Restarting…", "busy", "plain", state.version, "none");
    case "handed-to-system":
      return entry("on-quit", "Installs on quit", "clock", "plain", state.version);
    case "handoff-unconfirmed":
      return entry("unconfirmed", "Update unconfirmed", "warn", "warn");
    case "handoff-failed":
      return entry("install-failed", "Couldn't install", "warn", "warn");
    case "failed":
      // A failed check looks again by itself, so nothing needs the person: no amber (standard, 13).
      return state.stage === "download"
        ? entry("download-failed", "Download failed", "warn", "warn")
        : entry("check-failed", "Couldn't check", "warn");
    default:
      return null;
  }
}
