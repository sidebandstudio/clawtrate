// The Windows installer's handoff, with the PowerShell helper replaced: what it is given and how
// its answer becomes the restart's outcome. The helper itself runs on Windows in the upgrade trial.

import { expect, it, vi } from "vitest";
import type { VerifiedArtifact } from "../../src/main/update/install.ts";
import {
  WINDOWS_INSTALLER_ARGUMENTS,
  windowsInstaller,
  type RunScript,
} from "../../src/main/windows-install.ts";

const file: VerifiedArtifact = {
  offerId: "nightly-1",
  track: "nightly",
  version: "0.3.0",
  path: "C:\\Users\\Example\\AppData\\Roaming\\Clawtrate\\updates\\nightly-1\\Clawtrate-0.3.0-win-x64.exe",
  identity: "1.2.3",
  sha512: "A".repeat(86) + "==",
  size: 1234,
};

function runner(stdout: string) {
  return vi.fn<RunScript>(async () => ({ stdout }));
}

it("#4005: the Windows installer starts the verified file with the update arguments", async () => {
  const run = runner("started\r\n");
  const installer = windowsInstaller(run);
  expect(installer.unavailable).toBeNull();
  expect(installer.completesOnQuit).toBeUndefined();
  expect(await installer.inspect(file)).toBeNull();
  const signal = new AbortController().signal;
  expect(await installer.launch(file, signal, () => {})).toBeNull();
  expect(run).toHaveBeenCalledTimes(1);
  const [script, values, , passed] = run.mock.calls[0]!;
  expect(values).toEqual({
    CLAWTRATE_UPDATE_FILE: file.path,
    CLAWTRATE_UPDATE_SIZE: "1234",
    CLAWTRATE_UPDATE_IDENTITY: "1.2.3",
    CLAWTRATE_UPDATE_SHA512: file.sha512,
    CLAWTRATE_UPDATE_ARGUMENTS: "--updated /S --force-run",
  });
  expect(WINDOWS_INSTALLER_ARGUMENTS).toEqual(["--updated", "/S", "--force-run"]);
  expect(passed).toBe(signal);
  // The helper holds the file shared for reading only while it checks the bytes and starts it.
  expect(script).toContain("CreateFileW(path, 0x80000000, 1,");
  expect(script).toContain("SHA512.Create()");
  expect(script.indexOf("ComputeHash")).toBeLessThan(script.indexOf("Process.Start"));
});

it.each([
  ["changed", "artifact-changed"],
  ["failed", "installer-failed"],
  ["", "installer-failed"],
] as const)(
  "#4005: the Windows installer reports %j from its helper as %s",
  async (answer, outcome) => {
    const installer = windowsInstaller(runner(answer));
    expect(await installer.launch(file, new AbortController().signal, () => {})).toBe(outcome);
  },
);

it("#4005: the Windows installer starts nothing that is not an installer or after shutdown", async () => {
  const run = runner("started");
  const installer = windowsInstaller(run);
  const zip = { ...file, path: file.path.replace(/\.exe$/, ".zip") };
  expect(await installer.inspect(zip)).toBe("no-installer-path");
  expect(await installer.launch(zip, new AbortController().signal, () => {})).toBe(
    "no-installer-path",
  );
  expect(await installer.launch(file, AbortSignal.abort(), () => {})).toBe("installer-failed");
  expect(run).not.toHaveBeenCalled();
});
