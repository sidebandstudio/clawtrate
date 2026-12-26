// The Windows upgrade trial's staging server (trial.ts): the feed's files as each case serves them,
// at the paths of the site's own, and the installer the feed names. It changes nothing on the
// machine, so apps/desktop/test/windows-trial-staging.test.ts starts it on a port of its own and
// reads it with the app's own feed reader.

import { createServer, type Server, type ServerOptions } from "node:https";
import type { Outcome } from "../../apps/desktop/packaging/windows-beta.ts";
import { WINDOWS_BETA_FEED_URL } from "../../apps/desktop/packaging/windows-feed.ts";
import { isNewer, parseVersion } from "../../apps/desktop/src/main/update/version.ts";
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
 * The first version whose app asks for `feed.signed` (#5739). A trial can start from or try an older
 * build, which knows only the two files: that is right for it, and says nothing about the one file.
 */
export const ONE_FILE_SINCE = "0.2.245";

/**
 * The case whose server has no `feed.signed`, as a site from before that file: the app must take the
 * feed and its signature from the two files beside it, through a whole upgrade.
 */
export const TWO_FILES_CASE: Outcome = "busy-upgrade";

/** What the last read of the feed asked for: a read starts at the one file, or without it at the feed. */
export function lastFeedRead(requests: readonly string[]): string[] {
  const asked = requests.filter((path) => path === ONE_FILE || TWO_FILES.includes(path));
  const one = asked.lastIndexOf(ONE_FILE);
  return asked.slice(Math.max(one < 0 ? asked.lastIndexOf(TWO_FILES[0]!) : one, 0));
}

/**
 * Whether the app that calls itself `version` read the feed in the case `name` as that version must,
 * and for the case's record: what it read and must read, why, and whether that proves the one file.
 */
export function feedReadBy(name: Outcome, version: string | null, requests: readonly string[]) {
  const read = lastFeedRead(requests);
  const running = parseVersion(version);
  const old = running !== null && isNewer(parseVersion(ONE_FILE_SINCE)!, running);
  const expected = old
    ? TWO_FILES
    : name === TWO_FILES_CASE
      ? [ONE_FILE, ...TWO_FILES]
      : [ONE_FILE];
  const ok = running !== null && read.join() === expected.join();
  let why = `builds from ${ONE_FILE_SINCE} on read the one file, and the server has it`;
  if (running === null) why = "the app gave no version, so what it must read is unknown";
  else if (old) why = `builds before ${ONE_FILE_SINCE} know only the two files`;
  else if (name === TWO_FILES_CASE)
    why = `builds from ${ONE_FILE_SINCE} on ask for the one file first, and this case's server has none`;
  return { ok, seen: { version, read, expected, why, provesOneFile: ok && read.length === 1 } };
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
