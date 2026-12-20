// Windows has no exec to replace a waiting shell. Keep the PID and IPC channel of this
// process through startup and shutdown. Losing the parent is the same as an explicit stop.
import { pathToFileURL } from "node:url";

let released = false;
if (!process.connected) process.exit(70);
process.once("disconnect", () => {
  if (!released) process.exit(70);
  // main.ts starts asynchronously. A disconnect during import must still reach its shutdown
  // handler once installed, even if the parent has gone and cannot enforce its own deadline.
  setTimeout(() => process.exit(1), 10_000).unref();
  const shutdown = () => {
    if (!process.emit("SIGTERM", "SIGTERM")) setTimeout(shutdown, 25).unref();
  };
  shutdown();
});

process.once("message", (message) => {
  if (message !== "release") process.exit(70);
  released = true;
  process.argv.splice(1, 1);
  void import(pathToFileURL(process.argv[1]!).href);
});
