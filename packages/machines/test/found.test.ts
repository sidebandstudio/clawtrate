import { describe, expect, it, vi } from "vitest";
import {
  CODE_HOSTS,
  FOUND_LIMIT,
  foundMachines,
  PEERS_TEXT_LIMIT,
  SETTINGS_TEXT_LIMIT,
} from "../src/found.ts";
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

type Device = { DNSName: string; OS: string; Online: boolean; TailscaleIPs?: string[] };

/** `tailscale status --json`, as its documented shape gives it, with only the fields read and a few more. */
function peers(entries: Record<string, Device>, suffix?: string) {
  return JSON.stringify({
    Version: "unstable",
    BackendState: "Running",
    ...(suffix === undefined ? {} : { MagicDNSSuffix: suffix }),
    Self: {
      ID: "self",
      HostName: "This Mac",
      DNSName: "this-mac.tailnet.example.",
      TailscaleIPs: ["192.0.2.1", "2001:db8::1"],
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

/** A tailnet of the test's own, `tailnet-example.ts.net`. */
const TAILNET = "tailnet-example.ts.net";
const on = (short: string, address: string, OS = "linux", Online = true): Device => ({
  DNSName: `${short}.${TAILNET}.`,
  OS,
  Online,
  TailscaleIPs: [address],
});

async function found(settings: string, status: string | null = null, here?: string) {
  const transport = fakeTransport({ settings: settingsFiles(settings), peers: status });
  return foundMachines(transport, here === undefined ? {} : { here });
}

describe("foundMachines", () => {
  it("lists plain Host names in order, merged with Tailscale's devices, online first", async () => {
    const transport = fakeTransport({ settings: settingsFiles(MAIN, INCLUDED), peers: PEERS });
    expect(await foundMachines(transport)).toEqual([
      {
        name: "gaming-pc",
        names: ["gaming-pc", "gaming-pc.tailnet.example"],
        from: ["tailscale"],
        windows: true,
        online: true,
      },
      {
        name: "mini",
        names: ["mini", "mini.tailnet.example"],
        from: ["tailscale"],
        windows: false,
        online: true,
      },
      {
        name: "studio",
        names: ["studio", "studio.example.com"],
        from: ["ssh"],
        windows: false,
        online: null,
      },
      { name: "lab", names: ["lab"], from: ["ssh"], windows: false, online: null },
      { name: "gpu-box", names: ["gpu-box"], from: ["ssh"], windows: false, online: null },
      { name: "quoted-box", names: ["quoted-box"], from: ["ssh"], windows: false, online: null },
      {
        name: "pi-kitchen",
        names: ["pi-kitchen", "pi-kitchen.tailnet.example"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: false,
      },
    ]);
    // Only the two texts were asked for: nothing was resolved, dialled or forwarded.
    expect(transport.calls.map((call) => call.method).sort()).toEqual([
      "peersText",
      "settingsText",
    ]);
  });

  it("gives aliases that share a HostName one row, named by the first written", async () => {
    const settings = `Host attic\n  HostName 203.0.113.20\nHost loft\n  HostName 203.0.113.20.\nHost Attic-Box\n  HostName 203.0.113.20\n`;
    expect(await found(settings)).toEqual([
      {
        name: "attic",
        names: ["attic", "loft", "Attic-Box", "203.0.113.20"],
        from: ["ssh"],
        windows: false,
        online: null,
      },
    ]);
  });

  it("keeps apart names that share a HostName on different ports; no Port is 22", async () => {
    const settings = `Host vm1\n  HostName localhost\n  Port 2222\nHost vm2\n  HostName localhost\n  Port 2223\nHost vm1-again\n  HostName localhost\n  Port 2222\nHost box\n  HostName 203.0.113.20\nHost box-22\n  HostName 203.0.113.20\n  Port 22\n`;
    // A forward's target is not a name of the machine behind it.
    expect((await found(settings)).map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "vm1", names: ["vm1", "vm1-again"] },
      { name: "vm2", names: ["vm2"] },
      { name: "box", names: ["box", "box-22", "203.0.113.20"] },
    ]);
    // Another port on a tailnet device is not the device: nothing of its is carried over.
    const status = peers({ "nodekey:p": on("garden", "198.51.100.9") }, TAILNET);
    expect(await found(`Host garden-vm\n  HostName 198.51.100.9\n  Port 2222\n`, status)).toEqual([
      {
        name: "garden",
        names: ["garden", `garden.${TAILNET}`, "198.51.100.9"],
        from: ["tailscale"],
        windows: false,
        online: true,
      },
      {
        name: "garden-vm",
        names: ["garden-vm"],
        from: ["ssh"],
        windows: false,
        online: null,
      },
    ]);
  });

  it("gives a name reached through a jump host or a proxy command a row of its own", async () => {
    const settings = `Host office-pc\n  HostName 203.0.113.20\n  ProxyJump office-gw\nHost nas\n  HostName 203.0.113.20\nHost lab\n  HostName 203.0.113.20\n  ProxyCommand nc %h %p\nHost plain\n  HostName 203.0.113.20\n  ProxyJump none\n`;
    expect((await found(settings)).map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "office-pc", names: ["office-pc"] },
      { name: "nas", names: ["nas", "plain", "203.0.113.20"] },
      { name: "lab", names: ["lab"] },
    ]);
  });

  it("gives a short name and its .ts.net name one row only on the tailnet Tailscale names", async () => {
    const settings = `Host attic\nHost attic.${TAILNET}\nHost loft\n  HostName attic.${TAILNET}\n`;
    // A machine the tailnet no longer has: one row, its state not known.
    const others = peers({ "nodekey:g": on("garden", "198.51.100.3") }, TAILNET);
    expect((await found(settings, others)).find((each) => each.name === "attic")).toEqual({
      name: "attic",
      names: ["attic", `attic.${TAILNET}`, "loft"],
      from: ["ssh"],
      windows: false,
      online: null,
    });
    // Another tailnet's name is another machine.
    expect(
      (await found(`Host attic\nHost attic.elsewhere.ts.net\n`, others)).map((each) => each.name),
    ).toEqual(["garden", "attic", "attic.elsewhere.ts.net"]);
    // With no word from Tailscale, which tailnet is yours isn't known (#2387): full names are
    // compared, so a LAN name and two tailnets' names of it are three machines.
    expect((await found(settings)).map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "attic", names: ["attic"] },
      { name: `attic.${TAILNET}`, names: [`attic.${TAILNET}`, "loft"] },
    ]);
    expect(
      (
        await found(
          `Host attic\nHost a\n  HostName attic.tailnet-a.ts.net\nHost b\n  HostName attic.tailnet-b.ts.net\n`,
        )
      ).map((each) => each.name),
    ).toEqual(["attic", "a", "b"]);
  });

  it("keeps a device shared in from another tailnet apart from your own of the same short name", async () => {
    const status = peers(
      {
        "nodekey:s": {
          DNSName: "attic.elsewhere.ts.net.",
          OS: "linux",
          Online: true,
          TailscaleIPs: ["198.51.100.7"],
        },
        "nodekey:o": on("attic", "198.51.100.4", "linux", false),
      },
      TAILNET,
    );
    expect(await found(`Host attic\n`, status)).toEqual([
      {
        name: "attic.elsewhere.ts.net",
        names: ["attic.elsewhere.ts.net", "198.51.100.7"],
        from: ["tailscale"],
        windows: false,
        online: true,
      },
      {
        name: "attic",
        names: ["attic", `attic.${TAILNET}`, "198.51.100.4"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: false,
      },
    ]);
  });

  it("folds an alias whose HostName is a device's address into that device, with what Tailscale says", async () => {
    const status = peers(
      { "nodekey:p": on("garden-pc", "198.51.100.9", "windows", false) },
      TAILNET,
    );
    const settings = `Host pc\n  HostName 198.51.100.9\nHost garden-pc\n`;
    expect(await found(settings, status)).toEqual([
      {
        name: "pc",
        names: ["pc", "garden-pc", "198.51.100.9", `garden-pc.${TAILNET}`],
        from: ["ssh", "tailscale"],
        windows: true,
        online: false,
      },
    ]);
  });

  it("lists a device with no MagicDNS name by its address, or under the alias whose HostName it is", async () => {
    const bare = (address: string, Online: boolean): Device => ({
      DNSName: "",
      OS: "linux",
      Online,
      TailscaleIPs: [address, `2001:db8::${address.split(".")[3]}`],
    });
    const status = peers(
      { "nodekey:s": bare("198.51.100.7", true), "nodekey:t": bare("198.51.100.8", false) },
      TAILNET,
    );
    expect(await found(`Host shed\n  HostName 198.51.100.7\n`, status)).toEqual([
      {
        name: "shed",
        names: ["shed", "198.51.100.7", "2001:db8::7"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: true,
      },
      {
        name: "198.51.100.8",
        names: ["198.51.100.8", "2001:db8::8"],
        from: ["tailscale"],
        windows: false,
        online: false,
      },
    ]);
  });

  it("keeps apart an alias that only shares a short name with a device, and gives it nothing of the device's", async () => {
    const status = peers(
      {
        "nodekey:w": on("gaming-pc", "198.51.100.4", "windows", false),
        "nodekey:x": on("only-tailnet", "198.51.100.5", "windows", false),
      },
      TAILNET,
    );
    const settings = "Host gaming-pc\n  HostName gaming-pc.example.com\n";
    expect(await found(settings, status)).toEqual([
      {
        name: "gaming-pc",
        names: ["gaming-pc", "gaming-pc.example.com"],
        from: ["ssh"],
        windows: false,
        online: null,
      },
      // The device's short name leads to the alias's machine through ssh: it is named in full.
      {
        name: `gaming-pc.${TAILNET}`,
        names: [`gaming-pc.${TAILNET}`, "198.51.100.4"],
        from: ["tailscale"],
        windows: true,
        online: false,
      },
      {
        name: "only-tailnet",
        names: ["only-tailnet", `only-tailnet.${TAILNET}`, "198.51.100.5"],
        from: ["tailscale"],
        windows: true,
        online: false,
      },
    ]);
  });

  it("leaves out code hosts: User git, and each one listed, by name or HostName, without case", async () => {
    const hosts = [...CODE_HOSTS];
    const settings = [
      ...hosts.map((host) => `Host ${host.toUpperCase()}\n`),
      `Host work-git\n  HostName GitHub.com.\n`,
      `Host forge\n  HostName forge.example.com\n  User git\n`,
      `Host *.example.org\n  User git\n`,
      `Host code.example.org\n`,
      `Host studio\n`,
    ].join("");
    expect((await found(settings)).map((each) => each.name)).toEqual(["studio"]);
  });

  it("leaves out phones and tablets", async () => {
    const status = peers(
      {
        "nodekey:i": on("pocket", "198.51.100.6", "iOS"),
        "nodekey:a": on("tablet", "198.51.100.7", "android"),
        "nodekey:t": on("living-room", "198.51.100.8", "tvOS"),
        "nodekey:l": on("attic", "198.51.100.2"),
      },
      TAILNET,
    );
    expect((await found("", status)).map((each) => each.name)).toEqual(["attic"]);
  });

  it("orders online, then not known, then offline; the settings' order, then Tailscale's", async () => {
    const status = peers(
      {
        "nodekey:1": on("old-mini", "198.51.100.11", "macOS", false),
        "nodekey:2": on("garden", "198.51.100.12", "linux", true),
        "nodekey:3": on("attic", "198.51.100.13", "linux", true),
        "nodekey:4": on("cellar", "198.51.100.14", "linux", false),
      },
      TAILNET,
    );
    const settings = "Host old-mini\nHost lab\nHost garden\nHost shed\n";
    expect((await found(settings, status)).map((each) => [each.name, each.online])).toEqual([
      ["garden", true],
      ["attic", true],
      ["lab", null],
      ["shed", null],
      ["old-mini", false],
      ["cellar", false],
    ]);
  });

  it("names a row by the first name written for it, not Tailscale's", async () => {
    const status = peers({ "nodekey:s": on("studio", "198.51.100.20") }, TAILNET);
    const settings = `Host work\n  HostName studio.${TAILNET}\nHost studio\n`;
    expect((await found(settings, status)).map((each) => each.name)).toEqual(["work"]);
  });

  it("names a row by its first name that opens no forward of its own", async () => {
    // The app's held forward can't clear a LocalForward, and ends when that forward can't open.
    const settings = `Host dev\n  HostName 203.0.113.20\n  LocalForward 3000 localhost:3000\nHost tunnel\n  HostName 203.0.113.20\n  DynamicForward 1080\nHost box\n  HostName 203.0.113.20\nHost forwarded\n  HostName 198.51.100.4\n  RemoteForward 9000 localhost:9000\n`;
    expect((await found(settings)).map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "box", names: ["box", "dev", "tunnel", "203.0.113.20"] },
      { name: "forwarded", names: ["forwarded", "198.51.100.4"] },
    ]);
  });

  it("keeps apart names of one machine that sign in as different users", async () => {
    const status = peers({ "nodekey:a": on("attic", "198.51.100.2") }, TAILNET);
    // `reach` refuses root: the row for ada's account still works.
    const settings = `Host attic-admin\n  HostName attic.${TAILNET}\n  User root\nHost attic\n  User ada\nHost loft\n  HostName attic.${TAILNET}\n  User ada\nHost *\n  HostName %h.${TAILNET}\n`;
    expect(await found(settings, status)).toEqual([
      {
        name: "attic-admin",
        names: ["attic-admin", `attic.${TAILNET}`, "198.51.100.2"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: true,
      },
      {
        name: "attic",
        names: ["attic", "loft", `attic.${TAILNET}`, "198.51.100.2"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: true,
      },
    ]);
  });

  it("lists a name with no User with the one whose User is this computer's account", async () => {
    const settings = `Host attic\n  HostName 203.0.113.20\nHost loft\n  HostName 203.0.113.20\n  User ada\nHost admin\n  HostName 203.0.113.20\n  User other\n`;
    const rows = (localUser?: string) =>
      foundMachines({
        ...fakeTransport({ settings: settingsFiles(settings), peers: null }),
        ...(localUser === undefined ? {} : { localUser }),
      }).then((found) => found.map(({ name, names }) => ({ name, names })));
    expect(await rows("ada")).toEqual([
      { name: "attic", names: ["attic", "loft", "203.0.113.20"] },
      { name: "admin", names: ["admin", "203.0.113.20"] },
    ]);
    // A transport that doesn't say whose account this is: no User may be anyone.
    expect(await rows()).toEqual([
      { name: "attic", names: ["attic", "203.0.113.20"] },
      { name: "loft", names: ["loft", "203.0.113.20"] },
      { name: "admin", names: ["admin", "203.0.113.20"] },
    ]);
  });

  it("reads each settings text once, however many names it has", async () => {
    const texts = Array.from({ length: 8 }, (_, file) =>
      Array.from({ length: 32 }, (_, at) => `Host box-${file}-${at}\n  HostName 192.0.2.${at}\n`)
        .join("")
        .concat(`Host *\n  Port ${2200 + file}\n`),
    );
    const split = vi.spyOn(String.prototype, "split");
    try {
      await foundMachines(fakeTransport({ settings: settingsFiles(...texts), peers: null }));
      const reads = split.mock.contexts.filter((text) => texts.includes(String(text)));
      expect(reads).toHaveLength(texts.length);
    } finally {
      split.mockRestore();
    }
  });

  it("reads %h as the name; another % token keeps the name a row of its own", async () => {
    const status = peers({ "nodekey:a": on("attic", "198.51.100.2") }, TAILNET);
    const settings = `Host attic\nHost odd strange\n  HostName %r.example.com\nHost *\n  HostName %h.${TAILNET}\n`;
    expect(await found(settings, status)).toEqual([
      {
        name: "attic",
        names: ["attic", `attic.${TAILNET}`, "198.51.100.2"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: true,
      },
      { name: "odd", names: ["odd"], from: ["ssh"], windows: false, online: null },
      { name: "strange", names: ["strange"], from: ["ssh"], windows: false, online: null },
    ]);
  });

  it("reads a file included inside a Host block for that block's names only", async () => {
    const files = [
      {
        path: "/made-up/ssh/config",
        text: "Host prod\n  Include prod.conf\nHost staging\n  Include staging.conf\n",
      },
      { path: "/made-up/ssh/prod.conf", text: "HostName 192.0.2.10\n", from: { file: 0, line: 1 } },
      {
        path: "/made-up/ssh/staging.conf",
        text: "HostName 192.0.2.20\n",
        from: { file: 0, line: 3 },
      },
    ];
    const machines = await foundMachines(fakeTransport({ settings: files, peers: null }));
    expect(machines.map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "prod", names: ["prod", "192.0.2.10"] },
      { name: "staging", names: ["staging", "192.0.2.20"] },
    ]);
  });

  it("reads an included file where its Include line sits, so its HostName comes first", async () => {
    const files = [
      {
        path: "/made-up/ssh/config",
        text: "Host loft\n  HostName 192.0.2.30\nHost *\n  Include machines.conf\nHost attic\n  HostName 192.0.2.40\n",
      },
      {
        path: "/made-up/ssh/machines.conf",
        text: "Host attic\n  HostName 192.0.2.30\n",
        from: { file: 0, line: 3 },
      },
    ];
    const machines = await foundMachines(fakeTransport({ settings: files, peers: null }));
    expect(machines.map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "loft", names: ["loft", "attic", "192.0.2.30"] },
    ]);
  });

  it("keeps an included User and forward to their Host, and lists rows in ssh's order", async () => {
    const files = [
      {
        path: "/made-up/ssh/config",
        text: "Include early.conf\nHost prod-tunnel\n  Include tunnel.conf\n  HostName 192.0.2.99\nHost prod\n  HostName 192.0.2.10\n  User deploy\nHost staging\n  HostName 192.0.2.10\n",
      },
      {
        path: "/made-up/ssh/early.conf",
        text: "Host early\n  HostName 192.0.2.50\n",
        from: { file: 0, line: 0 },
      },
      {
        path: "/made-up/ssh/tunnel.conf",
        text: "HostName 192.0.2.10\nUser deploy\nLocalForward 8080 localhost:80\n",
        from: { file: 0, line: 2 },
      },
    ];
    const machines = await foundMachines(fakeTransport({ settings: files, peers: null }));
    // prod-tunnel takes tunnel.conf's HostName, read before the one below its Include, and signs
    // in as deploy, like prod, which opens no forward and so names the row.
    // staging gets neither: it keeps its own row, with no User.
    expect(machines.map(({ name, names }) => ({ name, names }))).toEqual([
      { name: "early", names: ["early", "192.0.2.50"] },
      { name: "prod", names: ["prod", "prod-tunnel", "192.0.2.10"] },
      { name: "staging", names: ["staging", "192.0.2.10"] },
    ]);
  });

  it("leaves out this computer: Tailscale's Self by any of its names, and its own host name", async () => {
    const settings = `Host me\n  HostName 192.0.2.1\nHost this-mac\nHost desk\n  HostName this-mac.tailnet.example\nHost Studio\nHost lab\n`;
    expect((await found(settings, PEERS, "studio")).map((each) => each.name)).toEqual([
      "gaming-pc",
      "mini",
      "lab",
      "pi-kitchen",
    ]);
  });

  it("knows this computer by Tailscale's Self, not by a host name another device shares", async () => {
    const status = peers(
      {
        "nodekey:m": { DNSName: "macbook-pro.tailnet.example.", OS: "macOS", Online: true },
      },
      "tailnet.example",
    );
    // This computer is Self (this-mac) to Tailscale; its own host name is the other Mac's too.
    expect((await found("", status, "MacBook-Pro")).map((each) => each.name)).toEqual([
      "macbook-pro",
    ]);
    // A machine only the settings name still goes by the host name.
    expect(
      (await found("Host macbook-pro\nHost lab\n", null, "MacBook-Pro")).map((each) => each.name),
    ).toEqual(["lab"]);
  });

  it("knows this computer with no MagicDNS name by its address; the tailnet then only from MagicDNSSuffix", async () => {
    const unnamedSelf = (suffix?: string) => {
      const status = JSON.parse(peers({ "nodekey:a": on("attic", "198.51.100.4") }, suffix));
      return JSON.stringify({ ...status, Self: { ...status.Self, DNSName: "" } });
    };
    const settings = `Host me\n  HostName 192.0.2.1\nHost attic\n`;
    expect(await found(settings, unnamedSelf(TAILNET))).toEqual([
      {
        name: "attic",
        names: ["attic", `attic.${TAILNET}`, "198.51.100.4"],
        from: ["ssh", "tailscale"],
        windows: false,
        online: true,
      },
    ]);
    // Without MagicDNSSuffix, an unnamed Self gives no tailnet, so a short name stays its own row.
    expect((await found(settings, unnamedSelf())).map(({ names }) => names)).toEqual([
      [`attic.${TAILNET}`, "198.51.100.4"],
      ["attic"],
    ]);
  });

  it("lists the settings alone when Tailscale is not on this computer", async () => {
    expect((await found("Host one two\n")).map((machine) => machine.name)).toEqual(["one", "two"]);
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
        { name: "kept", names: ["kept"], from: ["ssh"], windows: false, online: null },
      ]);
    }
  });

  it("keeps the first devices by name past the bound, not the text's order", async () => {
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

  it("keeps the settings' machines within the bound before a large tailnet's", async () => {
    const devices = Object.fromEntries(
      Array.from({ length: FOUND_LIMIT + 6 }, (_, at) => [
        `nodekey:${at}`,
        on(`device-${String(at).padStart(3, "0")}`, `100.70.1.${at}`),
      ]),
    );
    const rows = await found("Host cloud-box\n  HostName 203.0.113.7\n", peers(devices, TAILNET));
    expect(rows).toHaveLength(FOUND_LIMIT);
    expect(rows.map((each) => each.name)).toContain("cloud-box");
    // Still online first: the settings' machine, whose state isn't known, comes after them.
    expect(rows.at(-1)?.name).toBe("cloud-box");
  });

  it("counts its bound in rows, after the names are grouped", async () => {
    const settings = Array.from(
      { length: FOUND_LIMIT + 10 },
      (_, at) => `Host box-${at} alias-${at}\n  HostName 192.168.7.${at}\n`,
    ).join("");
    const rows = await found(settings);
    expect(rows).toHaveLength(FOUND_LIMIT);
    expect(rows.at(-1)).toMatchObject({
      name: `box-${FOUND_LIMIT - 1}`,
      names: [`box-${FOUND_LIMIT - 1}`, `alias-${FOUND_LIMIT - 1}`, `192.168.7.${FOUND_LIMIT - 1}`],
    });
  });
});
