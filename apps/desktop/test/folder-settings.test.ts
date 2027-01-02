import { expect, it } from "vitest";
import { FOLDER_SETTINGS, openFolderSettings } from "../src/main/folder-settings.ts";

it("#9607: the button opens System Settings at Files & Folders, only on a Mac and for the app's own page", async () => {
  const opened: string[] = [];
  const open = async (url: string) => void opened.push(url);
  await openFolderSettings("darwin", () => false, open);
  await openFolderSettings("win32", () => true, open);
  expect(opened).toEqual([]);
  await openFolderSettings("darwin", () => true, open);
  expect(opened).toEqual([FOLDER_SETTINGS]);
  expect(FOLDER_SETTINGS).toBe(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
  );
});
