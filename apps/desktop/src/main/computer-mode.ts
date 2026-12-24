import { COMPUTER_USE } from "@clawtrate/engine/computer";
import { MAC_COMPUTER_LINK } from "@clawtrate/engine/mac";
import type { SetupLaunch } from "../setup/sandbox.ts";

/** Only a dedicated Windows trial build may set this. Every other build leaves it unset. */
declare const __CLAWTRATE_WINDOWS_COMPUTER__: boolean | undefined;
const WINDOWS_COMPUTER: boolean =
  typeof __CLAWTRATE_WINDOWS_COMPUTER__ === "boolean" && __CLAWTRATE_WINDOWS_COMPUTER__;

/** A development, automated or refused launch cannot receive an engine's invitations. */
export function computerMode(
  platform: NodeJS.Platform,
  packaged: boolean,
  setup: SetupLaunch["kind"],
) {
  if (!COMPUTER_USE || platform !== "darwin" || !packaged || setup !== "production") return null;
  return MAC_COMPUTER_LINK ? "installed" : "local";
}

/** Whether a bot may use this PC: only in a Windows trial build, its installed app or its isolated
 * test launch. Off everywhere else (docs/decisions.md, "Windows computer use stays off"). */
export function windowsComputer(
  platform: NodeJS.Platform,
  packaged: boolean,
  setup: SetupLaunch["kind"],
): boolean {
  return (
    WINDOWS_COMPUTER &&
    COMPUTER_USE &&
    platform === "win32" &&
    packaged &&
    (setup === "production" || setup === "windows")
  );
}
