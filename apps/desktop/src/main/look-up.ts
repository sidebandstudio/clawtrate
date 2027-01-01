// How the app's main process looks up a name before it connects. Node's own lookup can't be stopped
// once it runs, and the app's process can't end before it does: a quit would wait for a name that
// nobody answers, half a minute where macOS holds the app back from the local network. Electron asks
// the same system, beside the quit.

import type { ResolvedHost, ResolveHostOptions } from "electron";
import type { LookupFunction } from "node:net";

/** The `lookup` of a connection, by Electron's `net.resolveHost`. */
export const lookUpBy =
  (resolve: (host: string, options: ResolveHostOptions) => Promise<ResolvedHost>): LookupFunction =>
  (host, { all, family }, done) => {
    const fail = () =>
      done(Object.assign(new Error(`${host} was not found`), { code: "ENOTFOUND" }), "");
    const wanted = Number(String(family ?? 0).replace("IPv", ""));
    // The system alone, as Node asks it, and anew each time: a computer can have moved.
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
