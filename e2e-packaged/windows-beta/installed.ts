// The Windows beta build's check of the installed app (.github/workflows/windows-beta.yml), before
// anything attests the installer. Run only on a disposable Windows runner: it installs the exact
// installer for this user, starts the installed app with a data folder of its own, and requires it
// to say it is on Beta, reading the Windows Beta feed's host alone, at <version>, with its engine
// at the same version, and with apps on or off as --apps says. It writes what the app said to <out>
// as JSON, and to the step's outputs as `facts`.
//
//   node e2e-packaged/windows-beta/installed.ts --installer <exe> --version <version> --apps on|off --out <file>

import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appsAskedOff } from "../../packages/engine/src/apps/on.ts";
import { WINDOWS_BETA_FEED_URL } from "../../apps/desktop/packaging/windows-feed.ts";
import { facts, hasApps, install, launch, stop } from "./app.ts";

const { values } = parseArgs({
  options: {
    installer: { type: "string" },
    version: { type: "string" },
    apps: { type: "string", default: "on" },
    out: { type: "string" },
  },
});
if (!values.installer || !values.version || !values.out)
  throw new Error("--installer, --version and --out are required");
const version = values.version;
const appsOff = appsAskedOff(values.apps);

const installed = install(values.installer);
console.log(`installed ${installed.displayVersion} in ${installed.location}`);
const running = await launch(
  installed.location,
  mkdtempSync(join(tmpdir(), "clawtrate-installed-")),
);
let said: Awaited<ReturnType<typeof facts>>;
let apps: boolean;
try {
  said = await facts(running.page);
  apps = await hasApps(running.page);
} finally {
  stop(running);
}
console.log(`the installed app says ${JSON.stringify(said)}`);
writeFileSync(
  values.out,
  JSON.stringify({ ...said, location: installed.location }, null, 2) + "\n",
);
const feedHost = new URL(WINDOWS_BETA_FEED_URL).hostname;
const problems = [
  installed.displayVersion !== version && `its uninstall entry names ${installed.displayVersion}`,
  said.version !== version && `it runs ${said.version}`,
  said.engineVersion !== version && `its engine runs ${said.engineVersion}`,
  (said.track !== "nightly" || said.feedHost !== feedHost) &&
    `it reads ${said.feedHost} on ${said.track}, not Beta at ${feedHost} alone`,
  apps === appsOff && `its engine has apps ${apps ? "on" : "off"}`,
].filter(Boolean);
if (problems.length)
  throw new Error(`The installed app is not Beta ${version}: ${problems.join("; ")}.`);
const line = `facts=${JSON.stringify({ version: said.version, engineVersion: said.engineVersion, track: said.track, feedHost: said.feedHost })}\n`;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
