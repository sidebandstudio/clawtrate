import { graphemes } from "@clawtrate/agents/text";
import type { AvatarColor } from "@clawtrate/core/avatar";

/** Keep Mac packaging, the desktop host and the standalone engine in sync. */
export const COMPUTER_USE: boolean = true;

// Local processes share the Mac's monotonic clock. A wall-clock adjustment or a
// delayed delivery to the app must never extend a frame's lifetime.
export const FRAME_MS = 1200;
export const macTime = () => Number(process.hrtime.bigint() / 1_000_000n);

/** Rejects with the signal's reason once it aborts. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export type Point = { x: number; y: number };

/** A Mac host accepts only these operations on its own primary display. */
export type ComputerAction =
  | { action: "check" }
  | { action: "settings"; permission: "accessibility" | "recording" }
  /** After `person`: asks again whether the person has stopped. Nothing is sent. */
  | { action: "quiet" }
  | { action: "screenshot" }
  | { action: "key"; key: string; modifiers: string[] }
  | { action: "type"; text: string }
  | ({ action: "click" | "double_click" | "right_click" | "move" } & Point)
  | ({ action: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number } & Point)
  | ({ action: "drag"; to: Point } & Point);

/** Text as a reader counts it. Return is pressed for each half of a CRLF, so it counts as two. */
export const characters = (text: string) =>
  graphemes(text).flatMap((each) => (each === "\r\n" ? ["\r", "\n"] : [each]));

/** How much of a text went in before typing stopped part-way. */
export type Typed = {
  /** Whole characters known to be in: 0 when something was sent and none is known to be. */
  count: number;
  /** It stopped while more was being typed, so a few characters after these may be in too. */
  unsure?: true | undefined;
};

export type ComputerResult = { typed?: Typed | undefined } & ComputerStatus;
type ComputerStatus =
  | { status: "ready" | "sent" | "confirmed" }
  | { status: "capture-failed" | "confirmation" | "dialog" }
  /** The input would have landed in Clawtrate, so it wasn't sent. The session stays open. */
  | { status: "own-window" }
  /** The app there isn't in front, so it wasn't sent. */
  | { status: "behind" }
  /** System Settings didn't say in time whether it asks the person something, so it wasn't sent. */
  | { status: "slow" }
  /** It was sent, but the host could not verify where it landed. */
  | { status: "elsewhere" }
  /**
   * The person uses the keyboard or mouse, or did since the last picture, so it wasn't sent. `quiet`
   * answers this until they have stopped for 15 seconds. Then `stale`: the bot has to look again. Or
   * `ready`, when only a screen sharing session held it and the last picture is newer.
   */
  | { status: "person" }
  | { status: "picture"; png: string; width: number; height: number }
  | { status: "locked" | "display" | "accessibility" | "recording" | "failed" | "stale" }
  /** Clawtrate is on this Mac more than once, or only outside Applications: none is used. */
  | { status: "copies" }
  | { status: "outside" }
  /** Clawtrate isn't on this Mac, and its engine installs nothing (`mac/packaged.ts`). */
  | { status: "absent" }
  /** Clawtrate on this Mac is from before bots could use a Mac through it. */
  | { status: "old" }
  /** Clawtrate on this Mac never answered: macOS may still be asking whether to open it. */
  | { status: "unopened" };

/** A preview never becomes an agent's screenshot. */
export type ComputerPreview =
  | { status: "frame"; jpeg: string }
  | { status: "locked" | "display" | "recording" | "failed" };

/** Ending a run discards its picture and stops its driver. */
export interface ComputerSession {
  perform(action: ComputerAction, signal: AbortSignal, until?: number): Promise<ComputerResult>;
  close(): void;
}

/** Sent only to the Mac hosting this session. The Stop action belongs to that session alone. */
export type ComputerActivity =
  /** `waiting`: while the person uses the Mac. */
  (
    | { kind: "bot"; name: string; waiting?: true | undefined }
    | { kind: "watching" | "controlling"; name: string | undefined }
  ) & { stop(): void };

export interface ComputerHost extends ComputerSession {
  /** Standalone Mac only. Inspection neither launches an app nor asks for a Mac grant. */
  installation?: {
    inspect(
      signal: AbortSignal,
    ): Promise<
      | "ready"
      | "missing"
      | "absent"
      | "old"
      | "copies"
      | "outside"
      | "locked"
      | "display"
      | "failed"
    >;
    install?(signal: AbortSignal): Promise<void>;
  };
  /**
   * The colour of the bot that takes the Mac, for its pointer there, said before its first action.
   * Undefined when the bot has none to show. An added Mac's app isn't told.
   */
  cursor?(colour: AvatarColor | undefined): void;
  /** A windowless host can stop use at the Mac, even between pictures. */
  activity?(current: ComputerActivity | null): void;
  /** One status-only capture after the person grants Screen Recording. */
  prepareCapture?(signal: AbortSignal): Promise<{
    status: "ready" | "capture-failed" | "locked" | "display" | "accessibility" | "recording";
  }>;
  preview?(full: boolean): Promise<ComputerPreview>;
  /** The standalone Mac gives a paired viewer its own driver, separate from any bot's turn. */
  controller?(): ComputerSession;
  /** A standalone viewer can outlive any one bot driver. */
  closePreview?(): void;
}

/** Keep a service session limited to the bot, even if a peer asks for a viewer. */
export function botComputer(host: ComputerHost): ComputerHost {
  return {
    perform: host.perform,
    close: host.close,
    ...(host.activity && { activity: host.activity }),
    ...(host.prepareCapture && { prepareCapture: host.prepareCapture }),
  };
}

/** Both a viewer and a bot can start a session. Neither may treat a failed check as absence. */
export async function inspectInstallation(
  installation: NonNullable<ComputerHost["installation"]>,
  signal: AbortSignal,
) {
  try {
    if (!signal.aborted) return await installation.inspect(signal);
  } catch {
    // The installer may include local paths in an error.
  }
  return "failed" as const;
}
