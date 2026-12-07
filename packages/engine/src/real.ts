// What an engine that runs a person's own agent programs is started with. Tests never call this:
// they pass a scripted agent and a made-up environment to `startEngine` themselves.
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import engine from "../package.json" with { type: "json" };

/** The adapter for each agent kind a bot can run on: the only way to the agents' real programs. */
export const realAgents = (): Map<string, AgentAdapter> =>
  new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: engine.version })],
    ["claude", new ClaudeAdapter()],
  ]);

/** The environment as the agents' programs get it: this process's own, its values set. */
export const ownEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
