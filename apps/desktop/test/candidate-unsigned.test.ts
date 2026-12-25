import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { checkedDigests, nativeUnsigned } from "../packaging/check-unsigned.ts";
import { artifactName } from "../packaging/feed.ts";
import { requireUnsignedEnvironment } from "../packaging/unsigned-environment.ts";

it("refuses signing and notarization variables even when empty, before packaging", () => {
  for (const name of [
    "CSC_NAME",
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "WIN_CSC_LINK",
    "WIN_CSC_KEY_PASSWORD",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_KEYCHAIN",
    "APPLE_KEYCHAIN_PROFILE",
    "SIGNTOOL_PATH",
    "SIGNTOOL_TIMEOUT",
    "USE_SYSTEM_SIGNCODE",
    "USE_SYSTEM_OSSLSIGNCODE",
    "ELECTRON_BUILDER_OSSL_SIGNCODE_PATH",
    "ELECTRON_BUILDER_WINDOWS_KITS_PATH",
  ])
    for (const value of ["", "unused"])
      expect(() => requireUnsignedEnvironment({ [name]: value })).toThrow(
        "The unsigned workflow refuses signing or notarization variables.",
      );
  for (const value of ["", "stable"])
    expect(() => requireUnsignedEnvironment({ TRACK: value })).not.toThrow();
});
it("refuses a Windows signing-tool setting before the build wrapper checks version or epoch", () => {
  const wrapper = fileURLToPath(new URL("../packaging/candidate-build.ts", import.meta.url));
  const result = spawnSync(process.execPath, [wrapper, "staging", "bad", "--unsigned-only"], {
    env: { ...process.env, SOURCE_DATE_EPOCH: "", SIGNTOOL_PATH: "unused" },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Error: The unsigned workflow refuses signing or notarization variables.",
  );
});
it("requires a successful native readback on the final staged file", () => {
  const inspect = (key: "mac-x64" | "win-x64", output: string, status = 0) => {
    const run = vi.fn((command: string, args: string[]) => ({
      status: args.includes("--display") || command === "powershell.exe" ? status : 0,
      stdout: output,
      stderr: output,
    }));
    return nativeUnsigned("candidate-file", key, run as unknown as typeof spawnSync);
  };
  expect(inspect("mac-x64", "Signature=adhoc")).toBe(true);
  for (const output of ["Authority=Signer", "Signature=adhoc\nAuthority=Signer", "", "none"])
    expect(inspect("mac-x64", output)).toBe(false);
  expect(inspect("mac-x64", "Signature=adhoc", 1)).toBe(false);
  expect(inspect("win-x64", "NotSigned")).toBe(true);
  for (const output of ["Valid", "HashMismatch", "UnknownError", ""])
    expect(inspect("win-x64", output)).toBe(false);
  expect(inspect("win-x64", "NotSigned", 1)).toBe(false);
});
it("#308: the unsigned-only build refuses a setting that says the build is signed after packaging", () => {
  for (const name of ["CLAWTRATE_WINDOWS_SIGNING", "clawtrate_windows_signing"])
    for (const value of ["", "unused", "after-packaging"])
      expect(() => requireUnsignedEnvironment({ [name]: value })).toThrow(
        "The unsigned workflow refuses signing or notarization variables.",
      );
  const wrapper = fileURLToPath(new URL("../packaging/candidate-build.ts", import.meta.url));
  const result = spawnSync(process.execPath, [wrapper, "staging", "bad", "--unsigned-only"], {
    env: { ...process.env, SOURCE_DATE_EPOCH: "", CLAWTRATE_WINDOWS_SIGNING: "after-packaging" },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Error: The unsigned workflow refuses signing or notarization variables.",
  );
});

it("#308: the unsigned check refuses a Windows build whose receipt doesn't say it stays unsigned", () => {
  const dir = mkdtempSync(join(tmpdir(), "candidate-receipt-"));
  const { platform } = process;
  onTestFinished(() => {
    Object.defineProperty(process, "platform", { value: platform });
    rmSync(dir, { recursive: true, force: true });
  });
  Object.defineProperty(process, "platform", { value: "win32" });
  // Not an installer: a receipt that passes gets as far as the file's own checks, which stop it.
  writeFileSync(join(dir, artifactName("0.1.0", "win-x64")), "not an installer");
  const refusal = (windowsSigning?: string) => {
    writeFileSync(join(dir, "win-x64.json"), JSON.stringify({ windowsSigning }));
    try {
      checkedDigests(dir, "0.1.0");
    } catch (error) {
      return (error as Error).message;
    }
    return "passed";
  };
  for (const signing of [undefined, "after-packaging", "certificate"])
    expect(refusal(signing)).toBe("Expected a Windows build made to stay unsigned.");
  expect(refusal("unsigned")).not.toMatch(/^Expected a Windows build|^passed$/);
});

const posix = it.skipIf(process.platform === "win32");

posix.each([
  ["unsigned", {}],
  ["after-packaging", { CLAWTRATE_WINDOWS_SIGNING: "after-packaging" }],
  ["certificate", { WIN_CSC_LINK: "fixture", WIN_CSC_KEY_PASSWORD: "fixture" }],
] as const)("#308: a Windows candidate's receipt says %s for such a build", (recorded, signing) => {
  const out = mkdtempSync(join(tmpdir(), "candidate-windows-"));
  onTestFinished(() => rmSync(out, { recursive: true, force: true }));
  const built = join(out, "built");
  const installer = artifactName("0.1.0", "win-x64");
  // Loaded before the build: Windows, a clean checkout, and a packager that leaves one installer.
  const stand = join(out, "stand.cjs");
  writeFileSync(
    stand,
    `const programs = require("node:child_process");
const fs = require("node:fs");
const { writeFileSync } = fs;
programs.execFileSync = (command, args) => (args[0] === "rev-parse" ? "a".repeat(40) : "");
programs.spawnSync = (command) => {
  if (command !== "cmd.exe") return { status: 9 };
  fs.mkdirSync(${JSON.stringify(built)});
  writeFileSync(${JSON.stringify(join(built, installer))}, "installer");
  return { status: 0 };
};
fs.writeFileSync = (file, ...rest) => {
  if (!String(file).endsWith("package.json")) writeFileSync(file, ...rest);
};
Object.defineProperty(process, "platform", { value: "win32" });
require("node:module").syncBuiltinESMExports();
`,
  );
  const wrapper = fileURLToPath(new URL("../packaging/candidate-build.ts", import.meta.url));
  const { GITHUB_ACTIONS: _ci, ...env } = process.env;
  const ran = spawnSync(process.execPath, [wrapper, join(out, "staging"), "0.1.0"], {
    env: {
      ...env,
      ...signing,
      SOURCE_DATE_EPOCH: "1",
      CLAWTRATE_UPDATE_FEED_URL: "https://updates.example.com/feed.json",
      CLAWTRATE_PACKAGE_OUTPUT: built,
      NODE_OPTIONS: `--require ${JSON.stringify(stand)}`,
    },
    encoding: "utf8",
  });
  expect(ran.status, ran.stderr).toBe(0);
  const receipt = JSON.parse(readFileSync(join(out, "staging", "win-x64.json"), "utf8"));
  expect(receipt).toMatchObject({ name: installer, packagerReadback: null });
  expect(receipt.windowsSigning).toBe(recorded);
});
