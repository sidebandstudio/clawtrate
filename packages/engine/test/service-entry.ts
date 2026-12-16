// Run by service-windows.test.ts as the program its own task in Task Scheduler has the launcher
// start: `serve` as `bin.ts` runs it, with the scripted agent in place of the person's own. Beside
// the home it writes `seen.json`, the names in the environment it was started with, and plays
// what the test asks for by a file there: each turn says a first line, then waits for `release`
// before it says the rest; `crash` ends it at once, without closing, as an engine ended from
// outside does, leaving its control file behind; `exit` closes it as a stop does, and it exits 0.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ScriptedAgent } from "@clawtrate/agents";
import { ownEnvironment } from "../src/real.ts";
import { runServe } from "../src/serve.ts";
import { SERVICE_ENV } from "../src/service.ts";

const [command, ...argv] = process.argv.slice(2);
if (command !== "serve" || process.env[SERVICE_ENV] !== "1") process.exit(2);
const home = argv[argv.indexOf("--home") + 1] ?? "";
const beside = (name: string) => join(dirname(home), name);
writeFileSync(
  beside("seen.json"),
  JSON.stringify({ names: Object.keys(process.env).sort(), execArgv: process.execArgv }),
);
/** Takes the file `name` beside the home, when it is there. */
const took = (name: string): boolean => {
  if (!existsSync(beside(name))) return false;
  rmSync(beside(name), { force: true });
  return true;
};
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGBREAK", "SIGHUP"] as const) {
  process.once(signal, () => stop.abort());
}
const turn = [
  { type: "say", pieces: ["Working on it."] },
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Hello from the service."] },
] as const;
const { closed } = await runServe({
  argv,
  agents: new Map([
    [
      "codex",
      new ScriptedAgent({
        turns: Array.from({ length: 8 }, () => turn),
        clock: {
          sleep: async () => {
            while (!took("release")) await sleep(100);
          },
        },
      }),
    ],
  ]),
  env: ownEnvironment(process.env),
  personHome: homedir(),
  platform: "win32",
  setUp: {
    home: homedir(),
    platform: "win32",
    start: () => {
      throw new Error("nothing is started by the service's test");
    },
    fetch: () => Promise.reject(new Error("nothing is fetched by the service's test")),
    canRun: () => false,
  },
  stdout: process.stdout,
  stop: stop.signal,
});
setInterval(() => {
  if (took("crash")) process.exit(1);
  if (took("exit")) stop.abort();
}, 250);
await closed;
process.exit(0);
