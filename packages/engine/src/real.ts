// What an engine that runs a person's own agent programs is started with. Tests never call this:
// they pass a scripted agent and a made-up environment to `startEngine` themselves.
import { arch, homedir, hostname, release, type } from "node:os";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import engine from "../package.json" with { type: "json" };
import { withInstallerFolders } from "./agents/installers.ts";
import type { ImportFrom } from "./import/work.ts";
import type { Computer } from "./situation.ts";

/** The adapter for each agent kind a bot can run on: the only way to the agents' real programs. */
export const realAgents = (): Map<string, AgentAdapter> =>
  new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: engine.version })],
    ["claude", new ClaudeAdapter()],
  ]);

/**
 * The environment as the agents' programs get it: this process's own, its values set, with the
 * installers' folders after its PATH's own entries, so a program installed while the engine runs
 * is found without a restart. `home` names those folders when the environment does not.
 */
export const ownEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): Record<string, string> =>
  withInstallerFolders(
    Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
    platform,
    home,
  );

const SYSTEM_NAMES: Readonly<Record<string, string>> = { Darwin: "macOS", Windows_NT: "Windows" };

/** This computer: its host name, operating system with its version, and processor architecture. */
export function thisComputer(): Computer {
  const kernel = `${type()} ${release()}`;
  const name = SYSTEM_NAMES[type()];
  return {
    host: hostname(),
    os: name === undefined ? kernel : `${name} (${kernel})`,
    arch: arch(),
  };
}

/** What a real engine is started with besides its home, its secret and where it listens. */
export interface RealEngineOptions {
  agents: Map<string, AgentAdapter>;
  env: Record<string, string>;
  importFrom: ImportFrom;
  computer: Computer;
}

/**
 * Everything an engine that runs the person's own agents is started with, from `env`, the
 * process's environment. It reads no file and starts nothing: it only names the home folder.
 */
export function realEngineOptions(env: NodeJS.ProcessEnv): RealEngineOptions {
  return {
    agents: realAgents(),
    env: ownEnvironment(env),
    // The only place the person's own home folder is named.
    importFrom: { home: homedir(), env: { ...env } },
    computer: thisComputer(),
  };
}
