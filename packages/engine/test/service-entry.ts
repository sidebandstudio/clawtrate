// Run by service-windows.test.ts as the program its own task in Task Scheduler runs: `serve` as
// `bin.ts` runs it under the service on Windows, its environment cut down to what `service.env`
// and Windows give, with the scripted agent in place of the person's own. A crash is played: once
// a file named `crash` is beside the home, it ends at once, without closing, as an engine ended
// from outside does, and leaves its control file behind.
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { ownEnvironment } from "../src/real.ts";
import { runServe } from "../src/serve.ts";
import { applyWindowsServiceEnvironment, SERVICE_ENV } from "../src/service.ts";

const [command, ...argv] = process.argv.slice(2);
if (
  command !== "serve" ||
  process.env[SERVICE_ENV] !== "1" ||
  !applyWindowsServiceEnvironment(process.env)
) {
  process.exit(2);
}
const home = argv[argv.indexOf("--home") + 1] ?? "";
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGBREAK", "SIGHUP"] as const) {
  process.once(signal, () => stop.abort());
}
const reply = { type: "say", pieces: ["Hello from the service."] } as const;
const { closed } = await runServe({
  argv,
  agents: new Map([
    ["codex", new ScriptedAgent({ turns: Array.from({ length: 8 }, () => [reply]) })],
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
const crash = join(dirname(home), "crash");
setInterval(() => {
  if (!existsSync(crash)) return;
  rmSync(crash, { force: true });
  process.exit(1);
}, 250);
await closed;
process.exit(0);
