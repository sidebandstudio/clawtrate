// How updates look up a name, so that a quit doesn't wait for one (src/main/look-up.ts).
import dns from "node:dns";
import type { LookupFunction } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { lookUpBy } from "../src/main/look-up.ts";

const both = [
  { address: "2001:db8::1", family: "ipv6" as const },
  { address: "192.0.2.7", family: "ipv4" as const },
];
/** What a connection is told, as `dns.lookup` tells it. */
const told = (lookup: LookupFunction, options: object) =>
  new Promise<unknown[]>((resolve) => lookup("feed.test", options, (...each) => resolve(each)));

it("#9361: a name is looked up by the system beside the quit, and answered as Node answers it", async () => {
  const resolve = vi.fn(async () => ({ endpoints: both }));
  const lookup = lookUpBy(resolve);
  expect(await told(lookup, { all: true })).toEqual([
    null,
    [
      { address: "2001:db8::1", family: 6 },
      { address: "192.0.2.7", family: 4 },
    ],
  ]);
  expect(await told(lookup, {})).toEqual([null, "2001:db8::1", 6]);
  await told(lookup, { family: 4 });
  await told(lookup, { family: "IPv6" });
  const system = { source: "system", cacheUsage: "disallowed" };
  expect(resolve.mock.calls).toEqual([
    ["feed.test", system],
    ["feed.test", system],
    ["feed.test", { ...system, queryType: "A" }],
    ["feed.test", { ...system, queryType: "AAAA" }],
  ]);
});

it("#9361: a name nobody answers for is not found", async () => {
  for (const resolve of [
    async () => ({ endpoints: [] }),
    () => Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED")),
  ])
    expect(await told(lookUpBy(resolve), {})).toMatchObject([{ code: "ENOTFOUND" }, ""]);
});

it("#9361: a name on the local network, as a proxy can have, is looked up by Node, so macOS asks for Clawtrate alone", async () => {
  const found = [{ address: "192.0.2.7", family: 4 }];
  const node = vi
    .spyOn(dns, "lookup")
    .mockImplementation(((_: string, __: object, done: (...each: unknown[]) => void) =>
      done(null, found)) as never);
  onTestFinished(() => node.mockRestore());
  const resolve = vi.fn();
  const names = ["proxy.local", "Proxy.LOCAL.", "proxy"];
  for (const name of names)
    expect(
      await new Promise((done) => lookUpBy(resolve)(name, { all: true }, (...each) => done(each))),
    ).toEqual([null, found]);
  expect(node.mock.calls.map(([host]) => host)).toEqual(names);
  expect(resolve).not.toHaveBeenCalled();
});
