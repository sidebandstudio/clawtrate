import { describe, expect, it } from "vitest";
import { FOUND_LIMIT, foundMachines, PEERS_TEXT_LIMIT, SETTINGS_TEXT_LIMIT } from "../src/found.ts";
import { fakeTransport, settingsFiles } from "./fake.ts";

const MAIN = `# My machines
Host studio
  HostName studio.example.com
  User sam

Host *.internal !secret build-? lab
  User ops
Match host bastion exec "true"
  User jump
Host=gpu-box  # the one with the card
Host lab
Include ~/.ssh/config.d/*
`;
const INCLUDED =
  'host Studio 8080\nHOST pi-kitchen\n\tHost "quoted-box" "two words" \'single\' -oProxyCommand=x a;b\n';

/** `tailscale status --json`, as its documented shape gives it, with only the fields read and a few more. */
function peers(entries: Record<string, { DNSName: string; OS: string; Online: boolean }>) {
  return JSON.stringify({
    Version: "unstable",
    BackendState: "Running",
    Self: {
      ID: "self",
      HostName: "This Mac",
      DNSName: "this-mac.tailnet.example.",
      OS: "macOS",
      Online: true,
    },
    Peer: Object.fromEntries(
      Object.entries(entries).map(([key, peer]) => [
        key,
        { ID: key, HostName: peer.DNSName.split(".")[0], ...peer },
      ]),
    ),
  });
}

const PEERS = peers({
  "nodekey:a": { DNSName: "mini.tailnet.example.", OS: "macOS", Online: true },
  "nodekey:b": { DNSName: "pi-kitchen.tailnet.example.", OS: "linux", Online: false },
  "nodekey:c": { DNSName: "gaming-pc.tailnet.example.", OS: "windows", Online: true },
  "nodekey:d": { DNSName: "this-mac.tailnet.example.", OS: "macOS", Online: true },
});

describe("foundMachines", () => {
  it("lists plain Host names in order, once each, merged with Tailscale's peers", async () => {
    const transport = fakeTransport({ settings: settingsFiles(MAIN, INCLUDED), peers: PEERS });
    expect(await foundMachines(transport)).toEqual([
      { name: "studio", from: ["ssh"], windows: false, online: null },
      { name: "lab", from: ["ssh"], windows: false, online: null },
      { name: "gpu-box", from: ["ssh"], windows: false, online: null },
      { name: "pi-kitchen", from: ["ssh", "tailscale"], windows: false, online: null },
      { name: "quoted-box", from: ["ssh"], windows: false, online: null },
      { name: "gaming-pc", from: ["tailscale"], windows: true, online: true },
      { name: "mini", from: ["tailscale"], windows: false, online: true },
    ]);
    // Only the two texts were asked for: nothing was resolved, dialled or forwarded.
    expect(transport.calls.map((call) => call.method).sort()).toEqual([
      "peersText",
      "settingsText",
    ]);
  });

  it("carries nothing Tailscale says onto an alias that shares a short name; keeps its word otherwise", async () => {
    const both = peers({
      "nodekey:w": { DNSName: "gaming-pc.tailnet.example.", OS: "windows", Online: false },
      "nodekey:x": { DNSName: "only-tailnet.tailnet.example.", OS: "windows", Online: false },
    });
    const transport = fakeTransport({ settings: settingsFiles("Host gaming-pc\n"), peers: both });
    expect(await foundMachines(transport)).toEqual([
      { name: "gaming-pc", from: ["ssh", "tailscale"], windows: false, online: null },
      { name: "only-tailnet", from: ["tailscale"], windows: true, online: false },
    ]);
  });

  it("lists the settings alone when Tailscale is not on this computer", async () => {
    const transport = fakeTransport({ settings: settingsFiles("Host one two\n"), peers: null });
    expect((await foundMachines(transport)).map((machine) => machine.name)).toEqual(["one", "two"]);
  });

  it("parses no text over its size and no malformed status", async () => {
    const big = `Host near\n${"#".repeat(SETTINGS_TEXT_LIMIT)}`;
    for (const text of [
      "{",
      "[]",
      "null",
      '{"Peer":[]}',
      '{"Peer":{"x":{"DNSName":"-bad.tailnet.example."}}}',
      `{"Peer":{},"x":"${"y".repeat(PEERS_TEXT_LIMIT)}"}`,
    ]) {
      const transport = fakeTransport({ settings: settingsFiles(big, "Host kept\n"), peers: text });
      expect(await foundMachines(transport), text.slice(0, 40)).toEqual([
        { name: "kept", from: ["ssh"], windows: false, online: null },
      ]);
    }
  });

  it("keeps the first peers by name past the bound, not the text's order", async () => {
    const names = Array.from(
      { length: FOUND_LIMIT + 10 },
      (_, at) => `p-${String(at).padStart(3, "0")}`,
    );
    const backwards = peers(
      Object.fromEntries(
        [...names]
          .reverse()
          .map((name) => [
            name,
            { DNSName: `${name}.tailnet.example.`, OS: "linux", Online: true },
          ]),
      ),
    );
    const found = await foundMachines(fakeTransport({ settings: [], peers: backwards }));
    expect(found.map((machine) => machine.name)).toEqual(names.slice(0, FOUND_LIMIT));
  });

  it("lists at most its bound", async () => {
    const names = Array.from({ length: FOUND_LIMIT + 10 }, (_, at) => `box-${at}`);
    const many = peers(
      Object.fromEntries(
        names.map((name) => [
          name,
          { DNSName: `t${name}.tailnet.example.`, OS: "linux", Online: true },
        ]),
      ),
    );
    const transport = fakeTransport({
      settings: settingsFiles(`Host ${names.join(" ")}\n`),
      peers: many,
    });
    const found = await foundMachines(transport);
    expect(found).toHaveLength(FOUND_LIMIT);
    expect(found[0]?.name).toBe("box-0");
  });
});
