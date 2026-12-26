// Only linked by the standalone update check. Preserve the host refusal and
// give the test runner the error that preceded the first file request.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  clearUpdateDirectory as clear,
  prepareUpdateDirectory as prepare,
} from "../../src/main/private-update-directory.ts";
import { timePhase } from "./screen-test-phases.ts";
import { timeStep } from "./screen-test-steps.ts";

export function clearUpdateDirectory(root: string) {
  return process.platform === "win32"
    ? timePhase(dirname(root), "cleanup", () => clear(root))
    : clear(root);
}

export async function prepareUpdateDirectory(root: string, offerId: string) {
  try {
    await timeStep(
      dirname(root),
      "folders",
      () => prepare(root, offerId),
      () => "made",
    );
  } catch (error) {
    if (error instanceof Error) {
      const detail = JSON.stringify({
        message: error.message.split("\n")[0],
        code: "code" in error ? error.code : undefined,
        signal: "signal" in error ? error.signal : undefined,
        killed: "killed" in error ? error.killed : undefined,
        stdout: "stdout" in error ? String(error.stdout).slice(0, 1024) : undefined,
        stderr: "stderr" in error ? String(error.stderr).slice(0, 1024) : undefined,
      });
      writeFileSync(join(dirname(root), "folder-error.txt"), detail);
    }
    throw error;
  }
}
