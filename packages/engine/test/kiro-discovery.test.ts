import { COPILOT, KIRO, OPENCODE } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { findAcpProgram } from "../../agents/src/acp/launch.ts";
import { findCodex } from "../../agents/src/codex/launch.ts";
import { ownEnvironment } from "../src/real.ts";

const local = "D:\\Local Data";
const folder = `${local}\\Kiro-Cli`;
const installed = `${folder}\\kiro-cli.exe`;
const opencode = `${folder}\\opencode.exe`;

function windows(...programs: string[]) {
  const files = new Set(programs.map((file) => file.toLowerCase()));
  return { platform: "win32" as const, exists: (file: string) => files.has(file.toLowerCase()) };
}

it("F-757: a fresh Kiro install does not supply programs for other agents", async () => {
  const env = ownEnvironment({ Path: "D:\\Tools", LocalAppData: local }, "win32", "D:\\Home");
  const host = windows(installed, opencode, `${folder}\\copilot.exe`, `${folder}\\codex.exe`);
  expect(await findAcpProgram(OPENCODE, env, undefined, host)).toBeUndefined();
  expect(await findAcpProgram(COPILOT, env, undefined, host)).toBeUndefined();
  expect(await findCodex(env, undefined, host)).toBeUndefined();
  const kiro = await findAcpProgram(KIRO, env, undefined, host);
  expect(kiro?.toLowerCase()).toBe(installed.toLowerCase());
});

it("F-757: an earlier Kiro on PATH wins over the Windows install", async () => {
  const env = ownEnvironment({ Path: "D:\\Tools", LocalAppData: local }, "win32", "D:\\Home");
  const first = "D:\\Tools\\kiro-cli.CMD";
  expect(await findAcpProgram(KIRO, env, undefined, windows(first, installed))).toBe(first);
});

it("F-757: an explicit Kiro folder stays on PATH for every program", async () => {
  const env = ownEnvironment(
    { Path: `${folder};D:\\Tools`, LocalAppData: local, PathExt: ".exe" },
    "win32",
    "D:\\Home",
  );
  const host = windows(installed, opencode, "D:\\Tools\\kiro-cli.exe", "D:\\Tools\\opencode.exe");
  expect(await findAcpProgram(KIRO, env, undefined, host)).toBe(installed);
  expect(await findAcpProgram(OPENCODE, env, undefined, host)).toBe(opencode);
});

it("F-757: Kiro falls back to the Windows profile when local app data is blank", async () => {
  const env = ownEnvironment(
    { Path: "", UserProfile: "D:\\Profile", LocalAppData: " " },
    "win32",
    "D:\\Elsewhere",
  );
  const program = "D:\\Profile\\AppData\\Local\\Kiro-Cli\\kiro-cli.exe";
  const found = await findAcpProgram(KIRO, env, undefined, windows(program));
  expect(found?.toLowerCase()).toBe(program.toLowerCase());
});

it("F-757: a missing explicit Kiro program never falls back to the Windows install", async () => {
  const env = ownEnvironment({ Path: "", LocalAppData: local }, "win32", "D:\\Home");
  const missing = "D:\\Other\\kiro-cli.exe";
  expect(await findAcpProgram(KIRO, env, missing, windows(installed))).toBeUndefined();
});

it("F-757: the Windows fallback only looks for the MSI executable", async () => {
  const env = { Path: "", LocalAppData: local };
  const host = windows(`${folder}\\kiro-cli.cmd`, `${folder}\\kiro-cli.com`);
  expect(await findAcpProgram(KIRO, env, undefined, host)).toBeUndefined();
});

it("F-757: a Unix session ignores the Windows install folder", async () => {
  const env = { PATH: "", LOCALAPPDATA: local };
  const host = { ...windows(installed), platform: "linux" as const };
  expect(await findAcpProgram(KIRO, env, undefined, host)).toBeUndefined();
});
