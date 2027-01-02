// Where the app draws its own title row: on Windows and Linux the system shows no title bar or menu
// bar, only its window buttons over one end of the app's row (main/window-frame.ts), and the
// window's menu opens from the brand, F10 or Alt (window-keys.ts). The main process, the page and
// the fixture ask this one check.

/** Whether a window on `platform` has the app's own title row in place of the system's. */
export function drawsOwnTitleRow(platform: string): boolean {
  return platform === "win32" || platform === "linux";
}

/** The page's root attribute that says so, for the stylesheets (packages/ui titlebar.css). */
export const OWN_TITLE_ROW = "data-own-title-row";
