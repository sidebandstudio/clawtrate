// The Linux upgrade trial's staging server (trial.ts): the feed's files as the site serves them, at
// the paths of the site's own. A Linux build downloads nothing, so no package is served: a request
// for one is a failure the trial sees. It changes nothing on the machine, so
// apps/desktop/test/linux-trial.test.ts starts it on a port of its own and reads it with the
// app's own feed reader.

import { createServer, type Server, type ServerOptions } from "node:https";
import { LINUX_BETA_FEED_URL } from "../../apps/desktop/packaging/linux-feed.ts";
import {
  signatureAddress,
  signedFeed,
  signedFeedAddress,
} from "../../apps/desktop/src/main/update/windows-feed.ts";

export interface SignedFeed {
  feed: Buffer;
  signature: Buffer;
}

export const FEED = new URL(LINUX_BETA_FEED_URL);
/** The one file a Linux build reads: the signature and the feed together. */
export const ONE_FILE = signedFeedAddress(FEED)!.pathname;
/** The two files beside it, which the site serves too, for builds that read them. */
export const TWO_FILES = [FEED.pathname, signatureAddress(FEED).pathname];
/** The path the trial asks for through the system's own client, before the app starts. */
export const READY = "/linux-trial/ready";

/**
 * What the app asked of the server, apart from the list of what's new, which is read beside the
 * feed and decides nothing: a Linux build asks for the one file alone, each time it checks.
 */
export function feedReadBy(requests: readonly string[]) {
  const read = requests.filter((path) => !path.endsWith("/whats-new.json") && path !== READY);
  return { ok: read.length > 0 && read.every((path) => path === ONE_FILE), read };
}

/** The feed with one more byte, which its signature does not cover. */
export const uncovered = ({ feed, signature }: SignedFeed): SignedFeed => ({
  feed: Buffer.concat([feed, Buffer.from(" ")]),
  signature,
});

/** The staging server: what it answers, and the paths it was asked for. */
export function staging() {
  const routes = new Map<string, Buffer>();
  const requests: string[] = [];
  return {
    routes,
    requests,
    /** Starts it on this machine alone. It answers 404 for a path it has nothing for. */
    async listen(certificate: ServerOptions, port: number, host = "127.0.0.1"): Promise<Server> {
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
        server.listen(port, host, resolve);
      });
      return server;
    },
    /** Serves `served` as the site serves a feed: at the feed's address, its signature beside it, and both in one file. */
    serve(served: SignedFeed) {
      routes.clear();
      routes.set(TWO_FILES[0]!, served.feed);
      routes.set(TWO_FILES[1]!, served.signature);
      routes.set(ONE_FILE, signedFeed(served.feed, served.signature));
      requests.length = 0;
    },
  };
}
