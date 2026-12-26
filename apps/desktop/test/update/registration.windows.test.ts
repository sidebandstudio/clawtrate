import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PRIVATE_DIRECTORIES_TIMEOUT_MS,
  runUpdatePowerShell,
} from "../../src/main/private-update-directory.ts";
import { WINDOWS_REGISTRATION_SCRIPT } from "../../src/main/update/build-info.ts";

describe.runIf(process.platform === "win32")("Windows installation scope", () => {
  it("#5946: the complete read-only registration check recognizes an unused machine key", async () => {
    const { stdout } = await runUpdatePowerShell(
      WINDOWS_REGISTRATION_SCRIPT,
      { CLAWTRATE_UPDATE_KEY: `Software\\${randomUUID()}` },
      PRIVATE_DIRECTORIES_TIMEOUT_MS,
    );
    expect(stdout.trim()).toBe("absent");
  }, 65_000);
});
