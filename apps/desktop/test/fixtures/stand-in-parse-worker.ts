// A stand-in for the settings reader's parse worker (settings-parse.ts), written into a folder
// of the test's own. Each start adds a line to its `starts` file. `slow-once` gives no answer
// at its first start, as a worker still starting at its deadline on a busy computer, then
// parses as the real one does; `never` never answers; `real` parses as the real one does.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EXTRACT = pathToFileURL(join(import.meta.dirname, "../../src/setup/settings-extract.ts"));

export type StandInWorker = { url: URL; starts: () => number };

export function standInParseWorker(
  dir: string,
  mode: "slow-once" | "never" | "real",
): StandInWorker {
  const starts = join(dir, `parse-worker-${mode}.starts`);
  const once = join(dir, `parse-worker-${mode}.once`);
  if (mode === "slow-once") writeFileSync(once, "");
  const file = join(dir, `parse-worker-${mode}.mjs`);
  writeFileSync(
    file,
    `import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { extractSettings } from ${JSON.stringify(EXTRACT.href)};
appendFileSync(${JSON.stringify(starts)}, "start\\n");
const answer = () => parentPort.postMessage(extractSettings(workerData.text, workerData.profile));
if (${JSON.stringify(mode)} === "never") setInterval(() => {}, 1_000);
else if (existsSync(${JSON.stringify(once)})) {
  unlinkSync(${JSON.stringify(once)});
  setTimeout(answer, 60_000);
} else answer();
`,
  );
  return {
    url: pathToFileURL(file),
    starts: () => (existsSync(starts) ? readFileSync(starts, "utf8").split("\n").length - 1 : 0),
  };
}
