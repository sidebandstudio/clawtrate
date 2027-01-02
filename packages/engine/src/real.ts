// What an engine that runs a person's own agent programs is started with. Tests never call this:
// they pass a scripted agent and a made-up environment to `startEngine` themselves.
import { arch, homedir, hostname, release, type } from "node:os";
import {
  AcpAdapter,
  ANTIGRAVITY,
  ClaudeAdapter,
  CodexAdapter,
  COPILOT,
  KIRO,
  OPENCODE,
  PiAdapter,
  type AgentAdapter,
} from "@clawtrate/agents";
import { withInstallerFolders } from "./agents/installers.ts";
import { ENGINE_CHAT, type ChatServiceConfig } from "./chat/service-config.ts";
import { macSerial, type ReadComputer } from "./copied.ts";
import { pushUrlFrom } from "./devices/push.ts";
import type { ImportFrom } from "./import/work.ts";
import type { TrashPlace } from "./bots/trash.ts";
import type { Computer } from "./situation.ts";
import { ENGINE_VERSION } from "./version.ts";

/**
 * The adapter for each agent kind a bot can run on: the only way to the agents' real programs.
 * One known and not offered has its adapter too; the engine starts nothing for it (`isOffered`).
 */
export const realAgents = (): Map<string, AgentAdapter> =>
  new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: ENGINE_VERSION })],
    ["claude", new ClaudeAdapter()],
    ["opencode", new AcpAdapter({ agent: OPENCODE, version: ENGINE_VERSION })],
    ["kiro", new AcpAdapter({ agent: KIRO, version: ENGINE_VERSION })],
    ["copilot", new AcpAdapter({ agent: COPILOT, version: ENGINE_VERSION })],
    ["pi", new PiAdapter()],
    ["antigravity", new AcpAdapter({ agent: ANTIGRAVITY, version: ENGINE_VERSION })],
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
  /** The notifications' sender: `CLAWTRATE_ENGINE_PUSH_URL`, else the build's; none sends nothing. */
  pushUrl?: string;
  /** `CLAWTRATE_ENGINE_PUSH_URL` is set but can't be used: notifications are off. */
  pushUnusable?: true;
  /** The service for Slack and Discord the build was given; none offers neither. */
  chat?: ChatServiceConfig;
  /** The person's Trash on this computer, where a bot deleted for good goes. */
  trash: TrashPlace;
  /** By what the engine finds that its home was copied from another Mac; a Mac's alone. */
  serial?: ReadComputer;
}

/**
 * Everything an engine that runs the person's own agents is started with, from `env`, the
 * process's environment. It reads no file and starts nothing: it only names the home folder.
 */
export function realEngineOptions(env: NodeJS.ProcessEnv): RealEngineOptions {
  const push = pushUrlFrom(env);
  // The only place the person's own home folder is named.
  const home = homedir();
  return {
    agents: realAgents(),
    env: ownEnvironment(env),
    importFrom: { home, env: { ...env } },
    computer: thisComputer(),
    trash: { platform: process.platform, home, env: { ...env } },
    ...(push.url === undefined ? {} : { pushUrl: push.url }),
    ...(push.unusable && { pushUnusable: true }),
    ...(ENGINE_CHAT && { chat: ENGINE_CHAT }),
    ...(process.platform === "darwin" && { serial: macSerial }),
  };
}
