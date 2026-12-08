// What an engine that runs a person's own agent programs is started with. Tests never call this:
// they pass a scripted agent and a made-up environment to `startEngine` themselves.
import { homedir } from "node:os";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import engine from "../package.json" with { type: "json" };
import { withInstallerFolders } from "./agents/installers.ts";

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
