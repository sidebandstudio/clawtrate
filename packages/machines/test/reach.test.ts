import { describe, expect, it } from "vitest";
import {
  KNOWN_HOSTS_FILES_LIMIT,
  placeOf,
  reach,
  readResolved,
  SSH_PHRASES,
  TRUE_COMMAND,
} from "../src/reach.ts";
import type { Answer } from "../src/transport.ts";
import { fakeTransport, type Table } from "./fake.ts";

const FILES =
  "userknownhostsfile ~/.ssh/known_hosts ~/.ssh/known_hosts2\nglobalknownhostsfile /etc/ssh/ssh_known_hosts /etc/ssh/ssh_known_hosts2\n";
const RESOLVED = `user sam\nhostname studio.example.com\nport 22\nbatchmode no\n${FILES}`;
const KNOWN_FILES = [
  "~/.ssh/known_hosts",
  "~/.ssh/known_hosts2",
  "/etc/ssh/ssh_known_hosts",
  "/etc/ssh/ssh_known_hosts2",
];
const ALL_GOOD: Table = {
  resolve: { stdout: RESOLVED },
  known: { code: 0 },
  run: { [TRUE_COMMAND]: { code: 0 } },
};
/** ssh's own failure, with `stderr`, and the known-hosts lookup's answer. */
const failing = (
  stderr: string,
  known: Partial<Answer> = { code: 0 },
  resolve = RESOLVED,
): Table => ({
  resolve: { stdout: resolve },
  known,
  run: { [TRUE_COMMAND]: { code: 255, stderr } },
});
/** ssh's own words for a host that none of the known hosts name. */
const UNKNOWN =
  "No ED25519 host key is known for box and you have requested strict checking.\r\nHost key verification failed.\r\n";
const withRun = (run: Partial<Answer>): Table => ({ ...ALL_GOOD, run: { [TRUE_COMMAND]: run } });
const methods = (transport: ReturnType<typeof fakeTransport>) =>
  transport.calls.map((call) => call.method);

describe("placeOf", () => {
  it("#3873: says where ssh goes for a name without going there, and nothing when ssh can't say", async () => {
    const transport = fakeTransport({ resolve: { stdout: RESOLVED } });
    expect(await placeOf(transport, "studio")).toEqual({
      ...{ user: "sam", hostName: "studio.example.com", port: 22 },
    });
    expect(methods(transport)).toEqual(["resolve"]);
    for (const resolve of [{ code: 255 }, { code: null, timedOut: true }, { stdout: "" }])
      expect(await placeOf(fakeTransport({ resolve }), "studio")).toBeNull();
    const none = fakeTransport({});
    expect(await placeOf(none, "-studio")).toBeNull();
    expect(none.calls).toEqual([]);
  });
});

