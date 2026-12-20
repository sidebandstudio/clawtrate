import { basename, dirname, isAbsolute, join } from "node:path";
import { COMPUTER_USE, type ComputerHost } from "../computer.ts";
import { ENGINE_FEED, ENGINE_TEAM_ID, ENGINE_VERSION, TEAM_ID_PATTERN } from "../version.ts";
import { macConnection } from "./connection.ts";
import { isMacSource, withMacArchive } from "./download.ts";
import { MAC_COMPUTER_LINK } from "./enabled.ts";
import { linkedComputer } from "./linked.ts";

/** Only a selected Mac package can wake the installed app. Inspection and downloads
 * are lazy. A service start cannot trigger a permission prompt or an installation. */
export function packagedMac(
  platform: NodeJS.Platform,
  node: string,
  script: string,
): { computerHost?: ComputerHost } {
  if (!COMPUTER_USE || !MAC_COMPUTER_LINK || platform !== "darwin") return {};
  const lib = dirname(script);
  if (
    !isAbsolute(script) ||
    basename(lib) !== "lib" ||
    script !== join(lib, "engine.mjs") ||
    !ENGINE_TEAM_ID ||
    !TEAM_ID_PATTERN.test(ENGINE_TEAM_ID) ||
    node !== join(lib, "node")
  )
    return {};
  let origin: string;
  try {
    origin = new URL(ENGINE_FEED).origin;
  } catch {
    return {};
  }
  const source = { origin, version: ENGINE_VERSION, arch: process.arch };
  if (!isMacSource(source) || ENGINE_FEED !== origin + "/engine/feed.json") return {};
  const connection = macConnection(lib, ENGINE_TEAM_ID);
  const computerHost = linkedComputer(async (signal) => {
    const status = await connection.inspect(signal);
    return { status: status === "missing" ? "failed" : status };
  }, connection.open);
  computerHost.installation = {
    inspect: connection.inspect,
    install: (signal) => withMacArchive(source, signal, connection.install),
  };
  return { computerHost };
}
