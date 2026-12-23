// The check build of the packaged app (e2e-packaged/global-setup.ts), with a stand-in for each
// program it starts.
import type * as ChildProcess from "node:child_process";
import { rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { answered, SETTING_NAMES, SETTINGS } from "../apps/desktop/test/fixtures/launches.ts";
import { packagedApp } from "../e2e-packaged/global-setup.ts";

vi.mock("node:child_process", async (original) =>
  (await import("../apps/desktop/test/fixtures/launches.ts")).watched(
    await original<typeof ChildProcess>(),
  ),
);

it("#4249: of what checking the packaged app starts, only the app's packaging is given the sign-in settings", () => {
  for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
  vi.stubEnv("CLAWTRATE_PACKAGED_APP", "");
  const { platform } = process;
  Object.defineProperty(process, "platform", { value: "darwin" });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.unstubAllEnvs();
  });
  const seen = answered(() => ({ status: 0, stdout: "", stderr: "" }));
  const app = packagedApp();
  onTestFinished(() => rmSync(dirname(dirname(app)), { recursive: true, force: true }));
  expect(seen).toEqual([
    { tool: "pnpm run", sees: [] },
    { tool: `${basename(process.execPath)} build.ts`, sees: SETTING_NAMES },
  ]);
  // Nothing the check itself starts later has them either.
  for (const name of SETTING_NAMES) expect(process.env).not.toHaveProperty(name);
});
