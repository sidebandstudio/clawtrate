// Windows computer use stays off in every ordinary and released build (docs/decisions.md,
// "Windows computer use stays off"). Only a dedicated trial build may turn it on.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  computerDefines,
  requireOrdinaryBuild,
  WINDOWS_TRIAL,
} from "../../../packages/engine/scripts/computer-build.ts";
import { REPOSITORY } from "../packaging/beta-files.ts";
import { builderConfig } from "../packaging/config.ts";
import { ENGINE_TARGETS } from "../packaging/engine-pins.ts";
import { requireUnsignedEnvironment } from "../packaging/unsigned-environment.ts";
import { engineDefines, updateDefines } from "../packaging/update-defines.ts";

const DEFINE = "__CLAWTRATE_WINDOWS_COMPUTER__";
const ROOT = join(import.meta.dirname, "../../..");
const now = new Date("2026-12-23T00:00:00Z");
/** The variables a signed release sets, all made up. */
const RELEASE = {
  CLAWTRATE_COMMIT: "0123456789abcdef0123456789abcdef01234567",
  CLAWTRATE_UPDATE_FEED_URL: "https://updates.example/stable",
  CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: "https://updates.example/nightly",
  CLAWTRATE_ENGINE_VERSION: "45.7.0",
  CLAWTRATE_ENGINE_TEAM_ID: "ABCDE12345",
  CLAWTRATE_ENGINE_FEED: "/staged/engine-feed.json",
  CLAWTRATE_ENGINE_CHAT_URL: "https://chat.example",
  CLAWTRATE_ENGINE_DISCORD_KEY: "0".repeat(64),
  CSC_NAME: "Example",
  SOURCE_DATE_EPOCH: "1700000000",
  WIN_CSC_LINK: "example.p12",
};
const ENGINE_FEED = JSON.stringify({
  format: 1,
  version: "45.7.0",
  files: Object.fromEntries(
    ENGINE_TARGETS.map((target) => [
      target,
      {
        url: `https://github.com/${REPOSITORY}/releases/download/v45.7.0/clawtrate-engine-45.7.0-${target}.tar.gz`,
        size: 1000,
        sha256: "0".repeat(64),
      },
    ]),
  ),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Every file under `folder`, dependencies and build output aside. */
function filesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    if (name === "node_modules" || name === "out" || name === "dist") return [];
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

it("#2880: no build config of the desktop app or its engine sets the Windows computer switch", async () => {
  const { default: config } = await import("../electron.vite.config.ts");
  for (const part of [config.main, config.preload, config.renderer])
    expect(part?.define ?? {}).not.toHaveProperty(DEFINE);
  for (const team of [null, "ABCDE12345"]) expect(computerDefines(team)).not.toHaveProperty(DEFINE);
  expect(updateDefines({}, now)).not.toHaveProperty(DEFINE);
  expect(engineDefines({}, () => expect.unreachable())).not.toHaveProperty(DEFINE);
  // With a release's variables as well, which the defines carry.
  const updates = updateDefines(RELEASE, now);
  expect(updates).toMatchObject({
    __CLAWTRATE_SIGNED_WINDOWS__: "true",
    __CLAWTRATE_UPDATE_FEED__: '"https://updates.example/stable"',
  });
  expect(updates).not.toHaveProperty(DEFINE);
  const bundled = engineDefines(RELEASE, () => ENGINE_FEED);
  expect(bundled).toMatchObject({ __CLAWTRATE_ENGINE_VERSION__: '"45.7.0"' });
  expect(bundled.__CLAWTRATE_ENGINE_PACKAGE__).not.toBe("null");
  expect(bundled).not.toHaveProperty(DEFINE);
  // Nothing that builds, packages or releases the app names the switch or its trial variable.
  const builders = [
    ...filesIn(join(ROOT, "apps/desktop/packaging")),
    ...readdirSync(join(ROOT, "apps/desktop"))
      .filter((name) => name.endsWith(".config.ts"))
      .map((name) => join(ROOT, "apps/desktop", name)),
    ...filesIn(join(ROOT, "packages/engine/scripts")),
    ...filesIn(join(ROOT, ".github")),
  ];
  expect(builders.length).toBeGreaterThan(20);
  const naming = builders.filter((file) => {
    const text = readFileSync(file, "utf8");
    return (
      text.includes(DEFINE) || (text.includes(WINDOWS_TRIAL) && !file.endsWith("computer-build.ts"))
    );
  });
  expect(naming).toEqual([]);
});

it("#2880: ordinary and release builds refuse an inherited Windows computer use trial", async () => {
  for (const env of [{ [WINDOWS_TRIAL]: "1" }, { [WINDOWS_TRIAL]: "" }]) {
    expect(() => requireOrdinaryBuild(env)).toThrow("cannot inherit a Windows");
    expect(() => requireUnsignedEnvironment(env)).toThrow("cannot inherit");
    expect(() => builderConfig(env, "45.7.0")).toThrow("cannot inherit");
    expect(() => engineDefines(env, () => expect.unreachable())).toThrow("cannot inherit");
    expect(() => updateDefines(env, now)).toThrow("cannot inherit");
  }
  // The desktop bundle's config, which every desktop build and release loads.
  vi.stubEnv(WINDOWS_TRIAL, "1");
  await expect(import("../electron.vite.config.ts")).rejects.toThrow("cannot inherit");
  // The public packaging and engine commands, before they read anything else.
  for (const command of ["apps/desktop/packaging/build.ts", "packages/engine/scripts/build.ts"]) {
    const result = spawnSync(process.execPath, [join(ROOT, command), "win"], {
      env: { [WINDOWS_TRIAL]: "1" },
      encoding: "utf8",
    });
    expect(result.status, command).toBe(1);
    expect(result.stderr, command).toContain("cannot inherit a Windows");
  }
});

it("#2880: Windows gives a bot no computer use unless the trial switch is on", async () => {
  const off = await import("../src/main/computer-mode.ts");
  for (const setup of ["production", "windows", "sandbox", "refused"] as const) {
    expect(off.windowsComputer("win32", true, setup)).toBe(false);
    expect(off.computerMode("win32", true, setup)).toBeNull();
  }
  vi.resetModules();
  vi.stubGlobal(DEFINE, true);
  const on = await import("../src/main/computer-mode.ts");
  expect(on.windowsComputer("win32", true, "production")).toBe(true);
  expect(on.windowsComputer("win32", true, "windows")).toBe(true);
  expect(on.windowsComputer("win32", false, "production")).toBe(false);
  for (const setup of ["sandbox", "refused"] as const)
    expect(on.windowsComputer("win32", true, setup)).toBe(false);
  for (const platform of ["darwin", "linux"] as const)
    expect(on.windowsComputer(platform, true, "production")).toBe(false);
  // The Mac's modes never open on Windows, so no Mac permission code runs there.
  expect(on.computerMode("win32", true, "production")).toBeNull();
  expect(on.computerMode("darwin", true, "production")).toBe(
    off.computerMode("darwin", true, "production"),
  );
});
