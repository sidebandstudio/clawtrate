// What stands on the screen while Clawtrate moves to Applications at its first start (#5730): no
// window of its own is open then. One line, where the question stood.
import type { BrowserWindow } from "electron";
import { showSmallWindow, smallWindowOptions, smallWindowPage } from "./small-window.ts";

export const MOVING_LINE = "Moving Clawtrate to Applications…";

export const movingOptions = (dark: boolean) => smallWindowOptions(MOVING_LINE, dark);

/** The page, with `icon`, a PNG, in it. */
export const movingPage = (icon: Buffer): string => smallWindowPage(icon, MOVING_LINE);

/** Shows it in `win`, made with `movingOptions`, and gives what takes it away. */
export const showMoving = (win: BrowserWindow, icon: string, ending: () => boolean): (() => void) =>
  showSmallWindow(win, movingPage, icon, ending).away;
