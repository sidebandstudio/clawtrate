// `pnpm engine:build`: the engine's command as one file, `dist/engine.mjs`, that a plain `node`
// runs from any folder with no `node_modules` beside it. Every package is bundled into it, the
// agents' SDK included; Node's own modules (`node:sqlite` among them) stay Node's. Nothing travels
// beside the file: the agents' programs are the person's own, found on their computer.
// `CLAWTRATE_ENGINE_VERSION` names the release; without it the file says it is an unversioned build.
// `CLAWTRATE_ENGINE_TEAM_ID` names the team whose signature an update's Node program must carry on
// macOS; without it `update` skips that check, and `--version --json` says so.
// `CLAWTRATE_ENGINE_FEED_URL` names the update feed `update` reads; without it, the release feed. A
// build given another says so in `--version`.
import { dirname, join } from "node:path";
import { build } from "vite";
import { TEAM_ID_PATTERN, VERSION_PATTERN } from "../src/version.ts";

/** The built file's name, the same for every version. */
export const ENGINE_FILE = "engine.mjs";

/** The longest feed address a build takes. */
export const FEED_URL_LIMIT = 2048;

/**
 * Why `value` can't be the feed's address, or undefined when it can: an `https://` address of
 * ordinary URL characters, at most `FEED_URL_LIMIT` long, with a host and no user, password or
 * fragment.
 */
export function feedUrlProblem(value: string): string | undefined {
  if (value.length > FEED_URL_LIMIT) return `is longer than ${FEED_URL_LIMIT} characters`;
  if (!value.startsWith("https://")) return "is not an https:// address";
  if (!/^[A-Za-z0-9\-._~%!$&'()*+,;=:@/?]+$/.test(value)) {
    return "holds a character an address does not";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not an address";
  }
  if (url.username !== "" || url.password !== "") return "names a user or a password";
  if (url.hash !== "" || value.includes("#")) return "has a fragment";
  if (url.hostname === "") return "names no host";
  return undefined;
}

/** Builds the file into `outDir` and gives its path. */
export async function buildEngine(
  outDir: string,
  version: string | undefined,
  team?: string,
  feed?: string,
): Promise<string> {
  if (version !== undefined && !VERSION_PATTERN.test(version)) {
    throw new Error(`CLAWTRATE_ENGINE_VERSION is not a version: ${JSON.stringify(version)}.`);
  }
  if (team !== undefined && !TEAM_ID_PATTERN.test(team)) {
    throw new Error(`CLAWTRATE_ENGINE_TEAM_ID is not a team identifier: ${JSON.stringify(team)}.`);
  }
  const problem = feed === undefined ? undefined : feedUrlProblem(feed);
  if (problem !== undefined) {
    throw new Error(`CLAWTRATE_ENGINE_FEED_URL ${problem}: ${JSON.stringify(feed)}.`);
  }
  await build({
    configFile: false,
    root: join(import.meta.dirname, ".."),
    logLevel: "warn",
    define: {
      __CLAWTRATE_ENGINE_VERSION__: JSON.stringify(version ?? "unversioned"),
      __CLAWTRATE_ENGINE_TEAM_ID__: JSON.stringify(team ?? ""),
      __CLAWTRATE_ENGINE_FEED__: JSON.stringify(feed ?? ""),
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
  const feed = process.env.CLAWTRATE_ENGINE_FEED_URL?.trim() || undefined;
  const file = await buildEngine(join(dirname(import.meta.dirname), "dist"), version, team, feed);
  process.stdout.write(`${file}\n`);
}
