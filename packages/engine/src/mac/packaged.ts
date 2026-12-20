import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMPUTER_USE, type ComputerHost } from "../computer.ts";
import { startDriver } from "./driver.ts";
import { checkedComputer } from "./installed.ts";

function executable(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  return entry?.isFile() && (entry.mode & 0o111) !== 0;
}

/** Only the packaged serve command. No PATH lookup, user setting or client-supplied location. */
export function packagedMac(
  platform: NodeJS.Platform,
  node: string,
  script: string,
): { computerHost?: ComputerHost } {
  const lib = dirname(script);
  if (
    !COMPUTER_USE ||
    platform !== "darwin" ||
    script !== join(lib, "engine.mjs") ||
    node !== join(lib, "node")
  )
    return {};
  const bin = join(lib, "computer.noindex", "Clawtrate.app", "Contents", "MacOS");
  const helper = join(bin, "Clawtrate");
  const driver = join(bin, "cua-driver");
  if (!executable(helper) || !executable(driver)) return {};

  return {
    computerHost: checkedComputer(helper, (signal) => startDriver(driver, signal, { helper })),
  };
}
