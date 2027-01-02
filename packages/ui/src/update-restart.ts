import {
  endsWithEngine,
  restartCapability,
  waitingRecording,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
  type OutgoingMessage,
  type UpdateInspectionFailure,
} from "@clawtrate/core";
import { updateNeedsRoom } from "@clawtrate/engine/update-words";
import { hereOf, machineName } from "./format.ts";
import { versionLabel } from "./version-label.ts";

export {
  downloadBlocked,
  handoffLocked,
  LINUX_INSTALL_STEPS,
  misplacedLines,
  refusalLine,
  restartCapability,
  WINDOWS_INSTALL_STEPS,
} from "@clawtrate/core";

/** The same where the update didn't fit: the installer takes that room however it is started. */
export const WINDOWS_NO_ROOM_STEPS =
  "The update didn't fit on the disk. Free up space first, then download the new installer, quit Clawtrate and run it.";

/**
 * While a restart updates Clawtrate on Windows, null anywhere else. The program is missing for a
 * while there, and Windows can offer to delete the shortcut that is pressed meanwhile (#8838).
 */
export const opensItselfLine = (platform: string | undefined): string | null =>
  platform === "win32"
    ? "Don't open Clawtrate yourself while the update installs. It opens by itself."
    : null;

/** The recorded reason an inspection failed, when the snapshot carries one. */
export function inspectionFailure(s: DesktopUpdateSnapshot): UpdateInspectionFailure | null {
  return (s.install.kind === "unavailable-in-this-build" && s.install.failure) || null;
}

const helperAnswers: Record<NonNullable<UpdateInspectionFailure["output"]>, string> = {
  empty: "it gave no answer",
  "no-line-ending": "its answer was cut off",
  "too-long": "its answer was too long",
  unrecognized: "it gave an answer Clawtrate doesn't know",
  reported: "it couldn't read a signature",
  complete: "it answered but didn't finish cleanly",
};

/** One plain sentence: where the inspection stopped and how. */
export function inspectionFailureLine(f: UpdateInspectionFailure): string {
  const code = f.errorCode ? ` (${f.errorCode})` : "";
  if (f.stage === "hold-archive")
    return `It stopped while keeping a private copy of the download${code}.`;
  if (f.stage === "start-helper") return `The update checker didn't start${code}.`;
  const what = f.stage === "running-signature" ? "this app's signature" : "the downloaded app";
  const how = f.signal
    ? `macOS stopped it with ${f.signal}`
    : f.exitCode !== null && f.exitCode !== 0
      ? `it exited with code ${f.exitCode}`
      : f.output
        ? helperAnswers[f.output]
        : `it was stopped${code}`;
  return `The update checker stopped while checking ${what}: ${how}.`;
}

/** A copy the check made and couldn't remove, in plain words, or null. */
export function cleanupLine(s: DesktopUpdateSnapshot): string | null {
  const cleanup = s.install.cleanup;
  if (!cleanup) return null;
  const copy =
    cleanup.copy === "checked-copy"
      ? "the copy of the app it checked"
      : "its private copy of the download";
  return `Clawtrate couldn't remove ${copy} (${cleanup.errorCode}). It tries again at the next start or check.`;
}

/** The full record, for "Copy details": codes and counts only. */
export function inspectionFailureDetails(
  f: UpdateInspectionFailure,
  runningVersion: string | null,
): string {
  return [
    "Clawtrate update inspection failed",
    `Version: ${runningVersion ?? "unknown"}`,
    `System: ${f.system}`,
    `Stage: ${f.stage}`,
    `Exit code: ${f.exitCode ?? "none"}`,
    `Signal: ${f.signal ?? "none"}`,
    `Output: ${f.output ?? "none"}`,
    `Helper step: ${f.helperStep ?? "none"}`,
    `Error code: ${f.errorCode ?? "none"}`,
    `Duration: ${f.durationMs} ms`,
  ].join("\n");
}

/** Why a downloaded update waits, while it needs room this computer doesn't have; else null. */
export function needsRoomLine(s: DesktopUpdateSnapshot): string | null {
  const room = restartCapability(s)?.needsRoom;
  if (!room) return null;
  const stays = s.runningVersion ? versionLabel(s.runningVersion, s.runningTrack) : "this version";
  return updateNeedsRoom(room, stays);
}

