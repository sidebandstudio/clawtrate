import {
  computerDefines,
  requireOrdinaryBuild,
} from "../../packages/engine/scripts/computer-build.ts";
import { appsDefines } from "../../packages/engine/src/apps/on.ts";
import { desktopEntries } from "./packaging/desktop-vite.ts";
import { linkTeam } from "./packaging/signing.ts";
import { defineConfig } from "electron-vite";
import { engineDefines, updateDefines, withCommit } from "./packaging/update-defines.ts";

requireOrdinaryBuild(process.env);
const buildEnv = withCommit(process.env, process.cwd());

// OpenCode and any other agent a released build doesn't offer yet, offered by the engine of a
// development run (`electron-vite dev` with CLAWTRATE_OFFER_UNRELEASED=1) and never by a build:
// any build fixes the switch off, so a packaged app carries no way to turn it on. A development
// run is the one whose command is `dev`: the word anywhere else, as in `build --mode dev`, is not.
const offerUnreleased = (command: "build" | "serve"): Record<string, string> => ({
  __CLAWTRATE_OFFER_UNRELEASED__: JSON.stringify(
    command === "serve" && process.env.CLAWTRATE_OFFER_UNRELEASED === "1",
  ),
});

const entries = await desktopEntries();
export default defineConfig({
  main: {
    ...entries.main,
    // The update feed's address and the build's own release date, fixed here
    // for the update engine; docs/decisions.md, "Updates and release signing".
    // The commit, for support, is this checkout's unless the build names one.
    // The bundled engine's version and team, and the engine package the release ships, come
    // from the build's environment (update-defines.ts, `engineDefines`).
    define: {
      ...entries.main?.define,
      ...computerDefines(linkTeam(buildEnv)),
      ...updateDefines(buildEnv, new Date()),
      ...engineDefines(buildEnv),
      // Whether the bundled engine has apps (packages/engine/src/apps/on.ts).
      ...appsDefines(buildEnv.CLAWTRATE_APPS),
      ...offerUnreleased(process.argv[2] === "dev" ? "serve" : "build"),
    },
  },
  preload: { ...entries.preload },
  renderer: { ...entries.renderer },
});
