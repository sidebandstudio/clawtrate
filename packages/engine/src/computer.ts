/** Keep Mac packaging, the desktop host and the standalone engine in sync. */
export const COMPUTER_USE: boolean = true;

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
  perform(action: ComputerAction, signal: AbortSignal): Promise<ComputerResult>;
  close(): void;
}

/** Sent only to the Mac hosting this session. The Stop action belongs to that session alone. */
export type ComputerActivity = (
  | { kind: "bot"; name: string }
  | { kind: "watching" | "controlling"; name: string | undefined }
) & { stop(): void };

export interface ComputerHost extends ComputerSession {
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
