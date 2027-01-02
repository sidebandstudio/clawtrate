// How updates look up a name, the server's or a proxy's, before they connect. Node's own lookup
// can't be stopped once it runs, and the app's process can't end before it does: a quit would wait
// for a name that nobody answers, half a minute on a network whose name service is silent. Electron
// asks the same system, beside the quit.

import type { ResolvedHost, ResolveHostOptions } from "electron";
import dns from "node:dns";
import type { LookupFunction } from "node:net";

/** A name on the local network, or one word, which a network can make into one. */
const LOCAL = /^[^.]+\.?$|\.local\.?$/i;

/**
 * The `lookup` of a connection, by Electron's `net.resolveHost`. A local name stays with Node: macOS
 * gives the local network to each app by itself, and Electron's helper, which looks the name up,
 * counts as another app than the one the person allowed.
 */
export const lookUpBy =
  (resolve: (host: string, options: ResolveHostOptions) => Promise<ResolvedHost>): LookupFunction =>
  (host, options, done) => {
    if (LOCAL.test(host)) return dns.lookup(host, options, done);
    const { all, family } = options;
    const fail = () =>
      done(Object.assign(new Error(`${host} was not found`), { code: "ENOTFOUND" }), "");
    const wanted = Number(String(family ?? 0).replace("IPv", ""));
    // The system alone, as Node asks it, and anew each time: a server can have moved.
    resolve(host, {
      source: "system",
      cacheUsage: "disallowed",
      ...(wanted !== 0 && { queryType: wanted === 6 ? "AAAA" : "A" }),
    }).then(({ endpoints }) => {
      const found = endpoints.map((each) => ({
        address: each.address,
        family: each.family === "ipv6" ? 6 : 4,
      }));
      const [first] = found;
      if (!first) return fail();
      if (all) done(null, found);
      else done(null, first.address, first.family);
    }, fail);
  };
