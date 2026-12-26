// The Windows upgrade trial's staging server (trial.ts): the feed's files as each case serves them,
// at the paths of the site's own, and the installer the feed names. It changes nothing on the
// machine, so apps/desktop/test/windows-trial-staging.test.ts starts it on a port of its own and
// reads it with the app's own feed reader.

import { createServer, type Server, type ServerOptions } from "node:https";
import type { Outcome } from "../../apps/desktop/packaging/windows-beta.ts";
import { WINDOWS_BETA_FEED_URL } from "../../apps/desktop/packaging/windows-feed.ts";
import {
  signatureAddress,
  signedFeed,
  signedFeedAddress,
} from "../../apps/desktop/src/main/update/windows-feed.ts";

export interface SignedFeed {
  feed: Buffer;
  signature: Buffer;
}

const FEED = new URL(WINDOWS_BETA_FEED_URL);
const ONE_FILE = signedFeedAddress(FEED)!.pathname;
const TWO_FILES = [FEED.pathname, signatureAddress(FEED).pathname];

/**
 * The case whose server has no `feed.signed`, as a site from before that file: the app must take the
 * feed and its signature from the two files beside it, through a whole upgrade.
 */
export const TWO_FILES_CASE: Outcome = "busy-upgrade";

/** What one read of the feed asks for in the case `name`, in order. */
export const feedRead = (name: Outcome): string[] =>
  name === TWO_FILES_CASE ? [ONE_FILE, ...TWO_FILES] : [ONE_FILE];

/** What the last read of the feed asked for: every read asks for the one file first. */
export function lastFeedRead(requests: readonly string[]): string[] {
  const asked = requests.filter((path) => path === ONE_FILE || TWO_FILES.includes(path));
  return asked.slice(Math.max(asked.lastIndexOf(ONE_FILE), 0));
}

/** The feed with one more byte, which its signature does not cover. */
export const uncovered = ({ feed, signature }: SignedFeed): SignedFeed => ({
  feed: Buffer.concat([feed, Buffer.from(" ")]),
  signature,
});

/** The staging server of the case `name`: what it answers, and the paths it was asked for. */
export function staging(name: Outcome) {
  const routes = new Map<string, Buffer>();
  const requests: string[] = [];
  return {
    routes,
    requests,
    /** Starts it on this machine alone. It answers 404 for a path it has nothing for. */
    async listen(certificate: ServerOptions, port: number): Promise<Server> {
      const server = createServer(certificate, (request, response) => {
        const path = new URL(request.url ?? "/", FEED.origin).pathname;
        requests.push(path);
        const body = routes.get(path);
        if (!body) return response.writeHead(404).end();
        response.writeHead(200, { "content-length": body.length });
        response.end(body);
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      return server;
    },
    /**
     * Serves `served` as the site serves a feed: at the feed's address, its signature beside it, and
     * both in one file unless the case goes without. `installer` is served where `at` says.
     */
    serve(served: SignedFeed, at: string, installer: Buffer) {
      routes.clear();
      routes.set(TWO_FILES[0]!, served.feed);
      routes.set(TWO_FILES[1]!, served.signature);
      if (name !== TWO_FILES_CASE) routes.set(ONE_FILE, signedFeed(served.feed, served.signature));
      routes.set(new URL(at).pathname, installer);
      requests.length = 0;
    },
  };
}
