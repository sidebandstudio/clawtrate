// The browser's return from T3 Code's sign-in, for a gateway on another computer
// (`T3CatchReturn` in core's t3-sign-in.ts). That gateway's callback is its own loopback address,
// which the person's browser here can't reach; so for the minutes of the window this computer
// listens on that same loopback port, takes the one request that is this attempt's return (a GET
// on that path with exactly its `state`), answers it with one line, and hands the whole address to
// the engine, which gives it to the gateway. The address carries a code: it is never logged or kept.

import { createServer } from "node:http";

const PAGE =
  '<!doctype html><meta charset="utf-8"><title>Clawtrate</title>' +
  "<p>You can close this tab and go back to Clawtrate.</p>";

/**
 * The whole address when a request is this attempt's return: a GET on the callback's own path
 * carrying exactly one `state`, the attempt's. Null for anything else, a target that can't be
 * read included: nothing a request carries can throw in the app's main process.
 */
export function readT3Return(
  target: URL,
  state: string,
  method: string | undefined,
  path: string | undefined,
): string | null {
  if (method !== "GET" || !path?.startsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(path, target.origin);
  } catch {
    return null;
  }
  if (url.origin !== target.origin || url.pathname !== target.pathname) return null;
  const states = url.searchParams.getAll("state");
  return states.length === 1 && states[0] === state ? `${target.origin}${path}` : null;
}

export function catchT3Return(
  returnTo: string,
  state: string,
  signal: AbortSignal,
): Promise<{ taken: true } | { listening: true; returned: Promise<string | null> }> {
  const target = new URL(returnTo);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1")
    return Promise.resolve({ taken: true });
  let settle: (address: string | null) => void = () => {};
  const returned = new Promise<string | null>((resolve) => {
    settle = resolve;
  });
  // Once the return came, or the attempt ended, nothing more is answered.
  let over = false;
  const server = createServer((request, response) => {
    if (over) {
      request.socket.destroy();
      return;
    }
    const address = readT3Return(target, state, request.method, request.url);
    if (address === null) {
      response.writeHead(404, { connection: "close" }).end();
      return;
    }
    over = true;
    settle(address);
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      connection: "close",
    });
    response.end(PAGE, stop);
  });
  // Every connection ends with the attempt, one begun before it ended included.
  function stop() {
    over = true;
    signal.removeEventListener("abort", stop);
    server.close();
    server.closeAllConnections();
    settle(null);
  }
  return new Promise((resolve) => {
    server.once("error", () => {
      settle(null);
      resolve({ taken: true });
    });
    // An http address with no port written is on port 80.
    server.listen(Number(target.port || 80), "127.0.0.1", () => {
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
      resolve({ listening: true, returned });
    });
  });
}
