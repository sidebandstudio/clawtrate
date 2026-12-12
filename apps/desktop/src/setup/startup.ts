// What a host starts on, chosen from how setup resolved before anything else
// runs (docs/development/setup.md): its data folder, whether it may reach a
// development gateway, and whether it reopens a saved gateway. A sandboxed or
// refused start never resolves the development gateway, the ordinary data
// folder or a saved connection: a sandbox keeps its data in its own checked
// `app-data`, a refused or automated Windows start in the folder its launch named with
// `--user-data-dir`, or else in a fresh private temporary folder.

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DevGatewayConnection } from "../host/runtime.ts";
import type { SetupLaunch } from "./sandbox.ts";
import type { SetupLookChoice } from "../web-host/setup-look.ts";

export type DesktopStartup = {
  /** The data folder to use instead of the ordinary one, set before the single-instance lock. */
  userData: string | null;
};

export function desktopStartup(
  launch: SetupLaunch,
  options: {
    /** The data folder the launch itself named (`--user-data-dir`), kept when setup is unavailable. */
    launchData: () => string | null;
    /** A fresh private temporary folder, when an isolated launch named none. */
    privateData: () => string;
  },
): DesktopStartup {
  switch (launch.kind) {
    case "sandbox":
      return { userData: launch.sandbox.appData };
    case "refused":
    case "windows":
      return { userData: options.launchData() ?? options.privateData() };
    case "production":
      return { userData: null };
  }
}

/**
 * A fresh private temporary folder for a start that named none, removed once process `pid` has
 * ended, whether it quit or crashed. Nothing in it is read again: the next such start makes its
 * own. Chromium writes its profile (`Local State`, `Preferences`, `Network Persistent State`,
 * `Session Storage`) there until the end of its shutdown, after Node's own `exit`, so the removal
 * waits outside the app in a shell that outlives it and retries briefly if a helper is still
 * closing files.
 */
export function privateDataFolder(pid: number): string {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-refused-"));
  // On Windows there is no /bin/sh; automated Windows starts pass --user-data-dir.
  if (process.platform !== "win32") {
    spawn(
      "/bin/sh",
      [
        "-c",
        'while kill -0 "$1" 2>/dev/null; do sleep 1; done; i=0; while [ -e "$2" ] && [ "$i" -lt 10 ]; do rm -rf -- "$2" 2>/dev/null && break; sleep 0.2; i=$((i + 1)); done',
        "sh",
        `${pid}`,
        dir,
      ],
      { detached: true, stdio: "ignore" },
    )
      // A shell that couldn't start leaves the folder; it never takes the app down with it.
      .on("error", () => {})
      .unref();
  }
  return dir;
}

export type WebStartup = {
  dataDir: string;
  devGateway: DevGatewayConnection | null;
  autoConnectDev: boolean;
  resume: boolean;
};

/** The web host's start, once `--setup-look` is decided: the setup look gets none of the rest. */
export function webStartup(
  setupLook: Exclude<SetupLookChoice, { kind: "refused" }>,
  options: {
    devConnection: () => DevGatewayConnection | null;
    dataDir: () => string;
    autoConnectDev: boolean;
  },
): WebStartup {
  if (setupLook.kind === "sandbox")
    return { dataDir: setupLook.dataDir, devGateway: null, autoConnectDev: false, resume: false };
  const devGateway = options.devConnection();
  return {
    dataDir: options.dataDir(),
    devGateway,
    autoConnectDev: options.autoConnectDev,
    resume: true,
  };
}
