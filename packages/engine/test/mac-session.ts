import { duplexPair } from "node:stream";
import { onTestFinished } from "vitest";
import type { ComputerHost } from "../src/computer.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import { linkedComputer } from "../src/mac/linked.ts";

/** Exercise both sides of the app session without starting the Mac app or a driver. */
export function viaMacSession(host: ComputerHost) {
  return linkedComputer(
    (signal) => host.perform({ action: "check" }, signal),
    () => macSocket(host),
  );
}

export function macSocket(host: ComputerHost) {
  const [engine, app] = duplexPair();
  // Mirror a Unix stream's peer EOF on a local destroy.
  engine.on("close", () => app.destroy());
  app.on("close", () => engine.destroy());
  const stop = acceptComputer(
    app,
    () => host,
    (actor) => host.activity?.(actor),
    () => {},
  );
  onTestFinished(stop);
  return engine;
}
