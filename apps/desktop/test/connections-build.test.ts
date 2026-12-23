// How packaging compiles connections.node, with a stand-in for the compiler.
import { execFileSync } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";
import type { AfterPackContext } from "electron-builder";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { afterPack } from "../packaging/config.ts";
import { buildConnections, releaseConnections } from "../packaging/connections.ts";
import type * as Haptics from "../packaging/haptics.ts";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcess>()),
  execFileSync: vi.fn(),
}));
vi.mock("../packaging/haptics.ts", async (original) => ({
  ...(await original<typeof Haptics>()),
  nodeHeaders: () => "/headers",
}));

const compiler = vi.mocked(execFileSync);
let temp: string;
beforeEach(() => {
  compiler.mockReset();
  temp = tempDir("connections-build-test-");
  vi.stubEnv("TMPDIR", temp);
  onTestFinished(() => void vi.unstubAllEnvs());
});

const own = {
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
  CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
  CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail",
};
const early = {
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
  CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar",
};
const VALUES = /test-desktop-client|made-up|early-client/;

it.skipIf(process.platform === "win32")(
  "#4249: the compiler reads the settings from a file only this user can read, gone once it ends",
  () => {
    for (const env of [{}, own, early, { ...own, ...early }]) {
      let file = "";
      compiler.mockImplementation((_command, args) => {
        expect(args!.join(" ")).not.toMatch(VALUES);
        file = args![args!.indexOf("-include") + 1]!;
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
        expect(readFileSync(file, "utf8")).toBe(
          `#define CLAWTRATE_CONNECTIONS ${JSON.stringify(releaseConnections(env))}\n`,
        );
        return "";
      });
      buildConnections("connections.node", env);
      expect(file.startsWith(temp)).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(readdirSync(temp)).toEqual([]);
    }
  },
);

it("#4249: a failed compile keeps the compiler's words without a client, hides them with one, and leaves no file", () => {
  let failed: unknown;
  // As Node's own error does, it quotes the whole command.
  compiler.mockImplementation((command, args) => {
    failed = Object.assign(new Error(`Command failed: ${command} ${args!.join(" ")}`), {
      status: 1,
    });
    throw failed;
  });
  const failure = (env: NodeJS.ProcessEnv): unknown => {
    try {
      buildConnections("connections.node", env);
    } catch (error) {
      return error;
    }
    return undefined;
  };
  // A group alone carries no client.
  for (const env of [{}, { CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail" }]) {
    expect(failure(env)).toBe(failed);
    expect(compiler.mock.lastCall![2]).not.toHaveProperty("stdio");
  }
  for (const env of [own, early]) {
    const printed = inspect(failure(env), { depth: null });
    expect(printed).toContain(
      "connections.node could not be compiled (exit 1). To read the compiler's words, build without Google sign-in settings.",
    );
    expect(printed).not.toMatch(VALUES);
    expect(compiler.mock.lastCall![2]).toEqual({ stdio: "ignore" });
  }
  expect(readdirSync(temp)).toEqual([]);
});

it("#4249: the Mac app isn't packaged for a client that lacks a setting, and the refusal names the variable and no value", async () => {
  const addElectronFuses = vi.fn();
  const context = {
    electronPlatformName: "darwin",
    appOutDir: temp,
    packager: { addElectronFuses },
  } as unknown as AfterPackContext;
  for (const name of ["CLAWTRATE_RELEASE_GOOGLE_", "CLAWTRATE_RELEASE_GOOGLE_EARLY_"]) {
    const id = { [`${name}CLIENT_ID`]: "made-up-value" };
    const both = { ...id, [`${name}CLIENT_SECRET`]: "made-up-value" };
    const noGroup = `${name}GROUPS names no group: ${name}CLIENT_ID is set, and Google sign-in needs mail, calendar or both.`;
    for (const [env, refusal] of [
      [
        id,
        `${name}CLIENT_SECRET is missing: ${name}CLIENT_ID is set, and Google sign-in needs both.`,
      ],
      [both, noGroup],
      [{ ...both, [`${name}GROUPS`]: "gmail" }, noGroup],
    ] as const)
      await expect(afterPack(env)(context)).rejects.toThrow(new Error(refusal));
  }
  expect(addElectronFuses).not.toHaveBeenCalled();
  expect(compiler).not.toHaveBeenCalled();
});
