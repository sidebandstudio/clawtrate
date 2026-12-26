// The program of a background engine and the launch file that starts it, for tests: a stand-in
// program in a made-up home folder, and the launch file as the engine's own `service install` writes
// it, with a stand-in for the system's service manager. Nothing here is ever loaded or started.
import {
  chmodSync,
  existsSync,
  lutimesSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { launcherFile, macServiceFile } from "../../../packages/engine/src/control-client.ts";
import { NoEngineError } from "../../../packages/engine/src/control.ts";
import { runService } from "../../../packages/engine/src/service.ts";

/** Runs `service install` for the engine at `home` with this `PATH` and environment. */
export async function installService(
  person: string,
  home: string,
  { path, env = {} }: { path: string; env?: Record<string, string> },
): Promise<void> {
  await runService({
    argv: ["install", "--home", home, "--json"],
    platform: "darwin",
    personHome: person,
    node: "/made/up/engine/node",
    entry: "/made/up/engine/engine.mjs",
    version: "1.0.0",
    path,
    env,
    unitFolder: dirname(macServiceFile(person)),
    uid: 501,
    euid: 501,
    user: "person",
    watchMs: 0,
    starter: async (command) => ({
      code: command[1] === "print" ? 113 : 0,
      stdout: "",
      stderr: "",
    }),
    ask: async () => {
      throw new NoEngineError("no socket");
    },
    stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
  });
}

/**
 * A stand-in for the program, where an install puts it: in `<root>/<version>/bin`, with the link on
 * the person's `PATH` to it. Each run writes down its arguments, its folder and its whole
 * environment, then waits for `say`, for at most 30 seconds.
 */
export function standInProgram(person: string) {
  const root = join(person, "program");
  const file = join(root, "1.0.0", "bin", "clawtrate-engine");
  const runs = join(root, "runs");
  const answer = join(root, "answer");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `#!/bin/sh
{ printf 'args'; printf ' [%s]' "$@"; printf '\\nin %s\\npid %s\\n' "$(/bin/pwd -P)" "$$"; /usr/bin/env; printf 'end\\n'; } >> '${runs}'
tries=0
while [ ! -e '${answer}' ] && [ "$tries" -lt 600 ]; do /bin/sleep 0.05; tries=$((tries + 1)); done
/bin/cat '${answer}'
/bin/mv '${answer}' '${answer}.said'
`,
  );
  chmodSync(file, 0o755);
  const link = launcherFile(person);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(file, link);
  return {
    root,
    link,
    /** Each whole run so far: its arguments, its folder and pid, and its environment. */
    runs: () =>
      (existsSync(runs) ? readFileSync(runs, "utf8") : "")
        .split("end\n")
        .slice(0, -1)
        .map((run) => {
          const [args, folder, pid, ...env] = run.trim().split("\n");
          return {
            args: args!.slice("args ".length),
            in: folder!.slice("in ".length),
            pid: Number(pid!.slice("pid ".length)),
            // What the shell itself sets.
            env: Object.fromEntries(
              env
                .map((line) => [
                  line.slice(0, line.indexOf("=")),
                  line.slice(line.indexOf("=") + 1),
                ])
                .filter(([name]) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(name!)),
            ),
          };
        }),
    /** Another version beside the one in use, whole, and kept from before an update. */
    keep: (version: string) => {
      const lib = join(root, version, "lib");
      mkdirSync(lib, { recursive: true });
      for (const name of ["node", "engine.mjs"]) writeFileSync(join(lib, name), "");
      rmSync(join(root, "previous"), { force: true });
      symlinkSync(version, join(root, "previous"));
    },
    /** The note an update left as it ended, with this version in use. */
    note: (update: object) => {
      rmSync(join(root, "current"), { force: true });
      symlinkSync("1.0.0", join(root, "current"));
      // As it was long before.
      lutimesSync(join(root, "current"), 1, 1);
      const now = Date.now();
      const said = { from: "1.0.0", begunAt: now, endedAt: now, ...update };
      writeFileSync(join(root, "last-update.json"), `${JSON.stringify(said)}\n`);
    },
    /** What the run under way prints, and ends. */
    say: (said: unknown) => {
      writeFileSync(
        `${answer}.next`,
        typeof said === "string" ? said : `${JSON.stringify(said)}\n`,
      );
      renameSync(`${answer}.next`, answer);
    },
  };
}
