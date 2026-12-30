import {
  downloadBlocked,
  handoffLocked,
  misplacedLines,
  refusalLine,
  restartCapability,
  UPDATE_TRACK_NAMES,
  versionLabel,
  type DesktopUpdateFailure,
  type DesktopUpdateSnapshot,
} from "@clawtrate/core";
import type { MessageBoxSyncOptions } from "electron";
import type { DesktopUpdateService } from "./service.ts";

type Updates = Pick<DesktopUpdateService, "get" | "check" | "download" | "askRestart">;

function why(reason: DesktopUpdateFailure): string {
  switch (reason) {
    case "development-build":
      return "This development build doesn't update itself.";
    case "not-configured":
    case "no-updater":
      return "This copy has no update source.";
    case "invalid-version":
      return "Clawtrate couldn't read its version number.";
    case "unsupported-system":
    case "no-file-for-this-system":
      return "The update source has no file for this system.";
    case "timed-out":
      return "The update source took too long to answer.";
    case "unreachable":
    case "http-status":
      return "Clawtrate couldn't reach the update source.";
    case "write-failed":
      return "Clawtrate couldn't save the update on this Mac.";
    case "artifact-changed":
    case "size-mismatch":
    case "hash-mismatch":
      return "The downloaded file doesn't match the update source.";
    default:
      return "Clawtrate couldn't verify the information from the update source.";
  }
}

/** The application menu stays available even when no window can take a shortcut. */
export function menuUpdates(host: {
  service(): Updates | null;
  show(options: MessageBoxSyncOptions): number;
  open(url: string): void;
  question(): Parameters<Updates["askRestart"]>[2];
  send(id: number): boolean;
}) {
  let active = false;
  let request = 0;
  let answer: ((warning: string | null) => void) | undefined;

  // Only the page knows its outboxes, attachments and edits. A missing answer is not an empty one.
  async function warning() {
    const id = ++request;
    const pending = Promise.withResolvers<string | null>();
    answer = pending.resolve;
    const timer = setTimeout(() => pending.resolve(null), 1000);
    try {
      return host.send(id) ? await pending.promise : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      answer = undefined;
    }
  }

  function offer(message: string, detail: string, action: string) {
    return (
      host.show({ message, detail, buttons: [action, "Later"], defaultId: 1, cancelId: 1 }) === 0
    );
  }
  function failed(detail: string, message = "Couldn't check for updates.") {
    if (offer(message, detail, "Open Website")) host.open("https://clawtrate.dev/");
  }
  const changed = () => host.show({ message: "The update changed. Check again." });

  function busy({ state, pendingTrack }: DesktopUpdateSnapshot) {
    if (pendingTrack) return "Clawtrate is changing the update track.";
    if (state.kind === "checking") return "Clawtrate is already checking for updates.";
    if (state.kind === "downloading") return `Clawtrate ${state.version} is downloading.`;
    if (state.kind === "handoff-unconfirmed")
      return "macOS may still install the update when Clawtrate quits.";
    if (state.kind === "handed-to-system")
      return "Clawtrate handed the update to the macOS updater.";
    if (handoffLocked(state)) return "Clawtrate is preparing to restart.";
  }

  async function run(updates: Updates) {
    let at = updates.get();
    const move = misplacedLines(at.install);
    if (move) return host.show({ message: move.title, detail: move.line });
    const running = busy(at);
    if (running) return host.show({ message: running });

    // A fresh check discards a verified file. Keep it while it can still be installed.
    if (!restartCapability(at)) {
      const reply = await updates.check(at.selectedTrack, at.revision);
      at = reply.snapshot;
      if (reply.outcome !== "accepted" && at.state.kind !== "failed") return changed();
    }
    if (at.state.kind === "nothing-newer" && at.runningVersion) {
      const message =
        at.selectedTrack && at.selectedTrack !== at.runningTrack
          ? `No newer ${UPDATE_TRACK_NAMES[at.selectedTrack]} build was offered.`
          : "Clawtrate is up to date.";
      return host.show({
        message,
        detail: `Clawtrate ${versionLabel(at.runningVersion, at.runningTrack)} is running.`,
      });
    }
    if (at.state.kind === "offered") {
      const { state, install } = at;
      if (install.kind === "unavailable-in-this-build" && downloadBlocked(install))
        return failed(refusalLine(install.reason), "Clawtrate can't install this update.");
      if (
        !offer(
          `Clawtrate ${versionLabel(state.version, at.selectedTrack)} is available.`,
          "Download the update now?",
          "Download",
        )
      )
        return;
      const reply = await updates.download(state.offerId);
      if (reply.outcome !== "accepted") return changed();
      at = reply.snapshot;
    }
    const { state, install } = at;
    if (state.kind === "failed")
      return failed(
        why(state.reason),
        state.stage === "download" ? "Couldn't download the update." : undefined,
      );
    const ready = restartCapability(at);
    if (!ready || state.kind !== "verified") {
      if (install.kind === "unavailable-in-this-build" && refusalLine(install.reason))
        return failed(refusalLine(install.reason), "Clawtrate can't install this update.");
      return changed();
    }
    const words = await warning();
    const current = updates.get();
    if (current.pendingTrack || restartCapability(current)?.offerId !== ready.offerId)
      return changed();
    const detail = [
      `Clawtrate closes, installs version ${versionLabel(state.version, at.selectedTrack)} and opens again.`,
      at.asksPassword && "On this Mac an update needs an administrator's password.",
      ready.completesOnQuit && "If that doesn't finish, it may install the next time you quit.",
      words ?? "Clawtrate can't check for unsent words. Restarting may discard them.",
    ]
      .filter(Boolean)
      .join(" ");
    if (!offer("Restart to update?", detail, "Restart to Update")) return;
    const reply = await updates.askRestart(ready.offerId, at.revision, host.question());
    if (reply.outcome === "busy")
      return host.show({ message: "Another update action is in progress." });
    if (reply.outcome !== "accepted") return changed();
    const after = reply.snapshot.state;
    if (after.kind === "handoff-failed")
      return failed(refusalLine(after.reason), "Couldn't install the update.");
    if (after.kind === "handoff-unconfirmed") return host.show({ message: busy(reply.snapshot)! });
  }

  return {
    answered(id: unknown, words: unknown) {
      if (id === request && typeof words === "string") answer?.(words);
    },
    async check() {
      if (active) return;
      active = true;
      try {
        const updates = host.service();
        if (!updates) return failed("Clawtrate's updater hasn't started yet.");
        await run(updates);
      } catch {
        failed("The updater didn't answer.");
      } finally {
        active = false;
      }
    },
  };
}
