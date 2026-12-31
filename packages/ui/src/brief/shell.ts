import { createContext } from "react";

/**
 * What the shell gives a brief: opening a routine in Routines, and closing a task no quote needs
 * any more, unless the shell still does.
 */
export type BriefShell = {
  openRoutine: (routine: { id: string; botId: string }) => void;
  closeTask: (key: string) => void;
};
export const BriefShellContext = createContext<BriefShell | null>(null);
