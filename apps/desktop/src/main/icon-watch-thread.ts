// The thread beside the one that makes the menu bar icon (icon-watch.ts). It goes on while that one
// stands in macOS's call.
import { writeFileSync } from "node:fs";
import { workerData } from "node:worker_threads";
import type { IconWatch } from "./icon-watch.ts";
import { openAfterQuit } from "./open-after-quit.ts";

/** Far more than an icon takes, a third of a second at most on a busy Mac. */
const WAITS = 10;

const {
  made,
  app,
  mark,
  closed,
  step = 1000,
  open,
} = workerData as IconWatch & {
  made: Int32Array;
};
// Single seconds, not ten at once: a Mac that slept meanwhile has used up one of them.
let waits = 0;
while (waits < WAITS && Atomics.wait(made, 0, 0, step) === "timed-out") waits++;
// An icon that comes from here on finds the app's end claimed, and waits for it (`makeIcon`).
if (waits === WAITS && Atomics.compareExchange(made, 0, 0, 2) === 0) {
  let opens = false;
  try {
    // First the mark: without it the next start would make the icon too, and could stand again.
    writeFileSync(mark, `stood ${Date.now()}${closed ? " closed" : ""}`, { mode: 0o600 });
    opens = openAfterQuit(app, process.pid, open);
  } catch {
    // Not ended, as nothing would open it again as it should.
  }
  // The main thread takes no polite end. The engine's process ends with this one, as after a crash,
  // and no bot is at work in it.
  if (opens) process.kill(process.pid, "SIGKILL");
  else {
    Atomics.store(made, 0, 1);
    Atomics.notify(made, 0);
  }
}
