// Another app process for setup-remove.test.ts: removes the install its argument names, deleting
// its data, with the app's runner, which keeps each command under a keeper. The test ends this
// process abruptly while OpenClaw's uninstall runs, or, with `slow`, while the profile's folder
// is being deleted: that delete then says it has begun and waits for the `go` file first.

import { spawn } from "node:child_process";
import { Installer } from "../../src/setup/install.ts";
import { InstallRunner } from "../../src/setup/install-runner.ts";

const { place, pins, id, accountHome, slow } = JSON.parse(process.argv[2] ?? "{}");
const DELETE = "exec /usr/bin/find . -mindepth 1 -delete";
const slowDelete = (arg: string) =>
  arg.replace(
    DELETE,
    `{ : > '${slow.running}'; n=0; until [ -e '${slow.go}' ] || [ $n -ge 400 ]; ` +
      `do sleep 0.05; n=$((n + 1)); done; ${DELETE}; }`,
  );
const runner = new InstallRunner(
  slow
    ? {
        spawn: ((program: string, args: string[], options: object) =>
          spawn(program, args.map(slowDelete), options)) as typeof spawn,
      }
    : {},
);
await new Installer({
  place,
  pins,
  run: (request, check, lock, unwatched, keeperFirst) =>
    runner.run(request, check, lock, unwatched, keeperFirst),
  personsApp: false,
  accountHome,
  env: {},
}).remove(id, false, () => {});
