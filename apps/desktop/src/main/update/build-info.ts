// Feed addresses, the release date and the commit are compiled into the main bundle.
import { DesktopUpdateService, type UpdateServiceOptions } from "./service.ts";

import { UPDATE_KEYS } from "@clawtrate/engine/update-keys";
import { macInstaller } from "../mac-install.ts";
import { runUpdatePowerShell } from "../private-update-directory.ts";
import { windowsInstaller } from "../windows-install.ts";
import type { UpdateInstaller } from "./install.ts";
import type { UpdateInstallRefusal } from "@clawtrate/core";

declare const __CLAWTRATE_SIGNED_MAC__: boolean | undefined;
declare const __CLAWTRATE_SIGNED_WINDOWS__: boolean | undefined;

// Any machine registration takes precedence over a per-user one, even in another folder.
// Check the same key and view as windows-install.ts, which checks again just before launch.
export const WINDOWS_INSTALL_KEY = "Software\\ccda9b3a-da36-5fc3-9c37-0011d2510f25";
export const WINDOWS_REGISTRATION = `
function Get-MachineRegistration($root, $name) {
  $key=$root.OpenSubKey($name)
  if ($null -eq $key) { return 'absent' }
  try {
    if ($null -ne $key.GetValue('InstallLocation',$null,'DoNotExpandEnvironmentNames')) { return 'all' }
    return 'absent'
  } finally { $key.Dispose() }
}
`;

async function machineRegistration() {
  const script = `
$ErrorActionPreference='Stop'
${WINDOWS_REGISTRATION}
$machine=[Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64')
Get-MachineRegistration $machine $env:CLAWTRATE_UPDATE_KEY
`;
  try {
    const { stdout } = await runUpdatePowerShell(
      script,
      { CLAWTRATE_UPDATE_KEY: WINDOWS_INSTALL_KEY },
      10_000,
    );
    return stdout.trim();
  } catch {
    return null;
  }
}

async function buildInstaller(
  platform: string,
  arch: string,
  packaged: boolean,
  misplaced?: UpdateInstallRefusal,
): Promise<UpdateInstaller> {
  let unavailable: UpdateInstallRefusal = "no-installer-path";
  if (misplaced) unavailable = misplaced;
  else if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    if (packaged && typeof __CLAWTRATE_SIGNED_MAC__ !== "undefined" && __CLAWTRATE_SIGNED_MAC__)
      return macInstaller(arch);
    unavailable = "build-not-signed";
  } else if (platform === "win32" && arch === "x64") {
    if (!packaged) unavailable = "build-not-signed";
    else {
      const registration =
        BUILD_FEED_ADDRESS || BUILD_NIGHTLY_FEED_ADDRESS ? await machineRegistration() : "absent";
      if (registration === "all") unavailable = "windows-all-users";
      else if (typeof __CLAWTRATE_SIGNED_WINDOWS__ !== "undefined" && __CLAWTRATE_SIGNED_WINDOWS__)
        unavailable = "windows-install-pending-trial";
      // The unsigned beta installs only what a signed Windows feed names. An unreadable
      // registration leaves installation unavailable without claiming this is a shared copy.
      else if (registration === "absent") return windowsInstaller();
    }
  }
  return { unavailable, inspect: async () => unavailable, launch: async () => unavailable };
}

export { isUpdateRequired, UPDATE_REQUIRED_AFTER_MS } from "./engine.ts";

declare const __CLAWTRATE_UPDATE_FEED__: string | null | undefined;
declare const __CLAWTRATE_NIGHTLY_UPDATE_FEED__: string | null | undefined;
export const BUILD_NIGHTLY_FEED_ADDRESS =
  typeof __CLAWTRATE_NIGHTLY_UPDATE_FEED__ === "string" ? __CLAWTRATE_NIGHTLY_UPDATE_FEED__ : null;

declare const __CLAWTRATE_RELEASE_DATE__: string | null | undefined;

export const BUILD_FEED_ADDRESS: string | null =
  typeof __CLAWTRATE_UPDATE_FEED__ === "string" ? __CLAWTRATE_UPDATE_FEED__ : null;

export const BUILD_RELEASE_DATE: string | null =
  typeof __CLAWTRATE_RELEASE_DATE__ === "string" ? __CLAWTRATE_RELEASE_DATE__ : null;

declare const __CLAWTRATE_COMMIT__: string | null | undefined;
/** The commit the build was made from, shown for support. */
export const BUILD_COMMIT: string | null =
  typeof __CLAWTRATE_COMMIT__ === "string" ? __CLAWTRATE_COMMIT__ : null;

/** Only the packager can choose the sources and date used in the running app. */
export async function startDesktopUpdates(
  options: Omit<
    UpdateServiceOptions,
    "feeds" | "releaseDate" | "commit" | "loopbackHttpForTests" | "installer"
  > & {
    /** Why nothing installs where this copy runs from, whatever the build. */
    misplaced?: UpdateInstallRefusal;
  },
) {
  const { version, packaged, platform, arch, downloadDir, store, changed } = options;
  const { quitAfterLaunch, asksPassword } = options;
  return DesktopUpdateService.start({
    version,
    packaged,
    platform,
    arch,
    downloadDir,
    store,
    changed,
    ...(quitAfterLaunch && { quitAfterLaunch }),
    ...(asksPassword && { asksPassword }),
    installer: await buildInstaller(platform, arch, packaged, options.misplaced),
    // Every Windows build takes only a feed signed with the release keys (windows-feed.ts).
    ...(platform === "win32" && { signedFeedKeys: UPDATE_KEYS }),
    feeds: { stable: BUILD_FEED_ADDRESS, nightly: BUILD_NIGHTLY_FEED_ADDRESS },
    releaseDate: BUILD_RELEASE_DATE,
    commit: BUILD_COMMIT,
  });
}
