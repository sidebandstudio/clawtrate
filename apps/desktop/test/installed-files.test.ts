// What the Windows uninstaller takes out of the install folder (#8653): the packaged files, by
// name. e2e-updates/windows-links-install-modes.spec.ts installs, updates and uninstalls for real.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  checkInstalledFiles,
  INSTALLED_FILES,
  installedFiles,
  installedFilesScript,
  writeInstalledFiles,
} from "../packaging/installed-files.ts";

const DESKTOP = join(import.meta.dirname, "..");
const nsh = readFileSync(join(DESKTOP, "packaging/installer.nsh"), "utf8");
const block = (kind: "macro" | "Function", name: string) =>
  new RegExp(
    `^ *!?${kind} ${name.replaceAll(".", "\\.")}\\b[^\\n]*\\n([\\s\\S]*?)^ *(?:!macroend|FunctionEnd)`,
    "m",
  ).exec(nsh)![1]!;

let root = "";
let app = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "clawtrate-installed-files-"));
  app = join(root, "win-unpacked");
  mkdirSync(join(app, "resources", "deep", "er"), { recursive: true });
  mkdirSync(join(app, "locales"));
  for (const file of ["Clawtrate.exe", "resources/app.asar", "resources/deep/er/a (1).txt"])
    writeFileSync(join(app, file), "x");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("#8653: the uninstaller's list names every packaged file, and a folder after those inside it", () => {
  const { files, folders } = installedFiles(app);
  expect(files).toEqual([
    "Clawtrate.exe",
    "resources\\app.asar",
    "resources\\deep\\er\\a (1).txt",
    // electron-builder puts it in the installer's archive only.
    "resources\\elevate.exe",
  ]);
  expect([...folders].sort()).toEqual([
    "locales",
    "resources",
    "resources\\deep",
    "resources\\deep\\er",
  ]);
  const at = (name: string) => folders.indexOf(name);
  expect(at("resources\\deep\\er")).toBeLessThan(at("resources\\deep"));
  expect(at("resources\\deep")).toBeLessThan(at("resources"));
  expect(installedFilesScript(app)).toContain('  !insertmacro ${DO} "resources\\app.asar"\n');
});

it("#8653: a packaged name the uninstaller could read as something else, or a link, stops the build", () => {
  for (const name of ["a$b", "a`b", "a'b", "a{b}"]) {
    writeFileSync(join(app, name), "x");
    expect(() => installedFiles(app), name).toThrow("can't name");
    rmSync(join(app, name));
  }
  symlinkSync(root, join(app, "link"), "junction");
  expect(() => installedFiles(app)).toThrow("neither a file nor a folder");
});

it("#8653: a build stops when the packaged app changed after its uninstaller's list was written", () => {
  const env: NodeJS.ProcessEnv = {};
  writeInstalledFiles(app, env);
  expect(readFileSync(env[INSTALLED_FILES]!, "utf8")).toBe(installedFilesScript(app));
  // electron-builder adds this one at the end, and the list has it already.
  writeFileSync(join(app, "resources/elevate.exe"), "x");
  expect(() => checkInstalledFiles(app)).not.toThrow();
  writeFileSync(join(app, "late.dll"), "x");
  expect(() => checkInstalledFiles(app)).toThrow("other files");
});

it("#8653: the uninstaller removes files by name and folders only when empty, never a folder with its contents", () => {
  const require = createRequire(join(DESKTOP, "package.json"));
  const builder = createRequire(require.resolve("electron-builder"));
  const template = readFileSync(
    join(builder.resolve("app-builder-lib/package.json"), "../templates/nsis/uninstaller.nsh"),
    "utf8",
  );
  // The hook that stands in for the template's removal of the whole folder.
  expect(template).toMatch(
    /!ifmacrodef customRemoveFiles\s+!insertmacro customRemoveFiles\s+!else[\s\S]*?RMDir \/r \$INSTDIR\s+!endif/,
  );
  expect(nsh).not.toMatch(/RMDir \/r/i);
  const remove = block("macro", "customRemoveFiles");
  // Every file is out of the way before one folder goes, and all go back when one is busy.
  expect(remove).toMatch(
    /\$\{if\} \$\{isUpdated\}[\s\S]*CLAWTRATE_FILES CLAWTRATE_MOVE_AWAY[\s\S]*\$\{if\} \$clawtrateBusy != ""[\s\S]*CLAWTRATE_FILES CLAWTRATE_PUT_BACK\s+!insertmacro CLAWTRATE_PUT_BACK "\$\{CLAWTRATE_UNINSTALLER\}"\s+Abort[\s\S]*\$\{else\}\s+!insertmacro CLAWTRATE_FILES CLAWTRATE_DELETE[\s\S]*\$\{endIf\}\s+!insertmacro CLAWTRATE_FOLDERS CLAWTRATE_REMOVE_FOLDER/,
  );
  // A link is neither ours nor a way to something of ours.
  expect(block("Function", "un.clawtrateLook")).toMatch(
    /IntOp \$4 \$3 & 0x400\s+\$\{if\} \$4 <> 0\s+StrCpy \$3 "link"\s+\$\{exitDo\}/,
  );
  expect(block("Function", "un.clawtrateRemoveFolder")).toMatch(
    /\$\{if\} \$1 == "folder"\s+RMDir "\$INSTDIR\\\$0"/,
  );
  for (const name of ["un.clawtrateDelete", "un.clawtrateMoveAway"])
    expect(block("Function", name), name).toMatch(
      /Call un\.clawtrateLook\s+Pop \$1\s+\$\{if\} \$1 == "file"\s+(?:Delete|Rename) /,
    );
  // Without an answer from Windows, an update stops as it does for a file in use.
  expect(block("Function", "un.clawtrateMoveAway")).toMatch(
    /\$\{if\} \$1 == "file"\s+\$\{orIf\} \$1 == "unknown"\s+StrCpy \$clawtrateBusy \$0/,
  );
});

it("#8653: the wizard takes a folder for empty only when Windows says that its listing ended", () => {
  // A listing that fails half-way can't be made on a runner, so this reads the script.
  const look = block("Function", "clawtrateLookInside");
  expect(look).toMatch(
    /FindNextFileW\(p r0, p r2\) i\.r3 \?e'\s+Pop \$1\s+\$\{if\} \$3 = 0\s+StrCpy \$3 "unknown"\s+; No more files\.\s+\$\{if\} \$1 = 18\s+StrCpy \$3 "nothing"\s+\$\{endIf\}\s+\$\{exitDo\}/,
  );
  // Only that answer ends the search for a folder, apart from an install that is replaced.
  expect(block("Function", "clawtrateOwnFolder")).toMatch(
    /Call clawtrateLookInside\s+Pop \$0\s+\$\{if\} \$0 == "nothing"\s+\$\{exitDo\}/,
  );
});
