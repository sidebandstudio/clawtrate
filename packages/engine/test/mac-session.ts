import { duplexPair } from "node:stream";
import { onTestFinished } from "vitest";
import type { ComputerHost } from "../src/computer.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import { linkedComputer } from "../src/mac/linked.ts";

/** Exercise both sides of the app session without starting the Mac app or a driver. */
type Create = (userStopped: () => void) => ComputerHost;
export function viaMacSession(host: ComputerHost, create?: Create) {
  return linkedComputer(
    (signal) => host.perform({ action: "check" }, signal),
    () => macSocket(host, create),
  );
}

export function macSocket(host: ComputerHost, create: Create = () => host) {
  const [engine, app] = duplexPair();
  // Mirror a Unix stream's peer EOF on a local destroy.
  engine.on("close", () => app.destroy());
  app.on("close", () => engine.destroy());
  const stop = acceptComputer(
    app,
    create,
    (actor) => host.activity?.(actor),
    () => {},
  );
  onTestFinished(stop);
  return engine;
}
