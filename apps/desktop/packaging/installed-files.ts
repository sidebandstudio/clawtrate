// The list of what the Windows installer puts in its folder, for the uninstaller compiled into it.
// The uninstaller (installer.nsh) removes these and nothing else, because a person may have chosen
// a folder that holds files of their own (#8653). The list is read from the packaged app itself, so
// it can't fall behind it.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where installer.nsh finds the list. It doesn't compile without it. */
export const INSTALLED_FILES = "CLAWTRATE_INSTALLED_FILES";

/** electron-builder adds it to the installer's archive, and to the packaged app only afterwards. */
const ELEVATE = "resources\\elevate.exe";

/** Letters, digits and marks that NSIS reads as themselves, and no wildcard. */
const PLAIN = /^[\w .+()@-]+$/;

/** The packaged app's files and folders as Windows names them, a folder after those inside it. */
export function installedFiles(app: string): { files: string[]; folders: string[] } {
  const files = new Set([ELEVATE]);
  const folders: string[] = [];
  const walk = (folder: string, name: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = `${name}${entry.name}`;
      if (!PLAIN.test(entry.name)) throw new Error(`The uninstaller can't name ${path}.`);
      if (entry.isDirectory()) {
        walk(join(folder, entry.name), `${path}\\`);
        folders.push(path);
      } else if (entry.isFile()) files.add(path);
      else throw new Error(`${path} is neither a file nor a folder.`);
    }
  };
  walk(app, "");
  if (!folders.includes("resources")) throw new Error(`${app} is not a packaged app.`);
  return { files: [...files].sort(), folders };
}

/** The list as two NSIS macros. Each runs the macro it is given with every name. */
export function installedFilesScript(app: string): string {
  const { files, folders } = installedFiles(app);
  const macro = (name: string, items: string[]) =>
    [
      `!macro ${name} DO`,
      ...items.map((item) => `  !insertmacro \${DO} "${item}"`),
      "!macroend",
      "",
    ].join("\n");
  return macro("CLAWTRATE_FILES", files) + macro("CLAWTRATE_FOLDERS", folders);
}

const listOf = (app: string) => `${app}.installed.nsh`;

/** Writes the list beside the packaged app and tells makensis where, through the environment. */
export function writeInstalledFiles(app: string, env: NodeJS.ProcessEnv = process.env): void {
  writeFileSync(listOf(app), installedFilesScript(app));
  env[INSTALLED_FILES] = listOf(app);
}

/** Refuses an installer whose app changed after its list was written. */
export function checkInstalledFiles(app: string): void {
  if (readFileSync(listOf(app), "utf8") !== installedFilesScript(app))
    throw new Error("The packaged app holds other files than its uninstaller removes.");
}
