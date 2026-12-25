// The title bar's update button (docs/design/titlebar.md, section 3): what the
// host's update snapshot says, in one button's words. An app update takes
// precedence over the engine so its action stays in the same place.

import type { DesktopUpdateSnapshot, UpdateTrack } from "@clawtrate/core";
import { downloadBlocked, restartCapability } from "./update-restart.ts";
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
    | "downloaded"
    | "restarting"
    | "on-quit"
    | "unconfirmed"
    | "check-failed"
    | "download-failed"
    | "install-failed";
  /** The visible words. */
  text: string;
  /** The accessible name: the visible words first. */
  name: string;
  tone: "plain" | "ready" | "warn";
  icon: "download" | "restart" | "clock" | "warn" | "busy" | "check";
  press: "updates" | "panel" | "none";
  /** Downloading: the share received, 0 to 100, rounded down to tens. */
  received?: number;
};

const OPEN = ". Open Updates";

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
    if (engineWaits)
      return entry("engine-waiting", "Engine update waiting", "busy", "plain", undefined, "panel");
    if (engineUpdating)
      return entry("engine-updating", "Updating engine…", "busy", "plain", undefined, "panel");
    if (engineUpdated)
      return entry("engine-updated", "Engine updated", "check", "plain", undefined, "panel");
    return engineOfferOrFailure
      ? entry("engine", "Engine update", "download", "plain", undefined, "panel")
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
        downloadBlocked(s.install) ? "updates" : "panel",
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
