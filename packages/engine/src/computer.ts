/** Keep Mac packaging, the desktop host and the standalone engine in sync. */
export const COMPUTER_USE: boolean = true;

export type Point = { x: number; y: number };

/** The app accepts only these operations on its own primary display. */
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
  | { status: "picture"; png: string; width: number; height: number }
  | { status: "locked" | "display" | "accessibility" | "recording" | "failed" | "stale" };

/** Only the owner can ask for these. A preview never becomes an agent's screenshot. */
export type ComputerPreview =
  | { status: "frame"; jpeg: string }
  | { status: "locked" | "display" | "recording" | "failed" };

/** Owned by the desktop app. Ending a run discards its picture and stops its driver. */
export interface ComputerHost {
  preview?(full: boolean): Promise<ComputerPreview>;
  perform(action: ComputerAction, signal: AbortSignal): Promise<ComputerResult>;
  close(): void;
}
