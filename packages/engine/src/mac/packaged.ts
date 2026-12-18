import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMPUTER_USE, type ComputerHost, type ComputerSession } from "../computer.ts";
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

  const preview = screenPreview(helper);
  function session(viewer: boolean): ComputerSession {
    const probe = macPipe(helper, "check");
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
      viewer
        ? undefined
        : async (permission) => {
            await probe.read(permission === "recording" ? "r" : "a");
            probe.close();
          },
      viewer,
    );
    return {
      perform: host.perform,
      close() {
        probe.close();
        host.close();
      },
    };
  }
  const host = session(false);
  return {
    computerHost: {
      controller: () => session(true),
      perform: host.perform,
      preview: preview.read,
      closePreview: preview.close,
      close: host.close,
    },
  };
}
