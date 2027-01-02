/** Files & Folders in System Settings › Privacy & Security, where macOS lists what an app may read. */
export const FOLDER_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

/** On a Mac: opens that page, for the app's own page alone while it is still there (`caller`). */
export async function openFolderSettings(
  platform: NodeJS.Platform,
  caller: () => boolean,
  open: (url: string) => Promise<void>,
): Promise<void> {
  if (platform === "darwin" && caller()) await open(FOLDER_SETTINGS);
}
