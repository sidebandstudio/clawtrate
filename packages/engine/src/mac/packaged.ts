import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMPUTER_USE, type ComputerHost } from "../computer.ts";
import { startDriver } from "./driver.ts";
import { macComputer } from "./host.ts";
import { macPipe, screenPreview } from "./preview.ts";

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

  const probe = macPipe(helper, "check");
  const preview = screenPreview(helper);
  const host = macComputer(
    async () => {
      const result = await probe.read("?");
      // Reopen after a missed grant. The old process can cache an earlier denial.
      if (result !== "ready") probe.close();
      switch (result) {
        case "ready":
        case "accessibility":
        case "recording":
        case "locked":
        case "display":
          return result;
        default:
          return "failed";
      }
    },
    (signal) => startDriver(driver, signal, { helper }),
    async (permission) => {
      await probe.read(permission === "recording" ? "r" : "a");
      probe.close();
    },
  );
  return {
    computerHost: {
      perform: host.perform,
      preview: preview.read,
      close() {
        probe.close();
        preview.close();
        host.close();
      },
    },
  };
}
