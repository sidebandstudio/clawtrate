// `pnpm engine:build`: the engine's command as one file, `dist/engine.mjs`, that a plain `node`
// runs from any folder with no `node_modules` beside it. Every package is bundled into it, the
// agents' SDK included; Node's own modules (`node:sqlite` among them) stay Node's. Nothing travels
// beside the file: the agents' programs are the person's own, found on their computer.
// `CLAWTRATE_ENGINE_VERSION` names the release; without it the file says it is an unversioned build.
// `CLAWTRATE_ENGINE_TEAM_ID` names the team whose signature an update's Node program must carry on
// macOS; without it `update` skips that check, and `--version --json` says so.
import { dirname, join } from "node:path";
import { build } from "vite";
import { TEAM_ID_PATTERN, VERSION_PATTERN } from "../src/version.ts";

/** The built file's name, the same for every version. */
export const ENGINE_FILE = "engine.mjs";

/** Builds the file into `outDir` and gives its path. */
export async function buildEngine(
  outDir: string,
  version: string | undefined,
  team?: string,
): Promise<string> {
  if (version !== undefined && !VERSION_PATTERN.test(version)) {
    throw new Error(`CLAWTRATE_ENGINE_VERSION is not a version: ${JSON.stringify(version)}.`);
  }
  if (team !== undefined && !TEAM_ID_PATTERN.test(team)) {
    throw new Error(`CLAWTRATE_ENGINE_TEAM_ID is not a team identifier: ${JSON.stringify(team)}.`);
  }
  await build({
    configFile: false,
    root: join(import.meta.dirname, ".."),
    logLevel: "warn",
    define: {
      __CLAWTRATE_ENGINE_VERSION__: JSON.stringify(version ?? "unversioned"),
      __CLAWTRATE_ENGINE_TEAM_ID__: JSON.stringify(team ?? ""),
    },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: "src/bin.ts",
      outDir,
      emptyOutDir: false,
      target: "node26",
      minify: false,
      copyPublicDir: false,
      rolldownOptions: {
        output: { format: "es", entryFileNames: ENGINE_FILE, codeSplitting: false },
      },
    },
  });
  return join(outDir, ENGINE_FILE);
}

if (import.meta.main) {
  const version = process.env.CLAWTRATE_ENGINE_VERSION?.trim() || undefined;
  const team = process.env.CLAWTRATE_ENGINE_TEAM_ID?.trim() || undefined;
  const file = await buildEngine(join(dirname(import.meta.dirname), "dist"), version, team);
  process.stdout.write(`${file}\n`);
}