/** Whether the app that handed the update off finished quitting, when it recorded that. */
function quitLine(attempt: NonNullable<DesktopUpdateSnapshot["lastAttempt"]>) {
  if (attempt.quit === "not-finished") return " No finished quit was recorded for this update.";
  if (attempt.quit === "not-read")
    return " Clawtrate couldn't read whether the app finished quitting for the update.";
  if (attempt.quit !== "finished") return "";
  if (attempt.quitMs === undefined) return " The app finished quitting.";
  return ` The app quit for the update after ${Math.max(1, Math.round(attempt.quitMs / 1000))} s.`;
}

export function attemptLine(
  attempt: DesktopUpdateSnapshot["lastAttempt"],
  runningTrack: DesktopUpdateSnapshot["runningTrack"],
  /** Nothing is offered yet, so the next step is a check. */
  unchecked = true,
) {
  if (!attempt) return null;
  if (attempt.running) {
    // Each version on its own track (F-561): the running build's, and the attempt's for
    // the build it was updating to. A Stable build that tried a Beta one stays Stable.
    const running = versionLabel(attempt.running, runningTrack);
    const target = versionLabel(attempt.target, attempt.track);
    if (attempt.kind === "target-running") return `Clawtrate ${running} is running.`;
    if (attempt.kind === "old-version-running")
      return `Clawtrate ${running} is running, not ${target}.${quitLine(attempt)}${unchecked ? " Check for updates to try again." : ""}`;
    return `Clawtrate ${running} is running. Clawtrate couldn't confirm that it restarted into ${target}.${quitLine(attempt)}`;
  }
  return `Clawtrate couldn't confirm that it restarted into ${versionLabel(attempt.target, attempt.track)}.`;
}

type Outboxes = Pick<ClawtrateState, "transcripts" | "tasksByBot" | "bots">;
/** What `message` waits for is over: it ended, or its engine has it, which a restart takes nothing from. */
const isOver = (message: OutgoingMessage, engine: boolean) =>
  ["cancelled", "failed", "handled"].includes(message.status) ||
  (engine && (message.onItsWay !== true || message.unanswered === true));

/**
 * What a restart does to the messages on their way, in every task's outbox, and to what lives only
 * in this window (`here`): files, passages from Ask about this and a waiting recording. `isKept`: this
 * device keeps the message of that id, so the next start asks for it (`kept-sends.ts`).
 */
export function restartWaitingMessages(
  state: Outboxes & Partial<Pick<ClawtrateState, "connection" | "botHomes">>,
  here: { files: number; passages: number; pages?: number; recording?: string | null } = {
    files: 0,
    passages: 0,
  },
  isKept: (id: string) => boolean = () => false,
) {
  const engine = state.connection?.engine === true;
  const count = { keptUnsent: 0, keptSent: 0, unsent: 0, sent: 0 };
  let recipient: string | null | undefined;
  for (const [key, transcript] of Object.entries(state.transcripts)) {
    const pending = transcript.outbox.filter((message) => !isOver(message, engine));
    if (!pending.length) continue;
    const bot = state.bots.find((bot) => state.tasksByBot[bot.id]?.some((t) => t.key === key));
    if (recipient === undefined) recipient = bot?.name ?? null;
    else if (bot?.name !== recipient) recipient = null;
    for (const message of pending) {
      // The engine client leaves leftAt null even while awaiting a receipt. Only a row
      // queued behind an earlier send is known to be waiting on this device.
      const unsent = engine
        ? message.status === "queued" && !message.carried
        : !message.carried &&
          (["held", "queued", "not-sent", "awaiting-access"].includes(message.status) ||
            (message.status === "sending" && message.leftAt === null));
      if (isKept(message.id)) count[unsent ? "keptUnsent" : "keptSent"]++;
      else count[unsent ? "unsent" : "sent"]++;
    }
  }
  const to = recipient ? " to " + recipient : "";
  const runsOn = engine ? machineName(state.connection!) : "the gateway";
  const runs = state.connection?.bundledEngine ? "" : ` Runs on ${runsOn} keep going.`;
  const warnings: string[] = [];
  const { keptUnsent, keptSent, unsent, sent } = count;
  if (keptUnsent)
    warnings.push(
      keptUnsent === 1
        ? `1 message${to} hasn't been sent yet. If it doesn't go out before the restart, it's back in its message box afterwards.`
        : `${keptUnsent} messages${to} haven't been sent yet. The ones that don't go out before the restart are back in their message boxes afterwards.`,
    );
  if (keptSent)
    warnings.push(
      keptSent === 1
        ? `1 message${to} isn't confirmed yet. After the restart, Clawtrate checks whether it arrived.`
        : `${keptSent} messages${to} aren't confirmed yet. After the restart, Clawtrate checks whether they arrived.`,
    );
  if (unsent)
    warnings.push(
      unsent === 1
        ? `1 message${to} hasn't been sent yet. Restarting discards it: it isn't kept as a draft.${runs}`
        : `${unsent} messages${to} haven't been sent yet. Restarting discards them: they aren't kept as drafts.${runs}`,
    );
  if (sent && engine)
    warnings.push(
      sent === 1
        ? `1 message${to} isn't confirmed yet. This device hasn't kept a copy. Check the chat before sending it again.`
        : `${sent} messages${to} aren't confirmed yet. This device hasn't kept copies. Check your chats before sending them again.`,
    );
  else if (sent)
    warnings.push(
      sent === 1
        ? `1 message${to} was sent to ${runsOn} and isn't confirmed yet. Restarting stops following it. The gateway may still have it.`
        : `${sent} messages${to} were sent to ${runsOn} and aren't confirmed yet. Restarting stops following them. The gateway may still have them.`,
    );
  if (here.pages) {
    const edits = here.pages === 1 ? "changes on 1 page" : `changes on ${here.pages} pages`;
    const files = here.files === 1 ? "1 unsent attachment" : `${here.files} unsent attachments`;
    warnings.push(`Restarting discards ${here.files ? `${files} and ` : ""}${edits}.`);
  } else if (here.files)
    warnings.push(
      here.files === 1
        ? "1 file added to a message hasn't been sent yet. Restarting discards it."
        : `${here.files} files added to messages haven't been sent yet. Restarting discards them.`,
    );
  if (here.passages)
    warnings.push(
      here.passages === 1
        ? "1 passage chosen with Ask about this hasn't been sent yet. Restarting discards it."
        : `${here.passages} passages chosen with Ask about this haven't been sent yet. Restarting discards them.`,
    );
  if (here.recording)
    warnings.push(`${waitingRecording(here.recording, state)} Restart and lose it?`);
  return warnings.join(" ");
}

