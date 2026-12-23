import { basename, dirname, isAbsolute, join } from "node:path";
import { botComputer, COMPUTER_USE, type ComputerHost } from "../computer.ts";
import {
  DEFAULT_FEED,
  ENGINE_FEED,
  ENGINE_TEAM_ID,
  ENGINE_VERSION,
  TEAM_ID_PATTERN,
} from "../version.ts";
import { macConnection } from "./connection.ts";
import { isMacSource } from "./download.ts";
import { MAC_COMPUTER_LINK } from "./enabled.ts";
import { linkedComputer } from "./linked.ts";

/** The signed service can ask the existing app to act for a bot. No installer,
 * viewer or input lease is available on either end of this connection: with no app
 * on this Mac the answer is "absent", for the person to install it, never "missing",
 * which offers to. */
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
  const release = /^\d+\.\d+\.\d+$/.test(ENGINE_VERSION) && ENGINE_FEED === DEFAULT_FEED;
  if (!release) {
    let origin: string;
    try {
      origin = new URL(ENGINE_FEED).origin;
    } catch {
      return {};
    }
    if (
      !isMacSource({ origin, version: ENGINE_VERSION, arch: process.arch }) ||
      ENGINE_FEED !== origin + "/engine/feed.json"
    )
      return {};
  }
  const connection = macConnection(lib, ENGINE_TEAM_ID);
  async function inspect(signal: AbortSignal) {
    const status = await connection.inspect(signal);
    return status === "missing" ? ("absent" as const) : status;
  }
  const computerHost = botComputer(
    linkedComputer(async (signal) => ({ status: await inspect(signal) }), connection.open),
  );
  computerHost.installation = { inspect };
  return { computerHost };
}
