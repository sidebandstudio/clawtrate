// The gateway's own computer on the iPhone's task page (apps/mobile/src/components/TaskComputer.tsx),
// which draws it only off an engine. Nothing here writes it: an engine never sets it.

import type { DesktopPane } from "./desktop.ts";

/** Viewers with a pane at once. */
export const MAX_COMPUTER_PANES = 8;

export type ComputerPane = {
  key: string;
  /** The gateway's own computer (`desktop.ts`): its row and this viewer's observer of it. */
  desktop: DesktopPane;
};

export type ComputerState = {
  /** Whether the hello lists the gateway's own desktop (`desktop.observe`); null before a hello. */
  desktop: boolean | null;
  /** Each viewer's pane, by viewer id; a viewer's snapshot carries only its own. */
  panes: Record<string, ComputerPane>;
};

export const initialComputerState: ComputerState = { desktop: null, panes: {} };
