/** Keep Mac packaging, the desktop host and the standalone engine in sync. */
export const COMPUTER_USE: boolean = true;

// Local processes share the Mac's monotonic clock. A wall-clock adjustment or a
// delayed delivery to the app must never extend a frame's lifetime.
export const FRAME_MS = 1200;
export const macTime = () => Number(process.hrtime.bigint() / 1_000_000n);

export type Point = { x: number; y: number };

/** A Mac host accepts only these operations on its own primary display. */
export type ComputerAction =
  | { action: "check" }
  | { action: "settings"; permission: "accessibility" | "recording" }
  | { action: "screenshot" }
  | { action: "key"; key: string; modifiers: string[] }
  | { action: "type"; text: string }
  | ({ action: "click" | "double_click" | "right_click" | "move" } & Point)
  | ({ action: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number } & Point)
  | ({ action: "drag"; to: Point } & Point);

export type ComputerResult =
  | { status: "ready" | "sent" | "confirmed" }
  | { status: "capture-failed" | "confirmation" | "dialog" }
  | { status: "picture"; png: string; width: number; height: number }
  | { status: "locked" | "display" | "accessibility" | "recording" | "failed" | "stale" };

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
export type ComputerActivity = (
  | { kind: "bot"; name: string }
  | { kind: "watching" | "controlling"; name: string | undefined }
) & { stop(): void };

export interface ComputerHost extends ComputerSession {
  /** Standalone Mac only. Inspection neither launches an app nor asks for a Mac grant. */
  installation?: {
    inspect(signal: AbortSignal): Promise<"ready" | "missing" | "locked" | "display" | "failed">;
    install?(signal: AbortSignal): Promise<void>;
  };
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
