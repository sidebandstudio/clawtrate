import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { macGoogle } from "../src/connections/mac.ts";

/**
 * What a signed module carrying `config` gives the engine in `home`, on any system: a stand-in is
 * loaded in the module's place, and its keychain refuses every call.
 */
export function googleFrom(config: string, home: string) {
  const file = join(tempDir("google-module-"), "connections.node");
  writeFileSync(file, "stand-in");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const load = vi.spyOn(process, "dlopen").mockImplementation((module) => {
    const item = () => {
      throw new Error("A check never opens a keychain.");
    };
    (module as { exports: object }).exports = { config, item };
  });
  try {
    return macGoogle(file, home);
  } finally {
    load.mockRestore();
    Object.defineProperty(process, "platform", platform);
  }
}

/** A build with no client of its own that carries an early one for Calendar. */
export const EARLY_BUILD = JSON.stringify({
  clientId: "",
  groups: [],
  early: { clientId: "early-client", clientSecret: "made-up-early", groups: ["calendar"] },
});
