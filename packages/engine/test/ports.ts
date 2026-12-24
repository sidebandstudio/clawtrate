// Ports for tests' own servers. Nothing here needs the test runner: the browser specs use it too.
import { createServer, type Server } from "node:net";

/** A server on `port`, or undefined when another program has it. */
export function listenOn(port: number) {
  const server = createServer();
  return new Promise<Server | undefined>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/**
 * The next hundred ports no other test process has: this one listens on the first until it ends,
 * which is how the others know. A port in it is this process's own while its engine is stopped too.
 */
async function claimHundred() {
  for (;;) {
    const first = 20_000 + (hundred++ % 100) * 100;
    const held = await listenOn(first);
    if (held === undefined) continue;
    held.unref();
    return Array.from({ length: 99 }, (_, at) => first + 1 + at);
  }
}
// Where to look first: processes that began one after the other seldom meet.
let hundred = process.pid;
let ports: Promise<number[]> | undefined;

/**
 * A port nothing listens on, another each time, and below every system's range of ports handed out
 * at random, as `DEFAULT_LAN_PORT` is. An engine lets its port go when it closes and takes it again
 * at its next start: one from that range could go to any server a test starts in between (#4261).
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const mine = (ports ??= claimHundred());
    const port = (await mine).shift();
    if (port === undefined) {
      if (ports === mine) ports = undefined;
      continue;
    }
    const server = await listenOn(port);
    if (server === undefined) continue;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
}
