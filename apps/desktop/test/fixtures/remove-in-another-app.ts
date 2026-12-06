// Another app process for setup-remove.test.ts: removes the install its argument names, deleting
// its data, with the app's runner, which keeps each command under a keeper. The test ends this
// process abruptly while OpenClaw's uninstall runs.

import { Installer } from "../../src/setup/install.ts";
import { InstallRunner } from "../../src/setup/install-runner.ts";

const { place, pins, id, accountHome } = JSON.parse(process.argv[2] ?? "{}");
const runner = new InstallRunner();
await new Installer({
  place,
  pins,
  run: (request, check, lock, unwatched, keeperFirst) =>
    runner.run(request, check, lock, unwatched, keeperFirst),
  personsApp: false,
  accountHome,
  env: {},
}).remove(id, false, () => {});