/** The chat with a message still on its way to the engine, which holds an update back; or null. */
export function chatStillSending(
  state: Outboxes & Pick<ClawtrateState, "connection">,
): { botId: string; key: string } | null {
  if (!state.connection.engine) return null;
  for (const [key, { outbox }] of Object.entries(state.transcripts)) {
    if (outbox.every((message) => isOver(message, true))) continue;
    const bot = state.bots.find(({ id }) => state.tasksByBot[id]?.some((task) => task.key === key));
    if (bot) return { botId: bot.id, key };
  }
  return null;
}

/** What says where the bots the app shows run: their homes, and the connection to their engine. */
type BotsShown = Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> &
  Partial<Pick<ClawtrateState, "botHomes">>;

/**
 * The bots the app shows that run on this computer's engine, with this computer's name as
 * Settings › Computers gives it; null when none do. That engine runs inside the app, so
 * restarting to update stops it. With more than one home, it is the one kept as here. With one,
 * it is the engine the app itself started; bots on a gateway or another computer go on.
 */
function botsHere(state: BotsShown) {
  if (state.botHomes) {
    const home = state.botHomes.find((each) => each.kind === "here");
    return home?.bots.length ? home : null;
  }
  const { connection } = state;
  if (!connection.engine || !connection.bundledEngine || !state.bots.length) return null;
  return { name: hereOf(connection), bots: state.bots, tasksByBot: state.tasksByBot };
}

/**
 * The line that says the bots go on while Clawtrate restarts. The one place that decides whether
 * it shows, beside Restart and on the restarting screen: only while no bot the app shows runs on
 * this computer's engine, which the restart stops.
 */
export function keepWorkingLine(state: BotsShown): string | null {
  return botsHere(state) ? null : "Your bots keep working while Clawtrate updates.";
}

/**
 * Beside it, the warning: the runs going on this computer's engine, which end when Clawtrate
 * restarts. Null while none is going.
 */
export function restartStopsLine(state: BotsShown): string | null {
  const here = botsHere(state);
  if (!here) return null;
  const runs = here.bots
    .flatMap((bot) => here.tasksByBot[bot.id] ?? [])
    .filter(endsWithEngine).length;
  if (!runs) return null;
  return runs === 1
    ? `1 run on ${here.name} stops when Clawtrate restarts.`
    : `${runs} runs on ${here.name} stop when Clawtrate restarts.`;
}

/** After that warning, where the update also installs with no press (`installsByItself`). */
export const OR_LEAVE_IT =
  "Or leave it. It installs by itself while you're away and no bot is working or waiting for you.";