describe("reach", () => {
  it("#2195: says a box can't be reached in the words Windows' ssh has for it", async () => {
    for (const why of [
      "Connection refused",
      "Connection timed out",
      "Host is unreachable",
      "Network unreachable",
    ]) {
      const said = `ssh: connect to host studio.example.com port 22: ${why}\r\r\n`;
      expect(await reach(fakeTransport(failing(said)), "studio"), why).toEqual({
        state: "unreachable",
      });
    }
  });

  it("#6066: keeps the network error on Windows when ssh-keygen is missing", async () => {
    const missing = { code: null, missing: true } as const;
    const said = "ssh: connect to host box port 22: Network unreachable\r\r\n";
    const transport = fakeTransport(failing(said, missing));
    expect(await reach(transport, "box")).toEqual({ state: "unreachable" });
    for (const other of [
      UNKNOWN,
      "Host key for box has changed.\r\nHost key verification failed.\r\n",
      "Permission denied (publickey).\r\n",
    ]) {
      const mixed = fakeTransport(failing(other + said, missing));
      expect(await reach(mixed, "box")).toEqual({ state: "ssh-failed" });
    }
  });

  it("#6066: ignores network errors in a sign-in banner when ssh-keygen is missing", async () => {
    const missing = { code: null, missing: true } as const;
    const banner = "Connection refused outside office hours.\r\r\n";
    for (const line of [
      "Connection closed by box port 22",
      "ssh: connect to host box port 22: Bad configuration",
    ]) {
      const transport = fakeTransport(failing(banner + line + "\r\r\n", missing));
      expect(await reach(transport, "box")).toEqual({ state: "ssh-failed" });
    }
  });

  it("reaches a box the settings know, as their user, without a lookup", async () => {
    const transport = fakeTransport(ALL_GOOD);
    expect(await reach(transport, "studio")).toEqual({
      state: "reached",
      user: "sam",
      hostName: "studio.example.com",
      port: 22,
    });
    // The lookup never gates the dial: `known` is not called when `true` succeeds.
    expect(methods(transport)).toEqual(["resolve", "run"]);
    expect(transport.calls[0]?.args[0]).toBe("studio");
    expect(transport.calls[1]?.args.slice(0, 2)).toEqual(["studio", "true"]);
  });

  it("refuses a root user and calls nothing after", async () => {
    const transport = fakeTransport({
      ...ALL_GOOD,
      resolve: { stdout: "user root\nhostname box\nport 22\n" },
    });
    expect(await reach(transport, "box")).toEqual({ state: "root" });
    expect(methods(transport)).toEqual(["resolve"]);
  });

  it("#5442: looks the host up only when ssh fails: a host that is not known", async () => {
    const transport = fakeTransport(failing(UNKNOWN, { code: 1 }));
    expect(await reach(transport, "sam@studio")).toEqual({ state: "host-unknown" });
    expect(methods(transport)).toEqual(["resolve", "run", "known"]);
    expect(transport.calls[2]?.args.slice(0, 3)).toEqual(["studio.example.com", 22, KNOWN_FILES]);
  });

  it("looks the host up by its port, or by its key alias alone", async () => {
    const other = fakeTransport(
      failing("", { code: 1 }, `user sam\nhostname box\nport 2222\n${FILES}`),
    );
    await reach(other, "box");
    expect(other.calls[2]?.args.slice(0, 2)).toEqual(["box", 2222]);
    const alias = fakeTransport(
      failing("", { code: 1 }, `user sam\nhostname box\nport 2222\nhostkeyalias lab-key\n`),
    );
    await reach(alias, "box");
    expect(alias.calls[2]?.args.slice(0, 3)).toEqual(["lab-key", 22, []]);
  });

  it("says unreachable for a name that does not resolve, before any lookup", async () => {
    for (const stderr of [
      "ssh: Could not resolve hostname nowhere: nodename nor servname provided, or not known\r\n",
      "ssh: Could not resolve hostname nowhere: Name or service not known\r\n",
    ]) {
      const transport = fakeTransport(failing(stderr, { code: 1 }));
      expect(await reach(transport, "nowhere"), stderr).toEqual({ state: "unreachable" });
      expect(methods(transport)).toEqual(["resolve", "run"]);
    }
  });

  it("says key-not-kept, with no command, when the settings keep no key in the known hosts", async () => {
    for (const files of [
      "userknownhostsfile /dev/null\nglobalknownhostsfile /etc/ssh/ssh_known_hosts\n",
      "userknownhostsfile none\nglobalknownhostsfile /etc/ssh/ssh_known_hosts\n",
      "userknownhostsfile /dev/null ~/.ssh/known_hosts\n",
    ]) {
      const transport = fakeTransport(
        failing(UNKNOWN, { code: 1 }, `user sam\nhostname box\nport 22\n${files}`),
      );
      expect(await reach(transport, "box"), files).toEqual({ state: "key-not-kept" });
    }
    // A first file that keeps keys: one can be added there.
    const kept = fakeTransport(
      failing(
        UNKNOWN,
        { code: 1 },
        "user sam\nhostname box\nport 22\nuserknownhostsfile ~/.ssh/known_hosts /dev/null\n",
      ),
    );
    expect(await reach(kept, "box")).toEqual({ state: "host-unknown" });
  });

  it("says key-not-kept for a loopback host whose own settings skip its key check", async () => {
    const loopback = ["localhost", ["127", "0", "0", "1"].join("."), "::1"];
    const settings = (hostName: string, more: string) =>
      `user sam\nhostname ${hostName}\nport 2222\n${FILES}${more}`;
    for (const hostName of loopback) {
      // The person's own value, as `resolve` (run with no forced option) gives it.
      const skips = fakeTransport(
        failing(UNKNOWN, { code: 1 }, settings(hostName, "nohostauthenticationforlocalhost yes\n")),
      );
      expect(await reach(skips, "vm"), hostName).toEqual({ state: "key-not-kept" });
      for (const more of [
        "nohostauthenticationforlocalhost no\n",
        "",
        "nohostauthenticationforlocalhost yes\nhostkeyalias vm-key\n",
      ]) {
        const checks = fakeTransport(failing(UNKNOWN, { code: 1 }, settings(hostName, more)));
        expect(await reach(checks, "vm"), `${hostName} ${more}`).toEqual({ state: "host-unknown" });
      }
    }
    // Reached through a jump host or a proxy command, ssh checks the key after all.
    for (const proxy of ["proxyjump jump.example.com\n", "proxycommand nc %h %p\n"]) {
      const proxied = fakeTransport(
        failing(
          // About this computer, not the one on the way.
          UNKNOWN.replace("for box", "for [localhost]:2222"),
          { code: 1 },
          settings("localhost", `nohostauthenticationforlocalhost yes\n${proxy}`),
        ),
      );
      expect(await reach(proxied, "vm"), proxy).toEqual({ state: "host-unknown" });
    }
    // `none` is no proxy.
    const direct = fakeTransport(
      failing(
        UNKNOWN,
        { code: 1 },
        settings(
          "localhost",
          "nohostauthenticationforlocalhost yes\nproxyjump none\nproxycommand none\n",
        ),
      ),
    );
    expect(await reach(direct, "vm")).toEqual({ state: "key-not-kept" });
    // Not a loopback host: the setting does not apply to it.
    const remote = fakeTransport(
      failing(
        UNKNOWN,
        { code: 1 },
        settings("studio.example.com", "nohostauthenticationforlocalhost yes\n"),
      ),
    );
    expect(await reach(remote, "studio")).toEqual({ state: "host-unknown" });
  });

  it("tells each of ssh's listed phrases apart for a known host", async () => {
    for (const { phrase, state } of SSH_PHRASES) {
      const stderr = `ssh: connect to host box port 22: ${phrase}\r\n`;
      expect(await reach(fakeTransport(failing(stderr)), "box"), phrase).toEqual({ state });
    }
    const denied = "sam@box: Permission denied (publickey,keyboard-interactive).\r\n";
    expect(await reach(fakeTransport(failing(denied)), "box")).toEqual({ state: "sign-in-failed" });
  });

  describe("Add a computer after SSH refused a key", () => {
    const first = "SHA256:" + "A".repeat(43);
    const second = "SHA256:" + "B".repeat(43);
    const identity = {
      line: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
      file: "studio.pub",
    };
    const add = async (
      methods: string,
      offers: string[],
      end = "",
      who = "sam@studio.example.com",
    ) => {
      const stderr = [
        "debug1: Next authentication method: publickey",
        ...offers.map(
          (fingerprint) => "debug1: Offering public key: example ED25519 " + fingerprint,
        ),
        "debug1: No more authentication methods to try.",
        who + ": Permission denied (" + methods + ").",
        end,
      ].join("\r\n");
      const transport = fakeTransport({ ...ALL_GOOD, triedKeys: { code: 255, stderr } });
      const requests: { fingerprint: string; agent: boolean | undefined }[] = [];
      transport.publicIdentity = async (settings, fingerprint, _call, agent) => {
        expect(settings).toBe(RESOLVED);
        requests.push({ fingerprint, agent });
        return identity;
      };
      const result = await reach(transport, "studio", { forAdd: true });
      expect(transport.calls.map((call) => call.method)).toEqual(["resolve", "triedKeys", "known"]);
      return { result, requests };
    };

    it("#8738: a computer taking only keys gets the first of several offers on the original attempt", async () => {
      expect(await add("publickey", [first + " explicit agent", second])).toEqual({
        result: { state: "sign-in-failed", why: "keys-only", user: "sam", identity },
        requests: [{ fingerprint: first, agent: true }],
      });
    });

    it("#8738: another accepted method keeps the ordinary retry without looking up a key", async () => {
      for (const methods of ["publickey,password", "keyboard-interactive,publickey"])
        expect(await add(methods, [first])).toEqual({
          result: { state: "sign-in-failed", why: "other-methods" },
          requests: [],
        });
    });

    it("#8738: no offered key leaves Add with a code and no public line", async () => {
      expect(await add("publickey", [])).toEqual({
        result: { state: "sign-in-failed", why: "keys-only", identity: "none" },
        requests: [],
      });
    });

    it("#8738: an unverified first offer never substitutes a later key", async () => {
      expect(await add("publickey", ["unreadable", second])).toEqual({
        result: { state: "sign-in-failed", why: "keys-only", identity: "unavailable" },
        requests: [],
      });
    });

    it("#8738: Add keeps a locked key's advice without a second sign-in", async () => {
      const transport = fakeTransport({
        ...ALL_GOOD,
        triedKeys: {
          code: 255,
          stderr: [
            "debug1: Server accepts key: example",
            "debug1: No more authentication methods to try.",
            "sam@studio.example.com: Permission denied (publickey).",
          ].join("\n"),
        },
      });
      expect(await reach(transport, "studio", { forAdd: true })).toEqual({
        state: "sign-in-failed",
        why: "passphrase",
      });
      expect(methods(transport)).toEqual(["resolve", "triedKeys", "known"]);
    });

    it("#8738: a banner or a jump host's refusal cannot choose a key", async () => {
      for (const reply of [
        await add("publickey", [first], "Connection closed"),
        await add("publickey", [first], "", "sam@gate"),
      ])
        expect(reply).toEqual({ result: { state: "sign-in-failed" }, requests: [] });
    });
  });

  describe("a refused sign-in on a Mac or Windows", () => {
    const DENIED = "sam@box: Permission denied (publickey).\r\n";
    const KEY = "C:\\\\Users\\\\sam/.ssh/id_ed25519";
    const OFFERED = `debug1: Offering public key: ${KEY} ED25519 SHA256:abc`;
    const ACCEPTED = `debug1: Server accepts key: ${KEY} ED25519 SHA256:abc`;
    const SIGNING = [
      "debug3: sign_and_send_pubkey: using publickey-hostbound-v00@openssh.com with ED25519 SHA256:abc",
      "debug3: sign_and_send_pubkey: signing using ssh-ed25519 SHA256:abc",
    ];
    const NEXT = ["debug2: we did not send a packet, disable method"];
    const DONE = "debug1: No more authentication methods to try.";
    const GOES_ON = "debug1: Authentications that can continue: publickey";
    const OTHER = "debug1: Trying private key: C:\\\\Users\\\\sam/.ssh/id_rsa";
    const tried = (...lines: string[]) => ({
      code: 255,
      stderr: `${lines.join("\r\n")}\r\n${DENIED}`,
    });
    const asked = async (triedKeys: Partial<Answer>) => {
      const transport = fakeTransport({ ...failing(DENIED), triedKeys });
      const result = await reach(transport, "box");
      expect(methods(transport)).toEqual(["resolve", "run", "known", "triedKeys"]);
      return result;
    };

    it("#5657: says a key needs its passphrase when the computer takes it and ssh goes on without it", async () => {
      const locked = { state: "sign-in-failed", why: "passphrase" };
      expect(await asked(tried(OFFERED, ACCEPTED, ...SIGNING, ...NEXT, DONE))).toEqual(locked);
      expect(await asked(tried(OFFERED, ACCEPTED, ...SIGNING, OTHER, ...NEXT, DONE))).toEqual(
        locked,
      );
      // OpenSSH 8.1, which Windows 10 may have, says less.
      expect(await asked(tried(OFFERED, ACCEPTED, OFFERED, GOES_ON, DONE))).toEqual(locked);
    });

    it("#7863: says a key needs its passphrase after a Mac's ssh looked for it in the keychain", async () => {
      // Its query is one message over several lines, as `ssh` writes it: only its end has a `\r`.
      const file = "/keys/id_ed25519";
      const query = [
        "debug3: Search for item with query: {",
        `    acct = "${file}";`,
        '    agrp = "com.apple.ssh.passphrases";',
        "    class = genp;",
        `    labl = "SSH: ${file}";`,
        "    nleg = 1;",
        '    "r_Data" = 1;',
        "    svce = OpenSSH;",
        '    "u_AuthUI" = "u_AuthUIF";',
        "}",
      ].join("\n");
      const none = "debug2: Passphrase not found in the keychain.";
      const looked = (...then: string[]) =>
        asked(tried(OFFERED, ACCEPTED, ...SIGNING, query, ...then));
      expect(await looked(none, ...NEXT, DONE)).toEqual({
        state: "sign-in-failed",
        why: "passphrase",
      });
      // It had the passphrase, and the computer refused the signature.
      expect(await looked("debug2: using passphrase from keychain", GOES_ON, DONE)).toEqual({
        state: "sign-in-failed",
      });
    });

    it("#5657: claims nothing of a key when ssh can't tell, or says something else became of it", async () => {
      for (const [what, answer] of [
        ["a key it doesn't take", tried(OFFERED, GOES_ON, DONE)],
        ["a key that is never offered", tried(OTHER, ...NEXT, DONE)],
        ["a signature it refused", tried(OFFERED, ACCEPTED, ...SIGNING, GOES_ON, DONE)],
        [
          "an agent that said no",
          tried(OFFERED, ACCEPTED, 'sign_and_send_pubkey: signing failed for ED25519 "x"', DONE),
        ],
        [
          "a file that is gone from its usual place",
          tried(
            OFFERED,
            ACCEPTED,
            ...SIGNING,
            `debug3: no such identity: ${KEY}: No such file`,
            DONE,
          ),
        ],
        [
          "a file that is gone, which the settings name",
          tried(OFFERED, ACCEPTED, ...SIGNING, `no such identity: ${KEY}: No such file`, DONE),
        ],
        [
          "a file that went as it was read",
          tried(OFFERED, ACCEPTED, `debug2: Load key "${KEY}": No such file`, ...NEXT, DONE),
        ],
        [
          "a file others can read",
          tried(OFFERED, ACCEPTED, "Permissions for 'x' are too open.", DONE),
        ],
        ["words that stop there", { code: 255, stderr: ACCEPTED }],
        ["a second try that got in", { ...tried(OFFERED, ACCEPTED, DONE), code: 0 }],
        ["one cut short", { ...tried(OFFERED, ACCEPTED, DONE), code: null, cut: true }],
        ["one out of time", { ...tried(OFFERED, ACCEPTED, DONE), code: null, timedOut: true }],
      ] as const)
        expect(await asked(answer), what).toEqual({ state: "sign-in-failed" });
    });

    it("#7863: doesn't ask for a touch or an agent's yes again after one that didn't come", async () => {
      for (const why of [
        ' for ED25519 "/keys/id_ed25519" from agent: agent refused operation',
        ' for ED25519-SK "/keys/id_ed25519_sk": device not found',
        // OpenSSH 8.1, which Windows 10 may have.
        ": agent refused operation",
      ]) {
        const declined = fakeTransport({
          ...failing(`sign_and_send_pubkey: signing failed${why}\r\n${DENIED}`),
          triedKeys: tried(OFFERED, ACCEPTED, ...SIGNING, ...NEXT, DONE),
        });
        expect(await reach(declined, "box"), why).toEqual({ state: "sign-in-failed" });
        expect(methods(declined), why).toEqual(["resolve", "run", "known"]);
      }
    });

    it("#5657: asks about the keys only after a refused sign-in", async () => {
      const refused = fakeTransport({
        ...failing("ssh: connect to host box port 22: Connection refused\r\n"),
        triedKeys: tried(OFFERED, ACCEPTED, DONE),
      });
      expect(await reach(refused, "box")).toEqual({ state: "unreachable" });
      expect(methods(refused)).toEqual(["resolve", "run", "known"]);
    });
  });

  it("#5657: says this computer has no ssh when the transport found none, and not when it couldn't start it", async () => {
    const none = fakeTransport({ resolve: { code: null, missing: true } });
    expect(await reach(none, "box")).toEqual({ state: "ssh-failed", why: "no-ssh" });
    expect(methods(none)).toEqual(["resolve"]);
    const unstarted = fakeTransport({ resolve: { code: null } });
    expect(await reach(unstarted, "box")).toEqual({ state: "ssh-failed" });
  });

  it("F-716: reads none of Tailscale SSH's banner as ssh's own words, and ssh's lines after it", async () => {
    // At LogLevel=INFO the banner reaches stderr; these lines hold phrases only to prove they are skipped.
    const banner = [
      "# Tailscale SSH requires an additional check.",
      "# To authenticate, visit: https://login.tailscale.com/a/0example1",
      "# Permission denied, Connection refused or Could not resolve hostname until then.",
      "",
    ].join("\r\n");
    const closed = `${banner}Connection closed by 192.0.2.10 port 22\r\n`;
    expect(await reach(fakeTransport(failing(closed)), "box")).toEqual({ state: "ssh-failed" });
    const denied = `${banner}sam@box: Permission denied (publickey).\r\n`;
    expect(await reach(fakeTransport(failing(denied)), "box")).toEqual({ state: "sign-in-failed" });
  });

  it("#3873: says a known host's key was refused, as when it changed, with the line that forgets it", async () => {
    // The host is among the known ones (`ssh-keygen -F` finds it): its key now isn't the one kept.
    const changed = "Host key for box has changed.\nHost key verification failed.\n";
    expect(await reach(fakeTransport(failing(changed)), "box")).toEqual({
      state: "ssh-failed",
      hostKey: true,
      forget: "ssh-keygen -R studio.example.com",
    });
  });

  it("says ssh-failed for any other failure of ssh, a failed lookup, and a cut answer", async () => {
    const other = "kex_exchange_identification: Connection closed by remote host";
    expect(await reach(fakeTransport(failing(other)), "box")).toEqual({ state: "ssh-failed" });
    expect(await reach(fakeTransport(failing("")), "box")).toEqual({ state: "ssh-failed" });
    for (const known of [{ code: 2 }, { code: null, timedOut: true }]) {
      expect(await reach(fakeTransport(failing("Permission denied", known)), "box")).toEqual({
        state: "ssh-failed",
      });
    }
    for (const run of [{ code: null }, { code: null, cut: true, stderr: "Permission denied" }]) {
      const transport = fakeTransport(withRun(run));
      expect(await reach(transport, "box"), JSON.stringify(run)).toEqual({ state: "ssh-failed" });
      expect(methods(transport)).toEqual(["resolve", "run"]);
    }
  });

  it("says unreachable when the transport's time runs out", async () => {
    const transport = fakeTransport(
      withRun({ code: null, timedOut: true, stderr: "Permission denied" }),
    );
    expect(await reach(transport, "box")).toEqual({ state: "unreachable" });
    expect(methods(transport)).toEqual(["resolve", "run"]);
  });

  it("fails on settings it cannot read, and calls nothing after", async () => {
    for (const resolve of [
      { code: 255, stderr: "Bad configuration option" },
      { stdout: "user sam\nport 22\n" },
      { stdout: "user sam\nhostname box\nport 0\n" },
      { stdout: "user a;b\nhostname box\nport 22\n" },
      { stdout: "user sam\nhostname $(x)\nport 22\n" },
      { stdout: "user sam\nhostname box\nport 22\nhostkeyalias a;b\n" },
      { stdout: RESOLVED, cut: true, code: null },
      { stdout: RESOLVED, timedOut: true, code: null },
    ]) {
      const transport = fakeTransport({ ...ALL_GOOD, resolve });
      expect(await reach(transport, "box"), JSON.stringify(resolve)).toEqual({
        state: "ssh-failed",
      });
      expect(methods(transport)).toEqual(["resolve"]);
    }
  });

  it("counts a box's own failing code as reached: the sign-in worked", async () => {
    const stderr = "'true' is not recognized as an internal or external command";
    expect(await reach(fakeTransport(withRun({ code: 1, stderr })), "box")).toMatchObject({
      state: "reached",
    });
  });
});

