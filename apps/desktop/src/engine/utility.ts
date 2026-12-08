// The engine in a process of its own beside the app's windows, so an agent's work never stalls
// them: an Electron utility process the main process starts (`process.ts`). It takes its start, the
// owner's secret with it, once over its parent port, with a port of the main process's for the rest:
// it says there where it listens, and closes when told to stop there or when that port closes.
import type { AgentAdapter } from "@clawtrate/agents";
import {
  ownEnvironment,
  realAgents,
  realEngineOptions,
  setUpStarter,
  startEngine,
  thisComputer,
  type Engine,
  type StartEngineOptions,
} from "@clawtrate/engine";
import { withLoginPath } from "./login-path.ts";
import { agentsFor, type EngineAgents } from "./mode.ts";
import { scriptedAgents } from "./scripted-agents.ts";

/** What the main process sends first: the engine's home, the owner's secret, the port it had. */
export interface EngineStart {
  home: string;
  secret: string;
  /** The port it listened on before a restart, so the app's client finds it where it was. */
  port?: number;
  /** Which agents it gets, as the main process decided from the launch (`engineAgents`). */
  agents: EngineAgents;
  /** Whether it reaches the person's own home, as the main process decided (`engineReachesHome`). */
  reachesHome: boolean;
}

/** Where it listens, sent back once the engine has started. */
export interface EngineReady {
  type: "ready";
  port: number;
  engineId: string;
}

/** The main process's port, given with the start. */
export interface MainPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  postMessage(message: EngineReady): void;
  start(): void;
}

/** This process's parent port, as Electron gives it to a utility process. */
export interface ParentPort {
  once(
    event: "message",
    listener: (event: { data: unknown; ports: readonly MainPort[] }) => void,
  ): unknown;
}

/** Sent on the main process's port to close the engine. */
export interface EngineStop {
  type: "stop";
}

/** The agents a start names; a start that names none, or something else, gets the scripted one. */
function readAgents(agents: unknown): EngineAgents {
  if (agents === "real") return "real";
  const only = (agents as { only?: unknown } | null)?.only;
  return only === "codex" || only === "claude" ? { only } : "scripted";
}

function readStart(data: unknown): EngineStart | null {
  const { home, secret, port, agents, reachesHome } = (data ?? {}) as Partial<
    Record<keyof EngineStart, unknown>
  >;
  if (typeof home !== "string" || home === "" || typeof secret !== "string") return null;
  if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0)) return null;
  return {
    home,
    secret,
    ...(port === undefined ? {} : { port: port as number }),
    agents: readAgents(agents),
    reachesHome: reachesHome === true,
  };
}

/** What the engine gets of this computer besides its agents and their environment. */
export type FromThisComputer = Pick<StartEngineOptions, "computer" | "importFrom" | "setUp">;

/**
 * What a start gets of this computer: every one, what it is; only one that reaches the person's
 * own home, that home to import from and the installs and sign-ins of agents' programs there.
 */
export function fromThisComputer(
  reachesHome: boolean,
  env: NodeJS.ProcessEnv,
  real = { realEngineOptions, setUpStarter, thisComputer },
): FromThisComputer {
  if (!reachesHome) return { computer: real.thisComputer() };
  const { importFrom, computer } = real.realEngineOptions(env);
  return { computer, importFrom, setUp: { home: importFrom.home, start: real.setUpStarter() } };
}

function listen(
  start: EngineStart,
  agents: ReadonlyMap<string, AgentAdapter>,
  env: Readonly<Record<string, string>>,
  machine: FromThisComputer,
): Promise<Engine> {
  const options = { home: start.home, ownerSecret: start.secret, agents, env, ...machine };
  if (start.port === undefined) return startEngine(options);
  // Back where it was; elsewhere when another program has taken that port since.
  return startEngine({ ...options, port: start.port }).catch((error: unknown) =>
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? startEngine(options)
      : Promise.reject(error),
  );
}

/**
 * Waits for the start on `parent`, runs the engine, and resolves once it has closed: after a stop
 * on the main process's port, or that port's close, including one that comes while it starts.
 */
export function serveEngine(
  parent: ParentPort,
  /** The agents for the start's choice; the real ones are made only when it names them. */
  agents: (choice: EngineAgents) => ReadonlyMap<string, AgentAdapter>,
  env: () => Readonly<Record<string, string>>,
  /** What the start gets of this computer, for whether it reaches the person's home. */
  machine: (reachesHome: boolean) => FromThisComputer = () => ({}),
): Promise<void> {
  return new Promise((resolve, reject) => {
    parent.once("message", ({ data, ports }) => {
      const start = readStart(data);
      const main = ports[0];
      if (start === null || main === undefined)
        return reject(new Error("The engine was started without its start."));
      let stopped = false;
      const engine = listen(start, agents(start.agents), env(), machine(start.reachesHome));
      // A stop during start-up waits for the start, then closes what it started.
      const stop = () => {
        if (stopped) return;
        stopped = true;
        void engine.then((started) => started.close()).then(resolve, reject);
      };
      main.on("message", ({ data: message }) => {
        if ((message as Partial<EngineStop> | null)?.type === "stop") stop();
      });
      main.on("close", stop);
      main.start();
      engine.then(
        ({ port, engineId }) => {
          if (!stopped) main.postMessage({ type: "ready", port, engineId });
        },
        (error: unknown) => {
          stopped = true;
          reject(error);
        },
      );
    });
  });
}

// Only in the utility process Electron started; a test calls `serveEngine` itself.
const parentPort = (process as { parentPort?: ParentPort }).parentPort;
if (parentPort !== undefined) {
  serveEngine(
    parentPort,
    (choice) => agentsFor(choice, realAgents, scriptedAgents),
    () => ownEnvironment(withLoginPath(process.env, process.platform)),
    (reachesHome) => fromThisComputer(reachesHome, process.env),
  ).then(
    () => process.exit(0),
    (error: unknown) => {
      process.stderr.write(`[engine] ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
