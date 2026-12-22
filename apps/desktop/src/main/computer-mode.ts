import { COMPUTER_USE } from "@clawtrate/engine/computer";
import { MAC_COMPUTER_LINK } from "@clawtrate/engine/mac";
import type { SetupLaunch } from "../setup/sandbox.ts";

/** A development, automated or refused launch cannot receive an engine's invitations. */
export function computerMode(
  platform: NodeJS.Platform,
  packaged: boolean,
  setup: SetupLaunch["kind"],
) {
  if (!COMPUTER_USE || platform !== "darwin" || !packaged || setup !== "production") return null;
  return MAC_COMPUTER_LINK ? "installed" : "local";
}
