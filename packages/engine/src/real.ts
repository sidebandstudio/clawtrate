// What an engine that runs a person's own agent programs is started with. Tests never call this:
// they pass a scripted agent and a made-up environment to `startEngine` themselves.
import { arch, homedir, hostname, release, type } from "node:os";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import { withInstallerFolders } from "./agents/installers.ts";
import { pushUrlFrom } from "./devices/push.ts";
import type { ImportFrom } from "./import/work.ts";
import type { TrashPlace } from "./bots/trash.ts";
import type { Computer } from "./situation.ts";
import { ENGINE_VERSION } from "./version.ts";

/** The adapter for each agent kind a bot can run on: the only way to the agents' real programs. */
export const realAgents = (): Map<string, AgentAdapter> =>
  new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: ENGINE_VERSION })],
    ["claude", new ClaudeAdapter()],
  ]);

/** OpenClaw's own variables, under its name and its older ones, such as its gateway's port and token. */
const OPENCLAW_VARIABLE = /^(?:openclaw|clawdbot|moltbot)_/iu;
/**
 * A folder of OpenClaw's own, by its name: a home (`.openclaw`, `.openclaw-<profile>`, the older
 * `.clawdbot` and `.moltbot`), its package's folder (`openclaw`) or its app (`OpenClaw.app`).
 */
const OPENCLAW_FOLDER = /^(?:\.openclaw(?:-.+)?|\.clawdbot|\.moltbot|openclaw|openclaw\.app)$/iu;

/**
 * `env` without OpenClaw: none of its variables, and no PATH entry in one of its folders, so a
 * bot's program is not handed OpenClaw's tools. A shared folder such as `/opt/homebrew/bin` stays,
 * whatever it holds, and no folder is read. Every other entry and variable stays as it was.
 */
export function withoutOpenClaw(
  env: Record<string, string>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const windows = platform === "win32";
  const kept = Object.fromEntries(
    Object.entries(env).filter(([name]) => !OPENCLAW_VARIABLE.test(name)),
  );
  const key = windows
    ? Object.keys(kept).findLast((name) => name.toUpperCase() === "PATH")
    : Object.hasOwn(kept, "PATH")
      ? "PATH"
      : undefined;
  if (key === undefined) return kept;
  const delimiter = windows ? ";" : ":";
  const openClaws = (entry: string): boolean =>
    entry.split(windows ? /[\\/]/u : /\//u).some((part) => OPENCLAW_FOLDER.test(part));
  const entries = kept[key]!.split(delimiter);
  return { ...kept, [key]: entries.filter((entry) => !openClaws(entry)).join(delimiter) };
}

/**
 * The environment as the agents' programs get it: this process's own, its values set, without
 * OpenClaw's, with the installers' folders after its PATH's own entries, so a program installed
 * while the engine runs is found without a restart. `home` names those folders when the
 * environment does not.
 */
export const ownEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): Record<string, string> =>
  withInstallerFolders(
    withoutOpenClaw(
      Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      platform,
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
  /** The person's Trash on this computer, where a bot deleted for good goes. */
  trash: TrashPlace;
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
  };
}
