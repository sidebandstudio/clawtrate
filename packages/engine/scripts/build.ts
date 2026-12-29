// `pnpm engine:build`: the engine's command as one file, `dist/engine.mjs`, that a plain `node`
// runs from any folder with no `node_modules` beside it. Every package is bundled into it, the
// agents' SDK included; Node's own modules (`node:sqlite` among them) stay Node's. Nothing travels
// beside the file: the agents' programs are the person's own, found on their computer.
// `CLAWTRATE_ENGINE_VERSION` names the release; without it the file says it is an unversioned build.
// `CLAWTRATE_ENGINE_TEAM_ID` names the team whose signature an update's Node program must carry on
// macOS; without it `update` skips that check, and `--version --json` says so.
// `CLAWTRATE_ENGINE_FEED_URL` names the update feed `update` reads; without it, the release feed. A
// build given another says so in `--version`.
// `CLAWTRATE_ENGINE_PUSH_URL` names the sender that notifies a closed device; without it, the built
// engine sends no notification unless the same setting is in its environment when it runs.
// `CLAWTRATE_ENGINE_CHAT_URL` names the service between Slack or Discord and an engine, and
// `CLAWTRATE_ENGINE_DISCORD_KEY` the key Discord signs the app's commands with; without the first,
// the built engine offers neither, and nothing in its environment changes that.
// `CLAWTRATE_APPS=off` builds an engine without apps; `on`, or none, one with them.
import { computerDefines, requireOrdinaryBuild, type ComputerTrial } from "./computer-build.ts";
import { dirname, join } from "node:path";
import { build } from "vite";
import { pageDefines } from "../pages/build.ts";
import { ADDRESS_MAX_CHARS, httpsAddressProblem } from "../src/address.ts";
import { appsDefines } from "../src/apps/on.ts";
import { chatDefines } from "../src/chat/service-config.ts";
import { TEAM_ID_PATTERN, VERSION_PATTERN } from "../src/version.ts";

/** The built file's name, the same for every version. */
export const ENGINE_FILE = "engine.mjs";

/** The longest feed address a build takes. */
export const FEED_URL_LIMIT = ADDRESS_MAX_CHARS;

/** Why `value` can't be the feed's address, or undefined when it can: see `httpsAddressProblem`. */
export const feedUrlProblem = httpsAddressProblem;

/** Builds the file into `outDir` and gives its path. */
export async function buildEngine(
  outDir: string,
  version: string | undefined,
  team?: string,
  feed?: string,
  push?: string,
  proof?: ComputerTrial,
  chat?: { origin: string | undefined; discordKey: string | undefined },
  apps?: string,
): Promise<string> {
  if (proof) {
    if (
      proof.kind !== "engine-darwin" ||
      version !== proof.version ||
      !team ||
      team !== proof.team ||
      feed !== proof.origin + "/engine/feed.json" ||
      push !== undefined ||
      chat !== undefined
    )
      throw new Error("This engine does not match the private Mac trial.");
  } else requireOrdinaryBuild(process.env);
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
  const pushProblem = push === undefined ? undefined : httpsAddressProblem(push);
  if (pushProblem !== undefined) {
    throw new Error(`CLAWTRATE_ENGINE_PUSH_URL ${pushProblem}: ${JSON.stringify(push)}.`);
  }
  await build({
    configFile: false,
    root: join(import.meta.dirname, ".."),
    logLevel: "warn",
    define: {
      ...(await pageDefines()),
      ...computerDefines(team),
      ...chatDefines(chat?.origin, chat?.discordKey),
      ...appsDefines(apps),
      __CLAWTRATE_ENGINE_VERSION__: JSON.stringify(version ?? "unversioned"),
      __CLAWTRATE_ENGINE_TEAM_ID__: JSON.stringify(team ?? ""),
      __CLAWTRATE_ENGINE_FEED__: JSON.stringify(feed ?? ""),
      __CLAWTRATE_ENGINE_PUSH__: JSON.stringify(push ?? ""),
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
  requireOrdinaryBuild(process.env);
  const version = process.env.CLAWTRATE_ENGINE_VERSION?.trim() || undefined;
  const team = process.env.CLAWTRATE_ENGINE_TEAM_ID?.trim() || undefined;
  const feed = process.env.CLAWTRATE_ENGINE_FEED_URL?.trim() || undefined;
  const push = process.env.CLAWTRATE_ENGINE_PUSH_URL?.trim() || undefined;
  const out = join(dirname(import.meta.dirname), "dist");
  const chat = {
    origin: process.env.CLAWTRATE_ENGINE_CHAT_URL?.trim() || undefined,
    discordKey: process.env.CLAWTRATE_ENGINE_DISCORD_KEY?.trim() || undefined,
  };
  const apps = process.env.CLAWTRATE_APPS;
  const file = await buildEngine(out, version, team, feed, push, undefined, chat, apps);
  process.stdout.write(`${file}\n`);
}