describe("readResolved", () => {
  it("takes the first of each key, and the known-hosts files as given", () => {
    expect(
      readResolved(`user sam\nuser bob\nhostname h\nport 22\nhostkeyalias none\n${FILES}`),
    ).toEqual({
      user: "sam",
      hostName: "h",
      port: 22,
      hostKeyAlias: null,
      knownHostsFiles: KNOWN_FILES,
      userKnownHostsFile: "~/.ssh/known_hosts",
      ownKeys: true,
      noHostAuthenticationForLocalhost: false,
      proxyJump: false,
      proxyCommand: false,
      via: null,
      plainKeys: true,
    });
  });

  it("#5442: tells known hosts the lookup reads as ssh does from those it can't be sure of", () => {
    const plain = (more: string) =>
      readResolved(`user sam\nhostname h\nport 22\n${more}`)?.plainKeys;
    for (const more of [
      FILES,
      "",
      "userknownhostsfile /dev/null ~/.ssh/known_hosts\n",
      `${FILES}knownhostscommand none\n`,
    ])
      expect(plain(more), more).toBe(true);
    for (const more of [
      `${FILES}knownhostscommand /usr/local/bin/keys %H\n`,
      "userknownhostsfile ~/.ssh/known_hosts.d/%h\n",
      "userknownhostsfile ${HOME}/keys\n",
      // One path with a space in it, as `ssh -G` prints it: which files these are can't be told.
      "userknownhostsfile /made up/keys\n",
      `userknownhostsfile ${Array.from({ length: KNOWN_HOSTS_FILES_LIMIT + 1 }, (_, at) => `/k/${at}`).join(" ")}\n`,
    ])
      expect(plain(more), more).toBe(false);
  });

  it("keeps at most its bound of files, none with a control character or too long", () => {
    const many = Array.from({ length: KNOWN_HOSTS_FILES_LIMIT + 4 }, (_, at) => `/k/${at}`).join(
      " ",
    );
    const read = readResolved(
      `user sam\nhostname h\nport 22\nuserknownhostsfile ${many}\nglobalknownhostsfile /a\tb /${"x".repeat(1100)}\n`,
    );
    expect(read?.knownHostsFiles).toHaveLength(KNOWN_HOSTS_FILES_LIMIT);
    expect(
      readResolved(`user sam\nhostname h\nport 22\nuserknownhostsfile /a\u0007b /ok\n`)
        ?.knownHostsFiles,
    ).toEqual(["/ok"]);
  });
});
