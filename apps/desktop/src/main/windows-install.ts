// Hands a verified Windows installer to Windows. The installer carries no publisher signature: the
// engine took it only because its size and SHA-512 are those a signed Windows feed named
// (update/windows-feed.ts). Here a PowerShell helper opens the file denying writes and deletion,
// checks it is still that same file with those bytes, and starts it while the handle is open.
// Once it runs, Windows keeps its image from being written. The installer waits for the app to
// quit, updates it in place and opens it again. docs/decisions.md, "Updates and release
// signing", has the reasons.
//
// The installer is checked and started as the person using Clawtrate. This protects against a
// changed or partial download and against other accounts on the computer, not against a program
// already running as that person. The installer is per user, so anything able to change the
// update folder or the folders above it could already change the installed app. The handle stays
// open, without delete sharing, until Process.Start has returned.

import type { UpdateInstallRefusal } from "@clawtrate/core";
import { runUpdatePowerShell } from "./private-update-directory.ts";
import type { UpdateInstaller, VerifiedArtifact } from "./update/install.ts";

/**
 * electron-builder's installer: `--updated` keeps the installer copy and the app's data as an
 * update does, `/S` installs over the existing copy without pages, and `--force-run` opens the
 * app once it is in place.
 */
export const WINDOWS_INSTALLER_ARGUMENTS = ["--updated", "/S", "--force-run"] as const;

const launchWindows = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class UpdateLaunch {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME created, accessed, written;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
    uint creation, uint flags, IntPtr template);
  [DllImport("kernel32")] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("kernel32")] static extern uint GetFileType(SafeFileHandle handle);
  public static string Launch(string path, long expected, string identity, string sha512, string args) {
    // Read access, shared for reading only: no one writes, renames or deletes it while open.
    using (var handle = CreateFileW(path, 0x80000000, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero)) {
      Info info;
      if (handle.IsInvalid || GetFileType(handle) != 1 || !GetFileInformationByHandle(handle, out info)
          || (info.attributes & 0x410) != 0 || info.links != 1) return "changed";
      if (info.volume + "." + info.indexHigh + "." + info.indexLow != identity) return "changed";
      using (var file = new FileStream(handle, FileAccess.Read)) {
        if (file.Length != expected) return "changed";
        using (var hash = SHA512.Create()) {
          if (Convert.ToBase64String(hash.ComputeHash(file)) != sha512) return "changed";
        }
        // The shell starts it without this helper's handles, so its output pipe closes now.
        var start = new ProcessStartInfo(path, args);
        start.UseShellExecute = true;
        using (var started = Process.Start(start)) {
          return started == null ? "failed" : "started";
        }
      }
    }
  }
}
'@
[UpdateLaunch]::Launch($env:CLAWTRATE_UPDATE_FILE, [long]$env:CLAWTRATE_UPDATE_SIZE,
  $env:CLAWTRATE_UPDATE_IDENTITY, $env:CLAWTRATE_UPDATE_SHA512, $env:CLAWTRATE_UPDATE_ARGUMENTS)
`;

export type RunScript = (
  script: string,
  values: Record<string, string>,
  timeout: number,
  signal?: AbortSignal,
) => Promise<{ stdout: string }>;

/** The installer for a packaged Windows x64 build. `run` is replaced only by tests. */
export function windowsInstaller(run: RunScript = runUpdatePowerShell): UpdateInstaller {
  const inspect = async (file: VerifiedArtifact): Promise<UpdateInstallRefusal | null> =>
    file.path.toLowerCase().endsWith(".exe") ? null : "no-installer-path";
  return {
    unavailable: null,
    inspect,
    async launch(file, signal) {
      const refused = await inspect(file);
      if (refused) return refused;
      if (signal.aborted) return "installer-failed";
      const { stdout } = await run(
        launchWindows,
        {
          CLAWTRATE_UPDATE_FILE: file.path,
          CLAWTRATE_UPDATE_SIZE: String(file.size),
          CLAWTRATE_UPDATE_IDENTITY: file.identity,
          CLAWTRATE_UPDATE_SHA512: file.sha512,
          CLAWTRATE_UPDATE_ARGUMENTS: WINDOWS_INSTALLER_ARGUMENTS.join(" "),
        },
        120000,
        signal,
      );
      const answer = stdout.trim();
      if (answer === "started") return null;
      return answer === "changed" ? "artifact-changed" : "installer-failed";
    },
  };
}
