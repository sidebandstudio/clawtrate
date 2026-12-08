// Which the desktop app runs on, and where its engine keeps its home. Read by the main process and
// by the checks that walk the app as it starts.
import { join } from "node:path";
import type { SetupLaunch } from "../setup/sandbox.ts";

/** The app runs on its engine. The gateway's path stays in the code, not taken, until it goes. */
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
