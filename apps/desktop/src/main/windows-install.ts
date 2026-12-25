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
// already running as that person. The handle stays open, without delete sharing, until
// Process.Start has returned.
//
// The installer chooses its own destination from its registration (app-builder-lib 26.18.1,
// assistedInstaller.nsh and installer.nsi). Any per-machine registration makes a silent run
// elevate and update that copy, and remove the per-user one beside it. So just before the start,
// the helper requires what it can prove updates the running copy in place: no per-machine
// registration, and a per-user one naming the folder this app runs from. The two must be the same
// folder by volume and file index, and the registration must be spelled so the installer's own
// running-app check, which finds programs inside the registered folder ignoring case
// (packaging/installer.nsh), finds this app. Anything else is refused. That keeps
// the installer per user, so anything able to change the update folder or this registration could
// already change the installed app. Signed builds never get here (update/build-info.ts).

import type { UpdateInstallRefusal } from "@clawtrate/core";
import { win32 } from "node:path";
import { runUpdatePowerShell } from "./private-update-directory.ts";
import type { UpdateInstaller, VerifiedArtifact } from "./update/install.ts";

/**
 * electron-builder's installer: `--updated` keeps the installer copy and the app's data as an
 * update does, `/S` installs over the existing copy without pages, and `--force-run` opens the
 * app once it is in place.
 */
export const WINDOWS_INSTALLER_ARGUMENTS = ["--updated", "/S", "--force-run"] as const;

/**
 * The installer's own registration, under HKLM for every user and HKCU for one. app-builder-lib
 * names it `Software\` plus a UUID v5 of the app id (dev.clawtrate.desktop) in its namespace.
 */
export const INSTALL_KEY = "Software\\ccda9b3a-da36-5fc3-9c37-0011d2510f25";

const launchWindows = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32;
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
  // A volume and file index that name one file, or null. Some file systems report index 0 when
  // they keep none, and ReFS reports all ones when a file's own identifier doesn't fit in 64 bits.
  public static string Identity(uint volume, uint high, uint low) {
    if ((high == 0 && low == 0) || (high == 0xFFFFFFFF && low == 0xFFFFFFFF)) return null;
    return volume + "." + high + "." + low;
  }
  // A folder's identity, following links, or null.
  static string Folder(string path) {
    using (var handle = CreateFileW(path, 0x80, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
      Info info;
      if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info)
          || (info.attributes & 0x10) == 0) return null;
      return Identity(info.volume, info.indexHigh, info.indexLow);
    }
  }
  // The InstallLocation under one hive's key, unexpanded, or null.
  static object Location(RegistryKey root, string key, out RegistryValueKind kind) {
    kind = RegistryValueKind.Unknown;
    using (var found = root.OpenSubKey(key)) {
      if (found == null) return null;
      var value = found.GetValue("InstallLocation", null, RegistryValueOptions.DoNotExpandEnvironmentNames);
      if (value != null) kind = found.GetValueKind("InstallLocation");
      return value;
    }
  }
  // A plain string naming a whole path, from a drive's root or a share, never a relative one.
  static bool Whole(string path, RegistryValueKind kind) {
    if (kind != RegistryValueKind.String || path == null || path.Length < 3) return false;
    if (path[0] == '\\\\' && path[1] == '\\\\') return true;
    return ((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z'))
      && path[1] == ':' && path[2] == '\\\\';
  }
  // Null only when the installer will update the copy in the folder app, in place and for this
  // user alone, given the hives it reads: machine for HKLM and user for HKCU. Otherwise "quoted"
  // when a quote in the registered path is all that stands in the way, else "elsewhere". Anything
  // it can't read counts against it.
  public static string Refusal(RegistryKey machine, RegistryKey user, string key, string app) {
    try {
      RegistryValueKind kind;
      if (Location(machine, key, out kind) != null) return "elsewhere";
      var path = Location(user, key, out kind) as string;
      if (!Whole(path, kind)) return "elsewhere";
      if (!(app.TrimEnd('\\\\') + "\\\\").StartsWith(path.TrimEnd('\\\\') + "\\\\",
          StringComparison.CurrentCultureIgnoreCase)) return "elsewhere";
      var running = Folder(app);
      if (running == null || running != Folder(path)) return "elsewhere";
      // An installer built before packaging/installer.nsh had its own check holds the path in
      // PowerShell's single quotes, which any of these would end, so it wouldn't find this app to
      // close it. Refused while an update may still start one (docs/decisions.md).
      if (path.IndexOfAny(new[] { '\\'', '\\u2018', '\\u2019', '\\u201A', '\\u201B' }) >= 0)
        return "quoted";
      return null;
    } catch {
      return "elsewhere";
    }
  }
  public static string Launch(string path, long expected, string identity, string sha512, string args,
      string key, string app) {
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
        // Last, so the registration is read just before the start. Both hives in the 64-bit view,
        // as the installer reads them after SetRegView 64.
        using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var user = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64)) {
          var refused = Refusal(machine, user, key, app);
          if (refused != null) return refused;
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
  $env:CLAWTRATE_UPDATE_IDENTITY, $env:CLAWTRATE_UPDATE_SHA512, $env:CLAWTRATE_UPDATE_ARGUMENTS,
  $env:CLAWTRATE_UPDATE_KEY, $env:CLAWTRATE_UPDATE_APP)
`;

export type RunScript = (
  script: string,
  values: Record<string, string>,
  timeout: number,
  signal?: AbortSignal,
) => Promise<{ stdout: string }>;

/** The installer for a packaged Windows x64 build. `run` and `app` are replaced only by tests. */
export function windowsInstaller(
  run: RunScript = runUpdatePowerShell,
  app: string = process.execPath,
): UpdateInstaller {
  const inspect = async (file: VerifiedArtifact): Promise<UpdateInstallRefusal | null> =>
    file.path.toLowerCase().endsWith(".exe") ? null : "no-installer-path";
  const installer: UpdateInstaller = {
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
          CLAWTRATE_UPDATE_KEY: INSTALL_KEY,
          CLAWTRATE_UPDATE_APP: win32.dirname(app),
        },
        120000,
        signal,
      );
      const answer = stdout.trim();
      if (answer === "started") return null;
      if (answer === "elsewhere") return "no-installer-path";
      // The running copy's folder can't change, so every later update would be refused the same way.
      if (answer === "quoted") return (installer.unavailable = "windows-folder-quote");
      return answer === "changed" ? "artifact-changed" : "installer-failed";
    },
  };
  return installer;
}
