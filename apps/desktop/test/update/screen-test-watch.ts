// Only linked by the standalone update check. Times setting up the watch on a
// verified download, which comes between its read-backs and the installer's
// inspection, for the step log.
import { dirname } from "node:path";
import { watchUpdateFile as watch } from "../../src/main/update-file-watch.ts";
import { timeStepSync } from "./screen-test-steps.ts";

export function watchUpdateFile(path: string, changed: () => void) {
  // The file is <profile>/updates/<offer>/<name>.
  return timeStepSync(
    dirname(dirname(dirname(path))),
    "watch",
    () => watch(path, changed),
    () => "watching",
  );
}
