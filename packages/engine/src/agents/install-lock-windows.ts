// The interpreter's mutex protects the installer. This empty file also covers the engine's
// verification after the interpreter exits. Windows removes it on close, including a crash.
// Checking it never waits for the other engine or starts PowerShell.
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { win32 } from "node:path";
import type { WINDOWS_SOURCES } from "./installers.ts";

type Program = keyof typeof WINDOWS_SOURCES;
const path = (home: string, agent: Program) =>
  win32.join(home, ".clawtrate-" + agent + ".installing");

export function windowsInstallHeld(home: string, agent: Program): boolean {
  try {
    return lstatSync(path(home, agent), { throwIfNoEntry: false }) !== undefined;
  } catch {
    // A file pending deletion may still be open in the interpreter.
    return true;
  }
}

export function holdWindowsInstall(home: string, agent: Program) {
  // libuv exposes this Windows flag only on Windows.
  if (!("UV_FS_O_TEMPORARY" in constants) || typeof constants.UV_FS_O_TEMPORARY !== "number")
    throw Error("cannot hold a Windows install");
  const file = path(home, agent);
  const fd = openSync(
    file,
    constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.UV_FS_O_TEMPORARY,
  );
  return { file, release: () => closeSync(fd) };
}
