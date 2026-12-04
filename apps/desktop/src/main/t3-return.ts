// The browser's return from T3 Code's sign-in, for a gateway on another computer
// (`T3CatchReturn` in core's t3-sign-in.ts). That gateway's callback is its own loopback address,
// which the person's browser here can't reach; so for the minutes of the window this computer
// listens on that same loopback port, takes one request on that one path, answers it with one
// line, and hands the whole address to the engine, which gives it to the gateway. The address
// carries a code: it is never logged or kept.

import { createServer } from "node:http";

const PAGE =
  '<!doctype html><meta charset="utf-8"><title>Clawtrate</title>' +
  "<p>You can close this tab and go back to Clawtrate.</p>";

export function catchT3Return(
  returnTo: string,
  signal: AbortSignal,
): Promise<{ taken: true } | { listening: true; returned: Promise<string | null> }> {
  const target = new URL(returnTo);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.port === "")
    return Promise.resolve({ taken: true });
  let settle: (address: string | null) => void = () => {};
  const returned = new Promise<string | null>((resolve) => {
    settle = resolve;
  });
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", target.origin).pathname;
    if (request.method !== "GET" || path !== target.pathname) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(PAGE);
    settle(`${target.origin}${request.url}`);
    stop();
  });
  const stop = () => {
    signal.removeEventListener("abort", stop);
    server.close();
    server.closeIdleConnections();
    settle(null);
  };
  return new Promise((resolve) => {
    server.once("error", () => {
      settle(null);
      resolve({ taken: true });
    });
    server.listen(Number(target.port), "127.0.0.1", () => {
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
      resolve({ listening: true, returned });
    });
  });
}
