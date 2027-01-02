import {
  downloadBlocked,
  handoffLocked,
  misplacedLines,
  proxyLine,
  refusalLine,
  restartCapability,
  UPDATE_TRACK_NAMES,
  versionLabel,
  type DesktopUpdateFailure,
  type DesktopUpdateReply,
  type DesktopUpdateSnapshot,
} from "@clawtrate/core";
import { updateNeedsRoom } from "@clawtrate/engine/update-words";
import type { MessageBoxOptions } from "electron";
import type { DesktopUpdateService } from "./update/service.ts";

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
      return "Clawtrate couldn't reach the update source.";
    case "http-status":
      return "The update source answered with an error.";
    case "write-failed":
      return "Clawtrate couldn't save the update on this Mac.";
    case "artifact-changed":
    case "size-mismatch":
    case "hash-mismatch":
      return "The downloaded file doesn't match the update source.";
    default:
      return (
        proxyLine(reason, "Mac", false).trim() ||
        "Clawtrate couldn't verify the information from the update source."
      );
  }
}

/** The application menu stays available even when no window can take a shortcut. */
export function menuUpdates(host: {
  service(): Updates | null;
  signal(): AbortSignal;
  inFront(): boolean;
  show(options: MessageBoxOptions): Promise<number>;
  open(url: string): void;
  question(): Parameters<Updates["askRestart"]>[2];
  send(id: number): boolean | "closed";
}) {
  let active: AbortSignal | undefined;
  let showing = false;
  let downloading = false;
  let request = 0;
  let answer: ((warning: string | null) => void) | undefined;

  // Only the page knows its outboxes, attachments and edits. A missing answer is not an empty one.
  async function warning() {
    const id = ++request;
    const pending = Promise.withResolvers<string | null>();
    answer = pending.resolve;
    const timer = setTimeout(() => pending.resolve(null), 1000);
    try {
      const sent = host.send(id);
      if (sent === "closed") return "";
      return sent ? await pending.promise : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      answer = undefined;
    }
  }

  async function show(options: MessageBoxOptions) {
    const signal = active;
    if (showing || !signal || signal.aborted) return false;
    showing = true;
    try {
      const choice = await host.show({ ...options, signal });
      return !signal.aborted && choice === 0;
    } catch {
      // The window can close while a sheet is attached.
      return false;
    } finally {
      showing = false;
    }
  }

  const offer = (message: string, detail: string, action: string) =>
    show({ message, detail, buttons: [action, "Later"], defaultId: 1, cancelId: 1 });

  async function failed(detail: string, message = "Couldn't check for updates.") {
    if (await offer(message, detail, "Open Website")) host.open("https://clawtrate.dev/");
  }

  const changed = (outcome?: string) =>
    show({
      message:
        outcome === "busy"
          ? "Another update action is in progress."
          : "The update changed. Check again.",
    });

  function busy({ state, pendingTrack }: DesktopUpdateSnapshot) {
    if (pendingTrack) return "Clawtrate is changing the update track.";
    if (state.kind === "checking") return "Clawtrate is already checking for updates.";
    if (state.kind === "downloading") {
      const progress =
        state.expected > 0
          ? ` (${Math.min(100, Math.floor((100 * state.received) / state.expected))}%)`
          : "";
      return `Clawtrate ${state.version} is downloading${progress}.`;
    }
    if (state.kind === "handoff-unconfirmed")
      return "macOS may still install the update when Clawtrate quits.";
    if (state.kind === "handed-to-system")
      return "Clawtrate handed the update to the macOS updater. It may install when you quit.";
    if (handoffLocked(state)) return "Clawtrate is preparing to restart.";
  }

  async function run(updates: Updates, signal: AbortSignal) {
    let downloadStart: number | undefined;
    // A later menu press can offer the saved download whenever the person comes back.
    const away = () =>
      downloadStart !== undefined && (!host.inFront() || Date.now() - downloadStart > 60_000);
    let at = updates.get();
    const move = misplacedLines(at.install);
    if (move) return show({ message: move.title, detail: move.line });
    const running = busy(at);
    if (running) return show({ message: running });

    // A fresh check discards a verified file. Keep it while it can still be installed.
    if (!restartCapability(at)) {
      const reply = await updates.check(at.selectedTrack, at.revision);
      at = reply.snapshot;
      if (signal.aborted) return;
      if (
        reply.outcome !== "accepted" &&
        !(reply.outcome === "invalid" && at.state.kind === "failed")
      )
        return changed(reply.outcome);
    }
    if (at.state.kind === "nothing-newer" && at.runningVersion) {
      const message =
        at.selectedTrack && at.selectedTrack !== at.runningTrack
          ? `No newer ${UPDATE_TRACK_NAMES[at.selectedTrack]} build was offered.`
          : "Clawtrate is up to date.";
      return show({
        message,
        detail: `Clawtrate ${versionLabel(at.runningVersion, at.runningTrack)} is running.`,
      });
    }
    if (at.state.kind === "offered") {
      const { state, install } = at;
      if (install.kind === "unavailable-in-this-build" && downloadBlocked(install))
        return failed(refusalLine(install.reason), "Clawtrate can't install this update.");
      if (
        !(await offer(
          `Clawtrate ${versionLabel(state.version, at.selectedTrack)} is available.`,
          "Download the update now?",
          "Download",
        ))
      )
        return;
      if (signal.aborted) return;
      downloadStart = Date.now();
      downloading = true;
      try {
        const reply = await updates.download(state.offerId);
        if (signal.aborted || away() || showing) return;
        if (reply.outcome !== "accepted") return changed(reply.outcome);
        at = reply.snapshot;
      } catch {
        if (!signal.aborted && !away())
          return failed("The updater didn't answer.", "Couldn't download the update.");
        return;
      } finally {
        downloading = false;
      }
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
    const question = host.question();
    const words = await warning();
    if (signal.aborted || away()) return;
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
    if (!(await offer("Restart to update?", detail, "Restart to Update")) || signal.aborted) return;
    let cancelled = false;
    let reply: DesktopUpdateReply;
    try {
      reply = await updates.askRestart(ready.offerId, at.revision, () => {
        if (signal.aborted) return "cancel";
        const choice = question();
        cancelled = choice === "cancel";
        return choice;
      });
    } catch {
      if (signal.aborted) return;
      return failed("The updater didn't answer.", "Couldn't restart to update.");
    }
    if (signal.aborted || cancelled) return;
    if (reply.outcome !== "accepted") return changed(reply.outcome);
    const after = reply.snapshot.state;
    // The download stays. Pressing again looks for the room again.
    const room = restartCapability(reply.snapshot)?.needsRoom;
    if (room)
      return show({
        message: "Couldn't restart to update.",
        detail: updateNeedsRoom(
          room,
          at.runningVersion ? versionLabel(at.runningVersion, at.runningTrack) : "this version",
        ),
      });
    if (after.kind === "verified")
      return failed("The bots on this Mac didn't answer.", "Couldn't restart to update.");
    if (after.kind === "handoff-failed")
      return failed(refusalLine(after.reason), "Couldn't install the update.");
    if (after.kind === "handoff-unconfirmed") return show({ message: busy(reply.snapshot)! });
  }

  return {
    answered(id: unknown, words: unknown) {
      if (id === request && typeof words === "string") answer?.(words);
    },
    async check() {
      if (showing) return;
      // One that a quit ended holds nothing: the person can have cancelled that quit.
      if (active && !active.aborted) {
        if (downloading) {
          const at = host.service()?.get();
          if (at?.state.kind === "downloading") await show({ message: busy(at)! });
        }
        return;
      }
      const signal = host.signal();
      if (signal.aborted) return;
      active = signal;
      try {
        const updates = host.service();
        if (!updates) await failed("Clawtrate's updater hasn't started yet.");
        else await run(updates, signal);
      } catch {
        if (!signal.aborted) await failed("The updater didn't answer.");
      } finally {
        if (active === signal) active = undefined;
      }
    },
  };
}
