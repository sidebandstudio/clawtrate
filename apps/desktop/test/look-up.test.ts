// How the app looks up a name for its connections, so that a quit never waits for one
// (src/main/look-up.ts).
import dns from "node:dns";
import { createServer, type AddressInfo, type LookupFunction } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { dialSameComputer } from "../src/host/same-computer.ts";
import { lookUpBy } from "../src/main/look-up.ts";

const both = [
  { address: "2001:db8::1", family: "ipv6" as const },
  { address: "192.0.2.7", family: "ipv4" as const },
];
/** What a connection is told, as `dns.lookup` tells it. */
const told = (lookup: LookupFunction, options: object) =>
  new Promise<unknown[]>((resolve) => lookup("studio.local", options, (...each) => resolve(each)));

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
    ["studio.local", system],
    ["studio.local", system],
    ["studio.local", { ...system, queryType: "A" }],
    ["studio.local", { ...system, queryType: "AAAA" }],
  ]);
});

it("#9361: a name nobody answers for is not found", async () => {
  for (const resolve of [
    async () => ({ endpoints: [] }),
    () => Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED")),
  ])
    expect(await told(lookUpBy(resolve), {})).toMatchObject([{ code: "ENOTFOUND" }, ""]);
});

it("#9361: another computer's name is never looked up by Node, which a quit would wait for", async () => {
  const reached: string[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (bytes) => {
      reached.push(bytes[0] === 0x16 ? "tls" : "other");
      socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  // A server that listens looks its own address up: only what comes after counts.
  const node = vi.spyOn(dns, "lookup");
  onTestFinished(() => node.mockRestore());
  const resolve = vi.fn(async (_host: string) => ({
    endpoints: [{ address: "127.0.0.1", family: "ipv4" as const }],
  }));
  const dial = dialSameComputer({ home: "/nowhere", lookup: lookUpBy(resolve) });
  const { port } = server.address() as AddressInfo;
  // One paired on the local network, and one by an address of its owner's.
  const lan = { pin: "A".repeat(43), hosts: [] };
  for (const [host, kept] of [
    ["studio.local", { lan }],
    ["studio.test", undefined],
  ] as const) {
    const socket = dial(`wss://${host}:${port}/ws`, kept);
    socket.onerror = () => {};
    await new Promise<void>((done) => (socket.onclose = () => done()));
  }
  expect(reached).toEqual(["tls", "tls"]);
  expect(resolve.mock.calls.map(([host]) => host)).toEqual(["studio.local", "studio.test"]);
  expect(node).not.toHaveBeenCalled();
});
