// Which the desktop app runs on, and where its engine keeps its home. Read by the main process and
// by the checks that walk the app as it starts.
import { defaultServeHome } from "@clawtrate/engine/control";
import { join } from "node:path";
import type { SetupLaunch } from "../setup/sandbox.ts";

/** The app runs on its engine. Read by the packaged checks and the end-to-end config. */
export const ON_ENGINE: boolean = true;

/**
 * The engine's home. A person's own launch keeps it in the app's data folder; every other launch
 * (a development build, an automated or driven one) only in the data folder its start chose for
 * it (`desktopStartup`), never the ordinary one: without such a folder it is refused.
 */
export function engineHome(
  launch: SetupLaunch["kind"],
  launchData: string | null,
  ordinary: () => string,
): string {
  if (launch === "production") return join(ordinary(), "engine");
  if (launchData === null)
    throw new Error("An automated launch runs its engine only in a data folder of its own.");
  return join(launchData, "engine");
}

/**
 * The folder of this computer's background engine (`serve`), which the app asks where that engine
 * listens. A person's own launch looks in the person's home; every other launch only in the data
 * folder its start chose for it, as `engineHome` does, and never asks where the person's home is.
 */
export function backgroundEngineHome(
  launch: SetupLaunch["kind"],
  launchData: string | null,
  personHome: () => string,
): string {
  if (launch === "production") return defaultServeHome(personHome());
  if (launchData === null)
    throw new Error("An automated launch looks for an engine only in a data folder of its own.");
  return join(launchData, "background-engine");
}

/** The agent kinds a launch that isn't a person's own may be given for real, by name. */
const REAL_KINDS = ["codex", "claude"] as const;

/**
 * Which agents the engine gets: a person's own launch, the person's real ones; any other the
 * scripted one, with the one kind `CLAWTRATE_REAL_AGENTS` names swapped for its real one, as the
 * engine's own real-run test reads it.
 */
export type EngineAgents = "real" | "scripted" | { only: (typeof REAL_KINDS)[number] };

export function engineAgents(
  launch: SetupLaunch["kind"],
  env: Readonly<Record<string, string | undefined>>,
): EngineAgents {
  if (launch === "production") return "real";
  const only = REAL_KINDS.find((kind) => kind === env.CLAWTRATE_REAL_AGENTS);
  return only === undefined ? "scripted" : { only };
}

/**
 * Whether the engine reaches the person's own home folder: imports from it, and installs and signs
 * in to an agent's program there. Only a person's own launch; `CLAWTRATE_REAL_AGENTS` never does.
 */
export const engineReachesHome = (launch: SetupLaunch["kind"]): boolean => launch === "production";

/**
 * The app looks for this Mac's background engine as it starts and joins it (#4124). Off in every
 * build until the app has screens for what it can find.
 */
export const JOINS_THIS_MAC: boolean = false;

/** Whether this launch does so, when that is `on`: a person's own on a Mac, and never another. */
export const joinsThisMac = (
  on: boolean,
  launch: SetupLaunch["kind"],
  platform: NodeJS.Platform,
): boolean => on && launch === "production" && platform === "darwin";

/** The agents `choice` gives: each builder runs only when the choice needs what it makes. */
export function agentsFor<Adapter>(
  choice: EngineAgents,
  real: () => ReadonlyMap<string, Adapter>,
  scripted: () => ReadonlyMap<string, Adapter>,
): Map<string, Adapter> {
  if (choice === "real") return new Map(real());
  const agents = new Map(scripted());
  if (choice === "scripted") return agents;
  const adapter = real().get(choice.only);
  if (adapter !== undefined) agents.set(choice.only, adapter);
  return agents;
}
