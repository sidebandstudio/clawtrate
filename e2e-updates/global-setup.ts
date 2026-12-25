// Builds the desktop update screen test's Electron bundle once per run so each test launches its
// own app folder and feed port without rebuilding main, preload and renderer every time.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEnv } from "../e2e-packaged/desktop-driver.ts";
import { prepareWindowsDesk } from "../e2e-packaged/windows.ts";

export default async function globalSetup() {
  const desktop = join(import.meta.dirname, "../apps/desktop");
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-update-build-")));
  const outDir = join(dir, "out");
  try {
    execFileSync(
      process.execPath,
      [
        join(desktop, "node_modules/electron-vite/bin/electron-vite.js"),
        "build",
        "--config",
        "test/update/electron.config.ts",
        "--outDir",
        outDir,
      ],
      {
        cwd: desktop,
        env: appEnv(),
        timeout: 60_000,
        killSignal: "SIGKILL",
      },
    );
    // On Windows each app is asked to quit as at sign-out (stopElectron), through a helper made
    // once here rather than in each worker's first stop.
    if (process.platform === "win32") prepareWindowsDesk(dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    throw error;
  }
  process.env.CLAWTRATE_UPDATE_TEST_OUT = outDir;
  return () => {
    delete process.env.CLAWTRATE_UPDATE_TEST_OUT;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
}
